// Secrets for login. Codes and tokens leave the server once, to the user, and are stored only
// as hashes, so a copy of the database can't be used to sign in.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { OTP_RULES } from '@reco/domain';

/** A uniformly random code, leading zeros included ("004213"). */
export const generateCode = (): string => String(randomInt(0, 10 ** OTP_RULES.digits)).padStart(OTP_RULES.digits, '0');

/**
 * A 6-digit code has only a million values, so a plain hash could be reversed by trying them all.
 * Keying the hash with AUTH_SECRET (kept outside the database) and the window's id stops that.
 */
export const hashCode = (secret: string, challengeId: string, code: string): string =>
  createHmac('sha256', secret).update(`${challengeId}:${code}`).digest('hex');

/** Compares in constant time, so response timing can't reveal how many characters matched. */
export function codeMatches(secret: string, challengeId: string, code: string, storedHash: string): boolean {
  const a = Buffer.from(hashCode(secret, challengeId, code), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 256 random bits: unguessable, so a fast unkeyed hash is enough for storage. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
