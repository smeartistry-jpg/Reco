// Settings shared by Sentry in api, worker and web (RECO-M0-09). Plain objects, no Sentry
// import, so each app passes them to its own SDK (@sentry/node or @sentry/nextjs).
import { scrub } from './scrub.ts';

type Json = Record<string, unknown>;

/**
 * Runs on every event before it leaves the process. Sentry's own `sendDefaultPii: false` keeps
 * IPs, cookies and bodies out by default; this is the second layer, using the same rules as our
 * logs: sensitive field names (authorization, cookie, otp, phone, email, bank...) are replaced
 * and phone numbers or emails inside any string (messages, stack traces) are masked.
 */
export function scrubEvent<T>(event: T): T {
  const e = scrub(event) as Json;
  // Query strings can carry anything (codes, phone numbers): drop them, keep the path.
  const request = e.request as Json | undefined;
  if (request) {
    delete request.query_string;
    delete request.cookies;
    delete request.data;
    if (typeof request.url === 'string') request.url = request.url.split('?')[0];
  }
  // We only ever attach the user's ID.
  const user = e.user as Json | undefined;
  if (user) e.user = typeof user.id === 'string' ? { id: user.id } : undefined;
  return e as T;
}

export interface SentrySettings {
  /** Empty or unset turns Sentry off (local development, tests). */
  dsn?: string;
  service: 'api' | 'worker' | 'web';
  /** RECO_ENV: staging, production... */
  environment?: string;
  /** The git commit being run (Render sets RENDER_GIT_COMMIT). */
  release?: string;
}

export function sentryOptions(s: SentrySettings) {
  return {
    dsn: s.dsn || undefined,
    enabled: Boolean(s.dsn),
    environment: s.environment ?? 'development',
    release: s.release || undefined,
    sendDefaultPii: false,
    // Errors only for now; performance tracing can come later.
    tracesSampleRate: 0,
    initialScope: { tags: { service: s.service } },
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubEvent,
  };
}
