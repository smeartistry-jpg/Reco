import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Render runs this CLI as the pre-deploy step (render.yaml). A non-zero exit is what makes
// Render abort the deploy and keep the old version serving.
const cli = join(import.meta.dirname, '..', 'src', 'migrate-cli.ts');

test('when migrating fails, db:migrate exits non-zero (aborting the deploy) and never prints the password', () => {
  const run = spawnSync(process.execPath, [cli], {
    env: { ...process.env, DATABASE_URL: 'postgres://reco:hunter2-not-real@127.0.0.1:1/reco' },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /migration failed/);
  assert.ok(!`${run.stdout}${run.stderr}`.includes('hunter2'), 'the connection password must not reach deploy logs');
});

test('without DATABASE_URL, db:migrate exits non-zero instead of deploying against nothing', () => {
  const env = { ...process.env };
  delete env.DATABASE_URL;
  const run = spawnSync(process.execPath, [cli], { env, encoding: 'utf8', cwd: '/', timeout: 30_000 });
  assert.equal(run.status, 1);
});
