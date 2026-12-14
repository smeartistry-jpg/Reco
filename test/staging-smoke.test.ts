import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runSmoke } from '../scripts/staging-smoke.ts';

// A fake staging: the API and dashboard on one local port, serving whatever commit we say.
async function fakeStaging(state: { commit: string; readyStatus?: number; loginHtml?: string }) {
  const server: Server = createServer((req, res) => {
    if (req.url === '/api/version' || req.url === '/api/readyz') {
      res.writeHead(req.url === '/api/readyz' ? (state.readyStatus ?? 200) : 200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(req.url === '/api/version' ? { commit: state.commit } : { status: 'ready' }));
    }
    if (req.url === '/web/login') {
      res.writeHead(200, { 'content-type': 'text/html', 'x-reco-commit': state.commit });
      return res.end(state.loginHtml ?? '<h1>Sign in to Reco</h1>');
    }
    if (req.url === '/web/api/readyz') return res.writeHead(state.readyStatus ?? 200).end();
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { apiUrl: `${base}/api`, webUrl: `${base}/web`, close: () => new Promise((r) => server.close(r)) };
}

test('the smoke test waits for the merged commit to be live, then passes on /readyz and the login page', async (t) => {
  const state = { commit: 'old' };
  const s = await fakeStaging(state);
  t.after(s.close);
  setTimeout(() => (state.commit = 'new'), 50);
  await runSmoke({ ...s, commit: 'new', pollMs: 10, timeoutMs: 5_000, log: () => undefined });
});

test('a deploy that never goes live (failed migration, old version still serving) fails the smoke test', async (t) => {
  const s = await fakeStaging({ commit: 'old' });
  t.after(s.close);
  await assert.rejects(runSmoke({ ...s, commit: 'new', pollMs: 10, timeoutMs: 100, log: () => undefined }), /never started serving new/);
});

test('a live deploy whose database is unreachable fails the smoke test', async (t) => {
  const s = await fakeStaging({ commit: 'new', readyStatus: 503 });
  t.after(s.close);
  await assert.rejects(runSmoke({ ...s, commit: 'new', pollMs: 10, timeoutMs: 1_000, log: () => undefined }), /readyz answered 503/);
});

test('a login page without the sign-in form fails the smoke test', async (t) => {
  const s = await fakeStaging({ commit: 'new', loginHtml: '<h1>Application error</h1>' });
  t.after(s.close);
  await assert.rejects(runSmoke({ ...s, commit: 'new', pollMs: 10, timeoutMs: 1_000, log: () => undefined }), /without the sign-in form/);
});
