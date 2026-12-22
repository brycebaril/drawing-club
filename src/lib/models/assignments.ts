import { pool } from "@/lib/db/pool";
import { writeAuditLog } from "@/lib/audit/log";
import { sendEmail } from "@/lib/email/sender";
import { auditActor, type ModelActor } from "./roster";
import { MODEL_PUBLIC_NAME_SQL } from "./modelName";

/**
 * Session <-> model assignment, shared by /ops/model-booking's Server Actions
 * and /api/model-booking/*. Both directions are idempotent: re-assigning an
 * existing pair or removing an absent one succeeds without side effects, so
 * the legacy tooling can safely retry.
 */

export type AssignResult =
  | { ok: true; created: boolean }
  | { ok: false; reason: "session-not-found" | "model-not-found" | "session-canceled" };

/**
 * Retiring a model does NOT block assigning them (see roster.ts's
 * updateModel) — per the legacy Robobooker system's own semantics
 * (2026-11-28 integration feedback), "retired" means "stop soliciting this
 * model for arbitrary bookings," not "can never work here again." An
 * explicit assign call, whether from the Model Booker or the legacy
 * tooling, is by construction the "special arrangement" case that
 * semantics is meant to still allow. The UI-side half of this is already
 * right without any code here: /ops/model-booking's model picker only
 * queries `retired_at IS NULL`, so a retired model is already excluded from
 * "pick a model" flows everywhere that matters — this function only ever
 * guarded the rarer explicit-request path, which should succeed.
 */
export async function assignModel(
  sessionId: string,
  modelId: string,
  actor: ModelActor,
  opts: { note?: string } = {},
): Promise<AssignResult> {
  const [session, model] = await Promise.all([
    pool.query<{ status: string }>(`SELECT status FROM sessions WHERE id = $1`, [sessionId]),
    // The host only needs the studio name; the real one stays with Model Booking.
    pool.query<{ name: string }>(`SELECT ${MODEL_PUBLIC_NAME_SQL} AS name FROM models m WHERE id = $1`, [modelId]),
  ]);
  if (session.rowCount === 0) return { ok: false, reason: "session-not-found" };
  if (model.rowCount === 0) return { ok: false, reason: "model-not-found" };
  if (session.rows[0].status === "Canceled") return { ok: false, reason: "session-canceled" };

  // The Model Booker's optional note is also saved as a session note (UI
  // only — an API key has no user to author it), in the same transaction as
  // the mapping so the two become visible together.
  const note = opts.note?.trim() || null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO session_model_mapping (session_id, model_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [sessionId, modelId],
    );
    if (inserted.rowCount === 0) {
      await client.query("ROLLBACK");
      return { ok: true, created: false };
    }
    if (note && actor.kind === "user") {
      await client.query(`INSERT INTO session_notes (session_id, author_user_id, content) VALUES ($1, $2, $3)`, [
        sessionId,
        actor.userId,
        note,
      ]);
    }
    // Audit inside the transaction: a failed audit rolls the assignment back,
    // so a retry redoes everything instead of no-oping past a lost entry.
    const { actorId, metadata } = auditActor(actor);
    await writeAuditLog(
      { actorId, actionType: "MODEL_ASSIGNMENT_RECORDED", metadata: { ...metadata, sessionId, modelId, note } },
      client,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  const hostRow = await pool.query<{ email: string; username: string }>(
    `SELECT u.email, u.username FROM sessions s JOIN users u ON u.id = s.host_user_id WHERE s.id = $1`,
    [sessionId],
  );
  if (hostRow.rowCount! > 0) {
    await sendEmail({
      to: hostRow.rows[0].email,
      subject: "Model assigned to your session",
      body: `Hi ${hostRow.rows[0].username},\n\n${model.rows[0].name} has been assigned to your upcoming session.${note ? `\n\nNote from the Model Booker: "${note}"` : ""}`,
    });
  }

  return { ok: true, created: true };
}

export async function unassignModel(
  sessionId: string,
  modelId: string,
  actor: ModelActor,
): Promise<{ ok: true; removed: boolean } | { ok: false; reason: "session-not-found" | "model-not-found" }> {
  const [session, model] = await Promise.all([
    pool.query(`SELECT 1 FROM sessions WHERE id = $1`, [sessionId]),
    pool.query(`SELECT 1 FROM models WHERE id = $1`, [modelId]),
  ]);
  if (session.rowCount === 0) return { ok: false, reason: "session-not-found" };
  if (model.rowCount === 0) return { ok: false, reason: "model-not-found" };

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const deleted = await client.query(`DELETE FROM session_model_mapping WHERE session_id = $1 AND model_id = $2`, [
      sessionId,
      modelId,
    ]);
    if (deleted.rowCount === 0) {
      await client.query("ROLLBACK");
      return { ok: true, removed: false };
    }
    const { actorId, metadata } = auditActor(actor);
    await writeAuditLog(
      { actorId, actionType: "MODEL_ASSIGNMENT_REMOVED", metadata: { ...metadata, sessionId, modelId } },
      client,
    );
    await client.query("COMMIT");
    return { ok: true, removed: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
