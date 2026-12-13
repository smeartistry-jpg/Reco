import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // @reco/domain ships TypeScript source, so Next compiles it alongside the app.
  transpilePackages: ['@reco/domain'],
  // The browser calls /api/* on this site and Next forwards it to the API, so the API's session
  // cookie belongs to the dashboard's own domain (no cross-site cookies or CORS needed).
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://localhost:3000'}/:path*` }];
  },
};

export default nextConfig;
