import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // @reco/domain ships TypeScript source, so Next compiles it alongside the app.
  transpilePackages: ['@reco/domain'],
};

export default nextConfig;
