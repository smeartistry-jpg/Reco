// Database side of login. Each function is one transaction. The rules come from @reco/domain;
// this file only loads rows, asks the rules, and writes what they decided.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { SESSION_RULES, decideRefresh, decideRequest, decideVerify, type LoginIdentity, type VerifyOutcome } from '@reco/domain';
import { codeMatches, generateCode, hashCode, hashToken, newToken } from './crypto.ts';

export interface AuthContext {
  pool: pg.Pool;
  secret: string;
  now: () => Date;
}

export type Client = 'web' | 'app';
export interface IssuedTokens {
  sessionId: string;
  user: { id: string; role: string };
  web?: { token: string; expiresAt: Date };
  app?: { accessToken: string; accessTokenExpiresAt: Date; refreshToken: string; refreshTokenExpiresAt: Date };
}

async function inTransaction<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Locks the user's row, so two requests for the same person (two taps on "send code", or a
 * request racing a verify) run one after the other instead of both opening a window.
 */
async function lockUser(c: pg.PoolClient, who: LoginIdentity) {
  const column = who.channel === 'email' ? 'email' : 'phone';
  const { rows } = await c.query<{ id: string; role: string }>(`SELECT id, role FROM users WHERE ${column} = $1 FOR UPDATE`, [who.address]);
  return rows[0] ?? null;
}

async function openWindow(c: pg.PoolClient, userId: string) {
  const { rows } = await c.query<{ id: string; code_hash: string; attempts: number; expires_at: Date; closed_at: Date | null }>(
    'SELECT id, code_hash, attempts, expires_at, closed_at FROM otp_challenges WHERE user_id = $1 AND closed_at IS NULL',
    [userId],
  );
  const r = rows[0];
  return r ? { id: r.id, codeHash: r.code_hash, attempts: r.attempts, expiresAt: r.expires_at, closedAt: r.closed_at } : null;
}

/** Returns the code to send, or null when nothing should be sent (no account, or locked). */
export function requestCode(ctx: AuthContext, who: LoginIdentity): Promise<{ code: string; challengeId: string; userId: string } | null> {
  return inTransaction(ctx.pool, async (c) => {
    const user = await lockUser(c, who);
    if (!user) return null;
    const now = ctx.now();
    const current = await openWindow(c, user.id);
    const decision = decideRequest(current, now);
    if (decision.action === 'refuse_locked') return null;

    const code = generateCode();
    if (decision.action === 'replace_code') {
      await c.query('UPDATE otp_challenges SET code_hash = $2 WHERE id = $1', [current!.id, hashCode(ctx.secret, current!.id, code)]);
      return { code, challengeId: current!.id, userId: user.id };
    }
    if (current) {
      await c.query(`UPDATE otp_challenges SET closed_at = $2, closed_reason = 'expired' WHERE id = $1`, [current.id, now]);
    }
    const id = randomUUID();
    await c.query('INSERT INTO otp_challenges (id, user_id, code_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)', [
      id,
      user.id,
      hashCode(ctx.secret, id, code),
      decision.expiresAt,
      now,
    ]);
    return { code, challengeId: id, userId: user.id };
  });
}

export type VerifyResult =
  | { ok: true; tokens: IssuedTokens; challengeId: string }
  | { ok: false; outcome: Exclude<VerifyOutcome, 'verified'>; userId?: string; challengeId?: string };

export function verifyCode(ctx: AuthContext, who: LoginIdentity, code: string, client: Client): Promise<VerifyResult> {
  return inTransaction(ctx.pool, async (c) => {
    const user = await lockUser(c, who);
    if (!user) return { ok: false, outcome: 'no_code' };
    const now = ctx.now();
    const current = await openWindow(c, user.id);
    const matches = current ? codeMatches(ctx.secret, current.id, code, current.codeHash) : false;
    const { outcome, countsAsAttempt } = decideVerify(current, matches, now);
    if (countsAsAttempt) await c.query('UPDATE otp_challenges SET attempts = attempts + 1 WHERE id = $1', [current!.id]);
    if (outcome !== 'verified') return { ok: false, outcome, userId: user.id, challengeId: current?.id };

    // Closing the window in the same transaction that creates the session: a code works once.
    await c.query(`UPDATE otp_challenges SET closed_at = $2, closed_reason = 'verified' WHERE id = $1`, [current!.id, now]);
    const tokens = await startSession(c, user, client, now);
    return { ok: true, tokens, challengeId: current!.id };
  });
}

async function insertToken(c: pg.PoolClient, sessionId: string, kind: 'web' | 'access' | 'refresh', expiresAt: Date, now: Date) {
  const token = newToken();
  await c.query('INSERT INTO session_tokens (token_hash, session_id, kind, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)', [
    hashToken(token),
    sessionId,
    kind,
    expiresAt,
    now,
  ]);
  return { token, expiresAt };
}

