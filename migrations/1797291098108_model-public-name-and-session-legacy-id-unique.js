/**
 * Two asks from the legacy system's developer (2026-12-14):
 *
 * - models.public_name: Robobooker's merdels.publicName, the studio name a
 *   model goes by on calendars (their real name stays confidential). The
 *   schedule and check-in show it instead of the first name.
 * - sessions.legacy_id becomes writable over the API (he links our new
 *   sessions to his copies, as he already does for models), so it gets the
 *   same partial unique index models.legacy_id has. Migrated values come from
 *   his sessions primary key, so existing rows are already unique.
 */

exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.addColumn("models", { public_name: { type: "varchar(255)" } });
  pgm.createIndex("sessions", "legacy_id", {
    name: "sessions_legacy_id_unique",
    unique: true,
    where: "legacy_id IS NOT NULL",
  });
};

exports.down = (pgm) => {
  pgm.dropIndex("sessions", "legacy_id", { name: "sessions_legacy_id_unique" });
  pgm.dropColumn("models", "public_name");
};
