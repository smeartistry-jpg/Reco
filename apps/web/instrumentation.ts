// Sentry on the dashboard's server side (RECO-M0-09). Next.js calls register() once at startup.
// Off unless SENTRY_DSN is set. Events are scrubbed by @reco/telemetry before they leave.
import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from '@reco/telemetry';

export function register() {
  if (!process.env.SENTRY_DSN) return;
  Sentry.init(sentryOptions({ dsn: process.env.SENTRY_DSN, service: 'web', environment: process.env.RECO_ENV, release: process.env.RENDER_GIT_COMMIT }));
}

// Errors thrown while rendering pages or running route handlers.
export const onRequestError = Sentry.captureRequestError;
