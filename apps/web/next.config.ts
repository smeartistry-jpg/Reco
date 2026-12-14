import type { NextConfig } from 'next';

// On Render the API is reached over the private network as host:port (render.yaml API_HOSTPORT).
const apiUrl = process.env.API_URL ?? (process.env.API_HOSTPORT ? `http://${process.env.API_HOSTPORT}` : 'http://localhost:3000');
const commit = process.env.RENDER_GIT_COMMIT ?? 'unknown';

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source, so Next compiles them alongside the app.
  transpilePackages: ['@reco/domain', '@reco/telemetry'],
  // Copied into the browser bundle at build time, for Sentry in instrumentation-client.ts.
  env: {
    NEXT_PUBLIC_SENTRY_DSN: process.env.SENTRY_DSN ?? '',
    NEXT_PUBLIC_RECO_ENV: process.env.RECO_ENV ?? 'development',
    NEXT_PUBLIC_RELEASE: commit,
  },
  // The browser calls /api/* on this site and Next forwards it to the API, so the API's session
  // cookie belongs to the dashboard's own domain (no cross-site cookies or CORS needed).
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/:path*` }];
  },
  // Lets the post-deploy smoke test see which commit is serving (.github/workflows/staging-smoke.yml).
  async headers() {
    return [{ source: '/:path*', headers: [{ key: 'x-reco-commit', value: commit }] }];
  },
};

export default nextConfig;
