// Removes secrets and personal data before anything leaves the process: log lines (apps/api,
// apps/worker) and Sentry events (all three apps). AGENTS.md: never log secrets, OTP codes,
// phone numbers, emails, bank details or end-customer names.
// Two layers: any field whose NAME looks sensitive is replaced, and any string VALUE that
// looks like a phone number or an email is masked, so a phone pasted into a free-text
// field or an error message is still caught.

export const REDACTED = '[REDACTED]';

// Compared against the key lower-cased with `_` and `-` removed, so phoneNumber,
// phone_number and x-phone all match.
const SENSITIVE_KEY =
  /authorization|cookie|password|secret|token|otp|phone|msisdn|email|bank|accountnumber|accountname|bvn|^nin$|customername/;

// Nigerian numbers (+234 / 234 / 0 followed by 7x/8x/9x) and any other +country number.
const PHONE = /(?<![\w+])(?:(?:\+?234|0)[789][01]\d{8}|\+\d{10,14})(?!\d)/g;
const EMAIL = /[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+\.[a-z]{2,}/gi;

export const isSensitiveKey = (key: string): boolean => SENSITIVE_KEY.test(key.toLowerCase().replace(/[-_]/g, ''));

export const scrubString = (s: string): string => s.replace(EMAIL, REDACTED).replace(PHONE, REDACTED);

/** Copy `value` with sensitive fields and phone/email-looking strings replaced. Never mutates. */
export function scrub(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return scrubString(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (value instanceof Error) {
    const out: Record<string, unknown> = { type: value.name, message: scrubString(value.message) };
    if (value.stack) out.stack = scrubString(value.stack);
    for (const [k, v] of Object.entries(value)) out[k] = isSensitiveKey(k) ? REDACTED : scrub(v, seen);
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => scrub(v, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = isSensitiveKey(k) ? REDACTED : scrub(v, seen);
  return out;
}
