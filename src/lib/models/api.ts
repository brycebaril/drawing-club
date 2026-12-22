import { NextResponse } from "next/server";
import { requireApiKeyScope } from "@/lib/auth/apiKey";
import { addDays, parseDateOnly } from "@/lib/sessions/shared";
import type { ModelActor, ModelInput } from "./roster";

/**
 * Request-boundary helpers for /api/model-booking/*: auth, path-id and query
 * validation, and body parsing. Everything here runs before any DB call, so a
 * malformed request is a 400/404 with a JSON message, never a Postgres error
 * surfacing as a 500.
 */

export const FEED_DEFAULT_DAYS = 60;
export const FEED_MAX_DAYS = 120;
const MAX_FIELD_LENGTH = 255; // every models column is varchar(255)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function jsonError(status: number, error: string): NextResponse {
  return NextResponse.json({ error }, { status });
}

export async function requireModelBookingKey(
  request: Request,
): Promise<{ ok: true; actor: ModelActor } | { ok: false; response: NextResponse }> {
  const check = await requireApiKeyScope(request, "model_booking");
  if (!check.ok) return { ok: false, response: jsonError(check.status, check.error) };
  return { ok: true, actor: { kind: "apiKey", apiKeyId: check.key.id, apiKeyName: check.key.name } };
}

export function parseDays(raw: string | null): { ok: true; days: number } | { ok: false; error: string } {
  if (raw === null || raw === "") return { ok: true, days: FEED_DEFAULT_DAYS };
  const days = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(days >= 1 && days <= FEED_MAX_DAYS)) {
    return { ok: false, error: `days must be a whole number from 1 to ${FEED_MAX_DAYS}.` };
  }
  return { ok: true, days };
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface SessionWindow {
  from: Date;
  /** Exclusive — covers every session starting up to and including the `to` calendar day. */
  toExclusive: Date;
}

/**
 * `from`/`to` (ORG_TIMEZONE calendar dates, YYYY-MM-DD) give the legacy
 * system access to past sessions, not just the rolling forward-looking
 * `days` window `getSessionFeed` originally only supported — his own
 * proposal, since a long gap between syncs can otherwise miss sessions that
 * were created and already happened before his next poll. `days` stays the
 * default, back-compat convenience path when neither is given.
 */
export function parseSessionWindow(params: URLSearchParams): { ok: true; window: SessionWindow } | { ok: false; error: string } {
  const fromRaw = params.get("from");
  const toRaw = params.get("to");
  if (fromRaw !== null || toRaw !== null) {
    if (fromRaw === null || toRaw === null) {
      return { ok: false, error: "from and to must both be given, as YYYY-MM-DD." };
    }
    if (!DATE_ONLY_RE.test(fromRaw) || !DATE_ONLY_RE.test(toRaw)) {
      return { ok: false, error: "from and to must be YYYY-MM-DD." };
    }
    const from = parseDateOnly(fromRaw);
    const toExclusive = addDays(parseDateOnly(toRaw), 1);
    if (Number.isNaN(from.getTime()) || Number.isNaN(toExclusive.getTime())) {
      return { ok: false, error: "from and to must be valid calendar dates." };
    }
    if (from >= toExclusive) return { ok: false, error: "from must be on or before to." };
    return { ok: true, window: { from, toExclusive } };
  }

  const parsedDays = parseDays(params.get("days"));
  if (!parsedDays.ok) return parsedDays;
  const now = new Date();
  return { ok: true, window: { from: now, toExclusive: new Date(now.getTime() + parsedDays.days * 86_400_000 + 1) } };
}

/**
 * His other proposal: a change cursor so a close-polling client only
 * re-fetches sessions that actually moved since its last sync, instead of
 * re-comparing the whole window every time. Backed by sessions.updated_at
 * (migrations/1794600000000_sessions-updated-at-tracking.js).
 */
export function parseModifiedSince(raw: string | null): { ok: true; value: Date | null } | { ok: false; error: string } {
  if (raw === null || raw === "") return { ok: true, value: null };
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) {
    return { ok: false, error: "modified-on-or-after must be an ISO 8601 timestamp." };
  }
  return { ok: true, value };
}

type FieldResult = { ok: true; value: string | null } | { ok: false; error: string };

/** A nullable text field: string (trimmed, "" → null) or null. legacyId also takes an integer. */
function parseNullableText(field: string, value: unknown, allowInteger = false): FieldResult {
  if (value === null) return { ok: true, value: null };
  if (allowInteger && Number.isSafeInteger(value)) return { ok: true, value: String(value) };
  if (typeof value !== "string") return { ok: false, error: `${field} must be a string or null.` };
  const trimmed = value.trim();
  if (trimmed.length > MAX_FIELD_LENGTH) {
    return { ok: false, error: `${field} must be at most ${MAX_FIELD_LENGTH} characters.` };
  }
  return { ok: true, value: trimmed || null };
}

export function parseModelInput(
  body: unknown,
  mode: "create" | "update",
): { ok: true; input: ModelInput } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Body must be a JSON object." };
  }
  const raw = body as Record<string, unknown>;
  const input: ModelInput = {};

  if (raw.name !== undefined) {
    if (typeof raw.name !== "string" || raw.name.trim() === "") {
      return { ok: false, error: "name must be a non-empty string." };
    }
    if (raw.name.trim().length > MAX_FIELD_LENGTH) {
      return { ok: false, error: `name must be at most ${MAX_FIELD_LENGTH} characters.` };
    }
    input.name = raw.name.trim();
  } else if (mode === "create") {
    return { ok: false, error: "name is required." };
  }

  for (const field of ["legacyId", "publicName", "email", "phone"] as const) {
    if (raw[field] === undefined) continue;
    const parsed = parseNullableText(field, raw[field], field === "legacyId");
    if (!parsed.ok) return parsed;
    input[field] = parsed.value;
  }

  if (raw.retired !== undefined) {
    if (mode === "create") return { ok: false, error: "retired can only be set when updating a model." };
    if (typeof raw.retired !== "boolean") return { ok: false, error: "retired must be true or false." };
    input.retired = raw.retired;
  }

  return { ok: true, input };
}

/**
 * PATCH /sessions/:id only ever takes legacyId: he links his copy of one of
 * our sessions to it. Anything else (times, type, status) is ours to change,
 * so another field is a 400 rather than silently ignored.
 */
export function parseSessionInput(
  body: unknown,
): { ok: true; input: { legacyId: string | null } } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Body must be a JSON object." };
  }
  const raw = body as Record<string, unknown>;
  if (Object.keys(raw).some((key) => key !== "legacyId") || raw.legacyId === undefined) {
    return { ok: false, error: "Body must be exactly { legacyId }; nothing else about a session can be changed here." };
  }
  const parsed = parseNullableText("legacyId", raw.legacyId, true);
  if (!parsed.ok) return parsed;
  return { ok: true, input: { legacyId: parsed.value } };
}
