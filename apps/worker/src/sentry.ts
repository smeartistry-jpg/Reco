// Sends errors that need a human (dead-lettered jobs, queue errors) to Sentry (RECO-M0-09).
// Off unless SENTRY_DSN is set.
import * as Sentry from '@sentry/node';
import { sentryOptions } from '@reco/telemetry';

export function startSentry(env: NodeJS.ProcessEnv = process.env) {
  if (!env.SENTRY_DSN) return { reportError: undefined, close: async () => undefined };
  Sentry.init(sentryOptions({ dsn: env.SENTRY_DSN, service: 'worker', environment: env.RECO_ENV, release: env.RENDER_GIT_COMMIT }));
  return {
    reportError: (err: Error, context: Record<string, unknown>) =>
      Sentry.withScope((scope) => {
        // IDs only (topic, jobId, outboxId): payloads never go to Sentry.
        for (const [key, value] of Object.entries(context)) scope.setTag(key, String(value));
        Sentry.captureException(err);
      }),
    close: async () => {
      await Sentry.close(2_000);
    },
  };
}
