// Which environment this dashboard is, for the banner on every page (RECO-M0-09).
// RECO_ENV is set per Render environment: staging shows the banner, production never does.
export function environmentBanner(recoEnv: string | undefined): string | null {
  if (!recoEnv || recoEnv === 'production' || recoEnv === 'development') return null;
  return `${recoEnv.toUpperCase()}: test environment. Data here is not real and may be wiped.`;
}
