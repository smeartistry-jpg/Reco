// Structured JSON logs that never carry secrets or personal data (AGENTS.md). The scrubbing
// itself lives in @reco/telemetry so Sentry events go through exactly the same rules.

import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { FastifyServerOptions } from 'fastify';

export { REDACTED, isSensitiveKey, scrub, scrubString } from '@reco/telemetry';
import { scrub, scrubString } from '@reco/telemetry';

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
