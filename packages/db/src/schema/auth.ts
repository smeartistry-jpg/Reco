// Login tables (RECO-M0-05). Codes and tokens are stored only as hashes: a leaked database
// copy can't be used to sign in. See apps/api/src/auth for how they are written.
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** business and ops sign in by email; technicians by SMS. Finer roles arrive with RECO-M0-06. */
    role: text('role', { enum: ['business', 'technician', 'ops'] }).notNull(),
    email: text('email').unique(),
    /** E.164, e.g. +2348031234567. */
    phone: text('phone').unique(),
    createdAt: createdAt(),
  },
  (t) => [
    check('users_role_valid', sql`${t.role} in ('business', 'technician', 'ops')`),
    check(
      'users_login_matches_role',
      sql`(${t.role} = 'technician' and ${t.phone} is not null and ${t.email} is null)
       or (${t.role} <> 'technician' and ${t.email} is not null and ${t.phone} is null)`,
    ),
    check('users_email_lowercase', sql`${t.email} = lower(${t.email})`),
    check('users_phone_e164', sql`${t.phone} ~ '^\\+[1-9][0-9]{7,14}$'`),
  ],
);

/** One row per 10-minute code window. Asking again inside the window updates the row. */
export const otpChallenges = pgTable(
  'otp_challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** HMAC-SHA256(AUTH_SECRET, id:code). Never the code itself. */
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedReason: text('closed_reason', { enum: ['verified', 'expired'] }),
  },
  (t) => [
    // The database backs "one live code per identity": at most one open window per user.
    uniqueIndex('otp_challenges_one_open_per_user').on(t.userId).where(sql`${t.closedAt} is null`),
    check('otp_challenges_attempts_range', sql`${t.attempts} between 0 and 5`),
    check('otp_challenges_closed_reason_valid', sql`${t.closedReason} in ('verified', 'expired')`),
    check('otp_challenges_closed_has_reason', sql`(${t.closedAt} is null) = (${t.closedReason} is null)`),
  ],
);

/** One row per sign-in. Revoking it kills every token it issued. */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    client: text('client', { enum: ['web', 'app'] }).notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: text('revoked_reason', { enum: ['logout', 'refresh_reuse'] }),
  },
  (t) => [
    index('sessions_user_id').on(t.userId),
    check('sessions_client_valid', sql`${t.client} in ('web', 'app')`),
    check('sessions_revoked_reason_valid', sql`${t.revokedReason} in ('logout', 'refresh_reuse')`),
    check('sessions_revoked_has_reason', sql`(${t.revokedAt} is null) = (${t.revokedReason} is null)`),
  ],
);

/** Bearer secrets for a session: the web cookie, or the app's access and refresh tokens. */
export const sessionTokens = pgTable(
  'session_tokens',
  {
    /** SHA-256 of the random token. The token itself is only ever in the client's hands. */
    tokenHash: text('token_hash').primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['web', 'access', 'refresh'] }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    /** Refresh tokens only: when it was exchanged. A second exchange is theft. */
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
  },
  (t) => [
    index('session_tokens_session_id').on(t.sessionId),
    check('session_tokens_kind_valid', sql`${t.kind} in ('web', 'access', 'refresh')`),
    check('session_tokens_only_refresh_rotates', sql`${t.rotatedAt} is null or ${t.kind} = 'refresh'`),
  ],
);
