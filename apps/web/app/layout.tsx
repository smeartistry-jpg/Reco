import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { environmentBanner } from './environment.ts';

export const metadata: Metadata = {
  title: 'Reco',
  description: 'Reco business dashboard and ops console',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const banner = environmentBanner(process.env.RECO_ENV);
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', margin: 0 }}>
        {banner && (
          <div role="note" style={{ background: '#b45309', color: '#fff', padding: '8px 32px', fontWeight: 600 }}>
            {banner}
          </div>
        )}
        <div style={{ padding: 32 }}>{children}</div>
      </body>
    </html>
  );
}
