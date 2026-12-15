import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { findOpenSlotBase, pool, withSlotLock } from "./helpers";
import { addDays, startOfDay, toDateOnly } from "@/lib/sessions/shared";

/** Inserts an API key directly (same hashing as src/lib/auth/apiKey.ts) and returns the raw value. */
async function createKey(scopes: string[]): Promise<{ raw: string; name: string }> {
  const raw = randomBytes(24).toString("base64url");
  const name = `e2e model booking ${Date.now()} ${Math.random().toString(36).slice(2, 8)}`;
  await pool.query(`INSERT INTO api_keys (name, key_hash, key_prefix, scopes) VALUES ($1, $2, $3, $4)`, [
    name,
    createHash("sha256").update(raw).digest("hex"),
    raw.slice(0, 12),
    scopes,
  ]);
  return { raw, name };
}

const auth = (raw: string) => ({ Authorization: `Bearer ${raw}` });

async function createModel(request: APIRequestContext, raw: string, body: Record<string, unknown>) {
  const response = await request.post("/api/model-booking/models", { headers: auth(raw), data: body });
  expect(response.status()).toBe(201);
  return (await response.json()) as { id: string; legacyId: string | null; name: string; publicName: string | null };
}

test("requests without a key get 401, keys without model_booking get 403", async ({ request }) => {
  expect((await request.get("/api/model-booking/models")).status()).toBe(401);
  const usersOnly = await createKey(["users"]);
  expect((await request.get("/api/model-booking/models", { headers: auth(usersOnly.raw) })).status()).toBe(403);
});

test("the committed dev Stats key can never use the model booking API", async ({ request }) => {
  // That key's raw value is in the repo and it's seeded by migration in every
  // environment, so it must never be granted the one write scope.
  const response = await request.get("/api/model-booking/models", {
    headers: auth("dev-stats-api-key-do-not-use-in-production"),
  });
  expect([401, 403]).toContain(response.status());
});

test("creates, lists, updates and retires a model, audit-logged against the key", async ({ request }) => {
  const key = await createKey(["model_booking"]);
  const created = await request.post("/api/model-booking/models", {
    headers: auth(key.raw),
    data: { legacyId: `e2e-${Date.now()}`, name: "E2E Model", email: "m@example.test", phone: "" },
  });
  expect(created.status()).toBe(201);
  const model = await created.json();
  expect(model.phone).toBeNull();
  expect(model.retired).toBe(false);

  const list = await (await request.get("/api/model-booking/models", { headers: auth(key.raw) })).json();
  expect(list.map((m: { id: string }) => m.id)).toContain(model.id);

  const updated = await request.patch(`/api/model-booking/models/${model.id}`, {
    headers: auth(key.raw),
    data: { email: "new@example.test" },
  });
  expect(updated.status()).toBe(200);
  expect((await updated.json()).email).toBe("new@example.test");

  const retired = await request.patch(`/api/model-booking/models/${model.id}`, {
    headers: auth(key.raw),
    data: { retired: true },
  });
  const retiredBody = await retired.json();
  expect(retiredBody.retired).toBe(true);
  expect(retiredBody.retiredAt).not.toBeNull();

  const audit = await pool.query<{ action_type: string; actor_id: string | null; key_name: string }>(
    `SELECT action_type, actor_id, metadata->>'apiKeyName' AS key_name FROM system_audit_logs
     WHERE metadata->>'modelId' = $1 ORDER BY created_at`,
    [model.id],
  );
  expect(audit.rows.map((r) => r.action_type)).toEqual(["MODEL_CREATED", "MODEL_UPDATED", "MODEL_RETIRED"]);
  for (const row of audit.rows) {
    expect(row.actor_id).toBeNull();
    expect(row.key_name).toBe(key.name);
  }
});

test("duplicate legacyId is a 409 on create and on update", async ({ request }) => {
  const key = await createKey(["model_booking"]);
  const legacyId = `e2e-dup-${Date.now()}`;
  await createModel(request, key.raw, { legacyId, name: "E2E Dup A" });

  const duplicate = await request.post("/api/model-booking/models", {
    headers: auth(key.raw),
    data: { legacyId, name: "E2E Dup B" },
  });
  expect(duplicate.status()).toBe(409);

  const other = await createModel(request, key.raw, { name: "E2E Dup C" });
  const patched = await request.patch(`/api/model-booking/models/${other.id}`, {
    headers: auth(key.raw),
    data: { legacyId },
  });
  expect(patched.status()).toBe(409);
});

