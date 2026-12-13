import Link from 'next/link';
import { JOB_STATES } from '@reco/domain';

// Placeholder for the business dashboard. Real screens arrive with later issues.
export default function HomePage() {
  return (
    <main>
      <h1>Reco business dashboard</h1>
      <p>Domain core linked: {JOB_STATES.length} job states.</p>
      <p>
        <Link href="/login">Sign in</Link> · <Link href="/ops">Ops console</Link>
      </p>
    </main>
  );
}
