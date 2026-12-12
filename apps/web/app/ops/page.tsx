import Link from 'next/link';

// Placeholder for the ops console. Ops routes get their own role checks when auth lands (RECO-M0-06).
export default function OpsPage() {
  return (
    <main>
      <h1>Reco ops console</h1>
      <p>Nothing here yet.</p>
      <p>
        <Link href="/">Back to dashboard</Link>
      </p>
    </main>
  );
}
