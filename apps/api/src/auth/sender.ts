// How codes reach people: email for business users, SMS for technicians. Real providers plug in
// behind OtpSender later; until then the console sender prints codes for local development.
import type { LoginIdentity } from '@reco/domain';

export interface OtpSender {
  send(to: LoginIdentity, code: string): Promise<void>;
}

/**
 * Development only. Writes straight to stderr, not to the structured logs, and the API refuses
 * to start with it in production (senderFromEnv), so codes never land in a log store.
 */
export const consoleSender: OtpSender = {
  async send(to, code) {
    process.stderr.write(`[dev otp] ${to.channel} to ${to.address}: ${code}\n`);
  },
};

/**
 * Staging until a real email/SMS provider exists: the request succeeds but no code goes anywhere,
 * so no code can land in a log store. Logs only that a code was dropped, never who for or what.
 */
export const disabledSender: OtpSender = {
  async send(to) {
    process.stderr.write(`${JSON.stringify({ level: 'warn', msg: 'one-time code not delivered: OTP_SENDER=disabled', channel: to.channel })}\n`);
  },
};

export function senderFromEnv(env: NodeJS.ProcessEnv = process.env): OtpSender {
  const kind = env.OTP_SENDER ?? 'console';
  if (kind === 'disabled') return disabledSender;
  if (kind !== 'console') throw new Error(`Unknown OTP_SENDER "${kind}". Use "console" (local) or "disabled".`);
  if (env.NODE_ENV === 'production') throw new Error('OTP_SENDER=console prints codes and is not allowed in production.');
  return consoleSender;
}

export function authSecretFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error('AUTH_SECRET must be set to at least 32 random characters.');
  return secret;
}
