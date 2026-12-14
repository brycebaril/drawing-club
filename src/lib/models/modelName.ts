/**
 * What a model is called outside the two screens that need their real name:
 * their studio name (`public_name`, Robobooker's merdels.publicName), else
 * their first name. Their real name stays confidential.
 *
 * Model Booking (src/app/ops/model-booking/*) and payment/payout surfaces
 * (src/lib/ops/payouts.ts, /ops/financials — an e-transfer needs a real name)
 * read `models.name` raw. Everywhere else (schedule, session details,
 * check-in, the admin sessions list, the host's assignment email) uses this.
 * It's screen-based, not role-based: an ADMIN sees the studio name on the
 * schedule like everyone else.
 *
 * SQL, not JS, because those queries aggregate names with string_agg/json_agg.
 * Expects the models table aliased as `m`.
 */
export const MODEL_PUBLIC_NAME_SQL = "COALESCE(m.public_name, split_part(m.name, ' ', 1))";
