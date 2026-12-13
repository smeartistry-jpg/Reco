// Structured JSON logs that never carry secrets or personal data (AGENTS.md).
// Two layers: any field whose NAME looks sensitive is replaced, and any string VALUE that
// looks like a phone number or an email is masked, so a phone pasted into a free-text
// field or an error message is still caught.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { FastifyServerOptions } from 'fastify';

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

// An incoming X-Request-Id is honoured only if it is short and plain, so a caller can't
// inject newlines or huge strings into every log line.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function requestIdFrom(req: IncomingMessage): string {
  const header = req.headers['x-request-id'];
  return typeof header === 'string' && SAFE_REQUEST_ID.test(header) ? header : randomUUID();
}

export interface LogStream {
  write(line: string): void;
}

export function loggerOptions(opts: { level?: string; stream?: LogStream } = {}): FastifyServerOptions['logger'] {
  return {
    level: opts.level ?? 'info',
    ...(opts.stream ? { stream: opts.stream } : {}),
    formatters: {
      level: (label) => ({ level: label }),
      log: (obj) => scrub(obj) as Record<string, unknown>,
    },
    hooks: {
      // Message strings too, in case one is built from input.
      logMethod(args, method) {
        method.apply(this, args.map((a) => (typeof a === 'string' ? scrubString(a) : a)) as Parameters<typeof method>);
      },
    },
  };
}