test("bad ids and bad bodies are 404/400, never 500", async ({ request }) => {
  const key = await createKey(["model_booking"]);
  const notJson = await request.post("/api/model-booking/models", {
    headers: { ...auth(key.raw), "Content-Type": "application/json" },
    data: "not json",
  });
  expect(notJson.status()).toBe(400);
  expect(await notJson.json()).toHaveProperty("error");

  const tooLong = await request.post("/api/model-booking/models", {
    headers: auth(key.raw),
    data: { name: "x".repeat(300) },
  });
  expect(tooLong.status()).toBe(400);

  expect(
    (await request.patch("/api/model-booking/models/not-a-uuid", { headers: auth(key.raw), data: {} })).status(),
  ).toBe(404);
  expect(
    (await request.patch(`/api/model-booking/models/${randomUUID()}`, { headers: auth(key.raw), data: {} })).status(),
  ).toBe(404);
});

/**
 * Inserts a session at 10:00 org time. Scheduled ones take an open Morning day
 * 37-58 days out under the shared slot lock (same collision avoidance as every
 * other dated spec, starting past series-edit.spec.ts's furthest day); a
 * canceled one occupies no slot, so it needs no lock. Every inserted session is
 * deleted after its test, so none drift into other specs' search windows later.
 */
const insertedSessionIds: string[] = [];
test.afterEach(async () => {
  await pool.query(`DELETE FROM sessions WHERE id = ANY($1)`, [insertedSessionIds.splice(0)]);
});

async function insertSession(opts: { status?: "Scheduled" | "Canceled"; legacyId?: string; dayOffset?: number } = {}) {
  const insert = async (day: number) => {
    const start = new Date(addDays(startOfDay(new Date()), day).getTime() + 10 * 60 * 60 * 1000);
    const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
    const result = await pool.query<{ id: string }>(
      `INSERT INTO sessions (session_type, start_time, end_time, status, legacy_id, description)
       VALUES ('R', $1, $2, $3, $4, $5) RETURNING id`,
      [start, end, opts.status ?? "Scheduled", opts.legacyId ?? null, `e2e-model-booking-api-${Date.now()}`],
    );
    insertedSessionIds.push(result.rows[0].id);
    return result.rows[0].id;
  };
  if (opts.status === "Canceled") return insert(opts.dayOffset ?? 45);
  return withSlotLock("Morning", async () => insert(await findOpenSlotBase(new Date(), "Morning", [0], 37, 58)));
}

interface FeedSession {
  id: string;
  legacyId: string | null;
  status: string;
  modifiedAt: string;
  models: { id: string }[];
}

async function feedSession(request: APIRequestContext, raw: string, sessionId: string, query = "?days=120") {
  const response = await request.get(`/api/model-booking/sessions${query}`, { headers: auth(raw) });
  expect(response.status()).toBe(200);
  return ((await response.json()) as FeedSession[]).find((s) => s.id === sessionId);
}

const assignmentUrl = (sessionId: string, modelId: string) =>
  `/api/model-booking/sessions/${sessionId}/models/${modelId}`;

test("assign is idempotent, supports several models, and unassign is idempotent", async ({ request }) => {
  const key = await createKey(["model_booking"]);
  const sessionId = await insertSession();
  const m1 = await createModel(request, key.raw, { name: "E2E Assign One" });
  const m2 = await createModel(request, key.raw, { name: "E2E Assign Two" });

  const first = await request.put(assignmentUrl(sessionId, m1.id), { headers: auth(key.raw) });
  expect(first.status()).toBe(200);
  expect((await first.json()).created).toBe(true);
  const again = await request.put(assignmentUrl(sessionId, m1.id), { headers: auth(key.raw) });
  expect(again.status()).toBe(200);
  expect((await again.json()).created).toBe(false);
  expect((await request.put(assignmentUrl(sessionId, m2.id), { headers: auth(key.raw) })).status()).toBe(200);

  const both = await feedSession(request, key.raw, sessionId);
  expect(both!.models.map((m) => m.id).sort()).toEqual([m1.id, m2.id].sort());

  expect((await request.delete(assignmentUrl(sessionId, m1.id), { headers: auth(key.raw) })).status()).toBe(204);
  expect((await request.delete(assignmentUrl(sessionId, m1.id), { headers: auth(key.raw) })).status()).toBe(204);
  const remaining = await feedSession(request, key.raw, sessionId);
  expect(remaining!.models.map((m) => m.id)).toEqual([m2.id]);

  const recorded = await pool.query<{ count: string }>(
    `SELECT count(*) FROM system_audit_logs WHERE action_type = 'MODEL_ASSIGNMENT_RECORDED'
     AND metadata->>'sessionId' = $1 AND metadata->>'modelId' = $2`,
    [sessionId, m1.id],
  );
  expect(Number(recorded.rows[0].count)).toBe(1);
});

