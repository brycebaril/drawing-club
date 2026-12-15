import { NextResponse } from "next/server";
import { isUuid, jsonError, parseSessionInput, requireModelBookingKey } from "@/lib/models/api";
import { setSessionLegacyId } from "@/lib/models/sessionFeed";

/** Sets (or clears) a session's legacyId, the only session field the legacy tooling writes. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  const auth = await requireModelBookingKey(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isUuid(id)) return jsonError(404, "Session not found.");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "Body must be JSON.");
  }
  const parsed = parseSessionInput(body);
  if (!parsed.ok) return jsonError(400, parsed.error);

  const result = await setSessionLegacyId(id, parsed.input.legacyId, auth.actor);
  if (!result.ok) {
    return result.reason === "not-found"
      ? jsonError(404, "Session not found.")
      : jsonError(409, "Another session already has that legacyId.");
  }
  return NextResponse.json(result.session);
}
