import { pool } from "@/lib/db/pool";
import { writeAuditLog } from "@/lib/audit/log";
import type { SessionWindow } from "./api";
import { auditActor, type ModelActor } from "./roster";

/**
 * The session snapshot the legacy system polls, plus the one session field
 * he writes (legacyId). Canceled sessions are included on purpose: a session
 * dropping out of a later snapshot means it moved out of the window, never
 * that it was canceled.
 */

export interface FeedSession {
  id: string;
  legacyId: string | null;
  startTime: string;
  endTime: string;
  sessionType: string;
  description: string | null;
  status: "Scheduled" | "Canceled";
  modelRequired: boolean;
  seriesId: string | null;
  modifiedAt: string;
  models: { id: string; legacyId: string | null; name: string; publicName: string | null }[];
}

interface FeedRow {
  id: string;
  legacy_id: string | null;
  start_time: Date;
  end_time: Date;
  session_type: string;
  description: string | null;
  status: "Scheduled" | "Canceled";
  model_required: boolean;
  series_id: string | null;
  updated_at: Date;
  models: FeedSession["models"];
}

export async function getSessionFeed(
  window: SessionWindow,
  modifiedOnOrAfter?: Date,
): Promise<FeedSession[]> {
  const conditions = [`s.start_time >= $1`, `s.start_time < $2`];
  const params: unknown[] = [window.from, window.toExclusive];
  if (modifiedOnOrAfter) {
    conditions.push(`s.updated_at >= $${params.length + 1}`);
    params.push(modifiedOnOrAfter);
  }
  return querySessions(conditions, params);
}

async function querySessions(conditions: string[], params: unknown[]): Promise<FeedSession[]> {
  const result = await pool.query<FeedRow>(
    `SELECT s.id, s.legacy_id, s.start_time, s.end_time, s.session_type, s.description, s.status,
            s.model_required, s.series_id, s.updated_at,
            COALESCE(json_agg(json_build_object('id', m.id, 'legacyId', m.legacy_id, 'name', m.name, 'publicName', m.public_name) ORDER BY m.name)
                     FILTER (WHERE m.id IS NOT NULL), '[]') AS models
     FROM sessions s
     LEFT JOIN session_model_mapping smm ON smm.session_id = s.id
     LEFT JOIN models m ON m.id = smm.model_id
     WHERE ${conditions.join(" AND ")}
     GROUP BY s.id
     ORDER BY s.start_time`,
    params,
  );
  return result.rows.map((row) => ({
    id: row.id,
    legacyId: row.legacy_id,
    startTime: new Date(row.start_time).toISOString(),
    endTime: new Date(row.end_time).toISOString(),
    sessionType: row.session_type,
    description: row.description,
    status: row.status,
    modelRequired: row.model_required,
    seriesId: row.series_id,
    modifiedAt: new Date(row.updated_at).toISOString(),
    models: row.models,
  }));
}

/**
 * He links his copy of one of our sessions by writing his sessions.id onto
 * it, as he does for models. Like updateModel, a no-op write leaves no audit
 * entry. A real one bumps updated_at (trigger), so it shows up in his next
 * modified-on-or-after poll.
 */
export async function setSessionLegacyId(
  sessionId: string,
  legacyId: string | null,
  actor: ModelActor,
): Promise<{ ok: true; session: FeedSession } | { ok: false; reason: "not-found" | "duplicate-legacy-id" }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const current = await client.query<{ legacy_id: string | null }>(
      `SELECT legacy_id FROM sessions WHERE id = $1 FOR UPDATE`,
      [sessionId],
    );
    if (current.rowCount === 0) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not-found" };
    }
    const before = current.rows[0].legacy_id;
    if (before !== legacyId) {
      await client.query(`UPDATE sessions SET legacy_id = $1 WHERE id = $2`, [legacyId, sessionId]);
      const { actorId, metadata } = auditActor(actor);
      await writeAuditLog(
        {
          actorId,
          actionType: "SESSION_LEGACY_ID_UPDATED",
          metadata: { ...metadata, sessionId, changes: { legacyId: [before, legacyId] } },
        },
        client,
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if ((error as { code?: string }).code === "23505") return { ok: false, reason: "duplicate-legacy-id" };
    throw error;
  } finally {
    client.release();
  }
  const [session] = await querySessions([`s.id = $1`], [sessionId]);
  return { ok: true, session };
}
