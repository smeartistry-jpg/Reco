// Sentry in the browser (RECO-M0-09). The values are copied in at build time by next.config.ts.
// A DSN is not a secret: it only lets a browser send events to our Sentry project.
import * as Sentry from '@sentry/nextjs';
import { sentryOptions } from '@reco/telemetry';

Sentry.init(
  sentryOptions({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    service: 'web',
    environment: process.env.NEXT_PUBLIC_RECO_ENV,
    release: process.env.NEXT_PUBLIC_RELEASE,
  }),
);
