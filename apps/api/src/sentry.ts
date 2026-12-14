// Sends unexpected API errors to Sentry (RECO-M0-09). Off unless SENTRY_DSN is set.
import * as Sentry from '@sentry/node';
import { sentryOptions } from '@reco/telemetry';
import type { ErrorReporter } from './app.ts';

export function startSentry(env: NodeJS.ProcessEnv = process.env): { reportError?: ErrorReporter; close: () => Promise<void> } {
  if (!env.SENTRY_DSN) return { close: async () => undefined };
  Sentry.init(sentryOptions({ dsn: env.SENTRY_DSN, service: 'api', environment: env.RECO_ENV, release: env.RENDER_GIT_COMMIT }));
  return {
    // The requestId tag is the same ID as in our logs and the x-request-id response header.
    reportError: (err, { requestId, userId, route }) =>
      Sentry.withScope((scope) => {
        scope.setTag('requestId', requestId);
        scope.setTag('route', route);
        if (userId) scope.setUser({ id: userId });
        Sentry.captureException(err);
      }),
    close: async () => {
      await Sentry.close(2_000);
    },
  };
}