test("retiring keeps existing assignments and doesn't block a new explicit one; canceled sessions still can't be assigned", async ({
  request,
}) => {
  // Robobooker's RETIRED means "stop soliciting for arbitrary bookings," not
  // "can never work here again" — an explicit assign call (this PUT) is by
  // construction the "special arrangement" case that semantics still allows.
  const key = await createKey(["model_booking"]);
  const sessionId = await insertSession();
  const otherSessionId = await insertSession();
  const canceledId = await insertSession({ status: "Canceled" });
  const model = await createModel(request, key.raw, { name: "E2E Retiring Model" });
  const active = await createModel(request, key.raw, { name: "E2E Still Active Model" });

  expect((await request.put(assignmentUrl(sessionId, model.id), { headers: auth(key.raw) })).status()).toBe(200);
  await request.patch(`/api/model-booking/models/${model.id}`, { headers: auth(key.raw), data: { retired: true } });

  const stillAssigned = await feedSession(request, key.raw, sessionId);
  expect(stillAssigned!.models.map((m) => m.id)).toEqual([model.id]);

  expect((await request.put(assignmentUrl(otherSessionId, model.id), { headers: auth(key.raw) })).status()).toBe(200);
  expect((await request.put(assignmentUrl(canceledId, active.id), { headers: auth(key.raw) })).status()).toBe(409);
  expect((await request.delete(assignmentUrl(sessionId, model.id), { headers: auth(key.raw) })).status()).toBe(204);
});

test("feed includes canceled sessions with legacyId and honours days", async ({ request }) => {
  const key = await createKey(["model_booking"]);
  const legacyId = `e2e-${Date.now()}`;
  const canceledId = await insertSession({ status: "Canceled", legacyId, dayOffset: 45 });

  const inDefault = await feedSession(request, key.raw, canceledId, "");
  expect(inDefault).toMatchObject({ status: "Canceled", legacyId });
  expect(await feedSession(request, key.raw, canceledId, "?days=30")).toBeUndefined();

  for (const days of ["0", "121", "abc"]) {
    const response = await request.get(`/api/model-booking/sessions?days=${days}`, { headers: auth(key.raw) });
    expect(response.status()).toBe(400);
  }
});

test("from/to reaches past sessions days= can't, and modified-on-or-after only returns what changed since", async ({
  request,
}) => {
  const key = await createKey(["model_booking"]);
  // 5 days in the past — outside any forward-only `days` window, and far from
  // every other spec's future-dated slot assignments, so it can't collide.
  const start = new Date(addDays(startOfDay(new Date()), -5).getTime() + 10 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 3 * 60 * 60 * 1000);
  const legacyId = `e2e-past-${Date.now()}`;
  const pastId = (
    await pool.query<{ id: string }>(
      `INSERT INTO sessions (session_type, start_time, end_time, status, legacy_id) VALUES ('R', $1, $2, 'Scheduled', $3) RETURNING id`,
      [start, end, legacyId],
    )
  ).rows[0].id;
  insertedSessionIds.push(pastId);

  expect(await feedSession(request, key.raw, pastId, "?days=60")).toBeUndefined();

  const fromDate = toDateOnly(addDays(start, -1));
  const toDate = toDateOnly(addDays(start, 1));
  const viaRange = await feedSession(request, key.raw, pastId, `?from=${fromDate}&to=${toDate}`);
  expect(viaRange).toMatchObject({ id: pastId, legacyId });

  // Cursor from Postgres's own clock, not the test runner's, so there's no
  // clock-skew risk between it and the trigger-stamped updated_at it's compared against.
  const cursor = (await pool.query<{ now: Date }>(`SELECT now() AS now`)).rows[0].now.toISOString();
  const rangeQuery = `?from=${fromDate}&to=${toDate}`;
  expect(await feedSession(request, key.raw, pastId, `${rangeQuery}&modified-on-or-after=${cursor}`)).toBeUndefined();

  const model = await createModel(request, key.raw, { name: "E2E ModifiedAt Model" });
  expect((await request.put(assignmentUrl(pastId, model.id), { headers: auth(key.raw) })).status()).toBe(200);

  const afterAssign = await feedSession(request, key.raw, pastId, `${rangeQuery}&modified-on-or-after=${cursor}`);
  expect(afterAssign).toMatchObject({ id: pastId });
  expect(new Date(afterAssign!.modifiedAt).getTime()).toBeGreaterThan(new Date(cursor).getTime());

  for (const query of ["?from=2026-01-01", "?to=2026-01-01", "?from=bad&to=2026-01-02", "?modified-on-or-after=not-a-date"]) {
    const response = await request.get(`/api/model-booking/sessions${query}`, { headers: auth(key.raw) });
    expect(response.status()).toBe(400);
  }
});

