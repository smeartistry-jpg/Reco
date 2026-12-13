'use client';
// Business dashboard sign-in: email, then the 6-digit code. The API sets an HttpOnly session
// cookie, so this page never sees or stores a token. /api/* is proxied to the API (next.config.ts),
// which keeps the cookie on this site's own domain.
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

async function post(path: string, body: object) {
  const res = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = res.status === 204 ? null : await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, detail: json?.detail as string | undefined };
}

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await post('/auth/otp/request', { email });
    setBusy(false);
    if (!res.ok) return setMessage(res.detail ?? 'Check the email address and try again.');
    setMessage('If that email has a Reco account, a 6-digit code is on its way. It expires in 10 minutes.');
    setStep('code');
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await post('/auth/otp/verify', { email, code, client: 'web' });
    setBusy(false);
    if (res.ok) return router.push('/');
    setMessage(res.detail ?? 'That code did not work.');
  }

  return (
    <main style={{ maxWidth: 360 }}>
      <h1>Sign in to Reco</h1>
      {step === 'email' ? (
        <form onSubmit={sendCode}>
          <label htmlFor="email">Work email</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} style={{ display: 'block', width: '100%', margin: '8px 0' }} />
          <button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send code'}</button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <label htmlFor="code">6-digit code</label>
          <input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} style={{ display: 'block', width: '100%', margin: '8px 0' }} />
          <button type="submit" disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</button>{' '}
          <button type="button" onClick={() => { setStep('email'); setCode(''); setMessage(null); }}>Use a different email</button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </main>
  );
}