const after = (now: Date, ms: number) => new Date(now.getTime() + ms);

async function appTokens(c: pg.PoolClient, sessionId: string, now: Date): Promise<NonNullable<IssuedTokens['app']>> {
  const access = await insertToken(c, sessionId, 'access', after(now, SESSION_RULES.accessTtlMs), now);
  const refresh = await insertToken(c, sessionId, 'refresh', after(now, SESSION_RULES.refreshTtlMs), now);
  return { accessToken: access.token, accessTokenExpiresAt: access.expiresAt, refreshToken: refresh.token, refreshTokenExpiresAt: refresh.expiresAt };
}

async function startSession(c: pg.PoolClient, user: { id: string; role: string }, client: Client, now: Date): Promise<IssuedTokens> {
  const sessionId = randomUUID();
  await c.query('INSERT INTO sessions (id, user_id, client, created_at) VALUES ($1, $2, $3, $4)', [sessionId, user.id, client, now]);
  if (client === 'web') {
    return { sessionId, user, web: await insertToken(c, sessionId, 'web', after(now, SESSION_RULES.webTtlMs), now) };
  }
  return { sessionId, user, app: await appTokens(c, sessionId, now) };
}

export type RefreshResult =
  | { ok: true; tokens: IssuedTokens }
  | { ok: false; reason: 'unknown' | 'expired' | 'revoked' | 'reuse_detected'; sessionId?: string };

/** Single use: the old refresh token and any live access token die; a new pair is issued. */
export function refreshTokens(ctx: AuthContext, refreshToken: string): Promise<RefreshResult> {
  return inTransaction(ctx.pool, async (c) => {
    const { rows } = await c.query<{ session_id: string; expires_at: Date; rotated_at: Date | null; revoked_at: Date | null; user_id: string; role: string }>(
      `SELECT t.session_id, t.expires_at, t.rotated_at, s.revoked_at, s.user_id, u.role
         FROM session_tokens t JOIN sessions s ON s.id = t.session_id JOIN users u ON u.id = s.user_id
        WHERE t.token_hash = $1 AND t.kind = 'refresh'
        FOR UPDATE OF t, s`,
      [hashToken(refreshToken)],
    );
    const row = rows[0];
    if (!row) return { ok: false, reason: 'unknown' };
    const now = ctx.now();
    const decision = decideRefresh({ expiresAt: row.expires_at, rotatedAt: row.rotated_at, sessionRevokedAt: row.revoked_at }, now);
    if (decision === 'reuse_detected') {
      // Committed (not rolled back): the revocation must stick even though this call fails.
      await revoke(c, row.session_id, 'refresh_reuse', now);
      return { ok: false, reason: decision, sessionId: row.session_id };
    }
    if (decision !== 'rotate') return { ok: false, reason: decision, sessionId: row.session_id };

    await c.query('UPDATE session_tokens SET rotated_at = $2 WHERE token_hash = $1', [hashToken(refreshToken), now]);
    await c.query(`UPDATE session_tokens SET expires_at = $2 WHERE session_id = $1 AND kind = 'access' AND expires_at > $2`, [row.session_id, now]);
    return { ok: true, tokens: { sessionId: row.session_id, user: { id: row.user_id, role: row.role }, app: await appTokens(c, row.session_id, now) } };
  });
}

async function revoke(c: pg.PoolClient | pg.Pool, sessionId: string, reason: 'logout' | 'refresh_reuse', now: Date) {
  await c.query('UPDATE sessions SET revoked_at = $2, revoked_reason = $3 WHERE id = $1 AND revoked_at IS NULL', [sessionId, now, reason]);
}

export const logout = (ctx: AuthContext, sessionId: string) => revoke(ctx.pool, sessionId, 'logout', ctx.now());

/** Who holds this token? Web cookies and app access tokens only; refresh tokens can't call the API. */
export async function authenticate(ctx: AuthContext, token: string, kind: 'web' | 'access') {
  const { rows } = await ctx.pool.query<{ session_id: string; user_id: string; role: string }>(
    `SELECT t.session_id, s.user_id, u.role
       FROM session_tokens t JOIN sessions s ON s.id = t.session_id JOIN users u ON u.id = s.user_id
      WHERE t.token_hash = $1 AND t.kind = $2 AND t.expires_at > $3 AND s.revoked_at IS NULL`,
    [hashToken(token), kind, ctx.now()],
  );
  const r = rows[0];
  return r ? { sessionId: r.session_id, userId: r.user_id, role: r.role } : null;
}