test("bad session/model ids are 404", async ({ request }) => {
  const key = await createKey(["model_booking"]);
  const sessionId = await insertSession({ status: "Canceled", dayOffset: 50 });
  const model = await createModel(request, key.raw, { name: "E2E 404 Model" });

  // Asserting the JSON error body, not just the status — a missing route also 404s (as an HTML page).
  for (const response of [
    await request.put(assignmentUrl("not-a-uuid", model.id), { headers: auth(key.raw) }),
    await request.put(assignmentUrl(randomUUID(), model.id), { headers: auth(key.raw) }),
    await request.delete(assignmentUrl(sessionId, randomUUID()), { headers: auth(key.raw) }),
    await request.patch("/api/model-booking/sessions/not-a-uuid", { headers: auth(key.raw), data: { legacyId: "1" } }),
    await request.patch(`/api/model-booking/sessions/${randomUUID()}`, { headers: auth(key.raw), data: { legacyId: "1" } }),
  ]) {
    expect(response.status()).toBe(404);
    expect(await response.json()).toHaveProperty("error");
  }
});

test("publicName is stored, carried in the feed's models, and can be cleared", async ({ request }) => {
  const key = await createKey(["model_booking"]);
  const model = await createModel(request, key.raw, { name: "E2E Real Name", publicName: "E2E Studio Name" });
  expect(model.publicName).toBe("E2E Studio Name");

  const sessionId = await insertSession();
  expect((await request.put(assignmentUrl(sessionId, model.id), { headers: auth(key.raw) })).status()).toBe(200);
  expect((await feedSession(request, key.raw, sessionId))!.models).toEqual([
    { id: model.id, legacyId: null, name: "E2E Real Name", publicName: "E2E Studio Name" },
  ]);

  const cleared = await request.patch(`/api/model-booking/models/${model.id}`, {
    headers: auth(key.raw),
    data: { publicName: "" },
  });
  expect((await cleared.json()).publicName).toBeNull();
});

test("a session's legacyId can be set and cleared, audit-logged once per real change; a duplicate is 409", async ({
  request,
}) => {
  const key = await createKey(["model_booking"]);
  const sessionId = await insertSession({ status: "Canceled", dayOffset: 46 });
  const otherId = await insertSession({ status: "Canceled", dayOffset: 47 });
  const legacyId = `e2e-link-${Date.now()}`;
  const link = (id: string, data: unknown) =>
    request.patch(`/api/model-booking/sessions/${id}`, { headers: auth(key.raw), data });

  const linked = await link(sessionId, { legacyId });
  expect(linked.status()).toBe(200);
  expect(await linked.json()).toMatchObject({ id: sessionId, legacyId, status: "Canceled" });
  expect(await feedSession(request, key.raw, sessionId)).toMatchObject({ legacyId });
  expect((await link(sessionId, { legacyId })).status()).toBe(200);

  expect((await link(otherId, { legacyId })).status()).toBe(409);
  expect((await link(otherId, { legacyId: "1", startTime: new Date().toISOString() })).status()).toBe(400);

  const audited = await pool.query<{ count: string }>(
    `SELECT count(*) FROM system_audit_logs WHERE action_type = 'SESSION_LEGACY_ID_UPDATED' AND metadata->>'sessionId' = $1`,
    [sessionId],
  );
  expect(Number(audited.rows[0].count)).toBe(1);

  expect(await (await link(sessionId, { legacyId: null })).json()).toMatchObject({ legacyId: null });
});
