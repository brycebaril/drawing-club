/**
 * Model Booking API change-tracking (his two proposals in the 2026-11-28
 * thread): sessions.updated_at backs the new `modified-on-or-after` feed
 * filter. DB triggers, not app-code writes, so every existing and future
 * UPDATE on sessions (cancellation, editing, model_required toggling, ...)
 * bumps it automatically with no call site needing to know about it. A
 * second trigger on session_model_mapping touches the parent session's
 * updated_at too — an assignment change is "the session changed" from the
 * legacy tooling's point of view, even though it's a different table.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumn("sessions", { updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") } });

  pgm.sql(`
    CREATE FUNCTION sessions_set_updated_at() RETURNS trigger AS $$
    BEGIN
      NEW.updated_at := now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER sessions_set_updated_at
    BEFORE UPDATE ON sessions
    FOR EACH ROW
    EXECUTE FUNCTION sessions_set_updated_at();

    CREATE FUNCTION touch_session_updated_at_on_mapping_change() RETURNS trigger AS $$
    BEGIN
      UPDATE sessions SET updated_at = now() WHERE id = COALESCE(NEW.session_id, OLD.session_id);
      RETURN NULL;
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER session_model_mapping_touch_session
    AFTER INSERT OR DELETE ON session_model_mapping
    FOR EACH ROW
    EXECUTE FUNCTION touch_session_updated_at_on_mapping_change();
  `);
};

exports.down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER session_model_mapping_touch_session ON session_model_mapping;
    DROP FUNCTION touch_session_updated_at_on_mapping_change();
    DROP TRIGGER sessions_set_updated_at ON sessions;
    DROP FUNCTION sessions_set_updated_at();
  `);
  pgm.dropColumn("sessions", "updated_at");
};
