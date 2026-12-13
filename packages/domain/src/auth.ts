// Login with one-time codes (RECO-M0-05): the rules, with no I/O. The API supplies the clock,
// the random code, the hashes and the database; this file only decides what is allowed.

export const OTP_RULES = {
  digits: 6,
  /** A code window lasts 10 minutes from the FIRST request; asking again does not extend it. */
  ttlMs: 10 * 60_000,
  /** Verify attempts per window, right or wrong. Asking for a new code does not reset them. */
  maxAttempts: 5,
} as const;

export const SESSION_RULES = {
  /** Business dashboard cookie. */
  webTtlMs: 14 * 24 * 60 * 60_000,
  /** Technician app: short-lived access token, renewed with the refresh token. */
  accessTtlMs: 15 * 60_000,
  refreshTtlMs: 30 * 24 * 60 * 60_000,
} as const;

/** Business users and ops sign in by email; technicians by SMS to their phone. */
export type LoginIdentity = { channel: 'email'; address: string } | { channel: 'sms'; address: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/;

/** Lower-cased and trimmed, or null when it can't be an email address. */
export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/**
 * E.164 (+2348031234567), or null. Nigerian local formats are accepted: 08031234567,
 * 2348031234567, with spaces, dashes or brackets. Other countries must start with +.
 */
export function normalizePhone(raw: string): string | null {
  const s = raw.replace(/[\s\-().]/g, '');
  const ng = /^(?:\+?234|0)([789][01]\d{8})$/.exec(s);
  if (ng) return `+234${ng[1]}`;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

export const isWellFormedCode = (code: string): boolean => new RegExp(`^\\d{${OTP_RULES.digits}}$`).test(code);

/** What the rules need to know about a user's current code window. */
export interface OtpWindow {
  expiresAt: Date;
  attempts: number;
  /** Set once the code was used (verified) or the window was replaced after it expired. */
  closedAt: Date | null;
}

export const isWindowLive = (w: OtpWindow, now: Date): boolean => w.closedAt === null && now < w.expiresAt;

export type RequestDecision =
  /** No live window: close the old one (if any) and open a new one with a new code. */
  | { action: 'open_window'; expiresAt: Date }
  /** Live window with attempts left: send a new code in it. The old code dies; expiry and attempts stay. */
  | { action: 'replace_code' }
  /** All attempts used: send nothing until the window ends. The caller still answers as if it sent. */
  | { action: 'refuse_locked' };

/** One live code per identity, and asking again never buys more attempts. */
export function decideRequest(current: OtpWindow | null, now: Date): RequestDecision {
  if (!current || !isWindowLive(current, now)) {
    return { action: 'open_window', expiresAt: new Date(now.getTime() + OTP_RULES.ttlMs) };
  }
  return current.attempts >= OTP_RULES.maxAttempts ? { action: 'refuse_locked' } : { action: 'replace_code' };
}

export type VerifyOutcome = 'verified' | 'wrong_code' | 'no_code' | 'used' | 'expired' | 'locked';

/**
 * `countsAsAttempt` is true when the caller must add one to the window's attempts: every check
 * against a live, unlocked window counts, including the successful one.
 */
export function decideVerify(
  current: OtpWindow | null,
  codeMatches: boolean,
  now: Date,
): { outcome: VerifyOutcome; countsAsAttempt: boolean } {
  if (!current) return { outcome: 'no_code', countsAsAttempt: false };
  if (current.closedAt) return { outcome: 'used', countsAsAttempt: false };
  if (now >= current.expiresAt) return { outcome: 'expired', countsAsAttempt: false };
  if (current.attempts >= OTP_RULES.maxAttempts) return { outcome: 'locked', countsAsAttempt: false };
  return { outcome: codeMatches ? 'verified' : 'wrong_code', countsAsAttempt: true };
}

export interface RefreshTokenState {
  expiresAt: Date;
  /** Set when this token was exchanged for a new pair. */
  rotatedAt: Date | null;
  sessionRevokedAt: Date | null;
}

export type RefreshDecision = 'rotate' | 'reuse_detected' | 'expired' | 'revoked';

/**
 * Refresh tokens are single use. Seeing one a second time means two parties hold it (the
 * phone and a thief), and we can't tell which is which, so the caller revokes the whole session.
 */
export function decideRefresh(token: RefreshTokenState, now: Date): RefreshDecision {
  if (token.sessionRevokedAt) return 'revoked';
  if (token.rotatedAt) return 'reuse_detected';
  if (now >= token.expiresAt) return 'expired';
  return 'rotate';
}
