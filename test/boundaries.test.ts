// Repo-level guardrails from AGENTS.md that are not covered by a single workspace's tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve, sep } from 'node:path';

const root = join(import.meta.dirname, '..');
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const workspaces = () =>
  ['apps', 'packages'].flatMap((dir) =>
    readdirSync(join(root, dir), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(root, dir, d.name, 'package.json')))
      .map((d) => join(dir, d.name)),
  );

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return tsFiles(p);
    return d.name.endsWith('.ts') ? [p] : [];
  });
}

test('domain package has zero runtime dependencies', () => {
  const pkg = readJson('packages/domain/package.json');
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
  assert.deepEqual(Object.keys(pkg.peerDependencies ?? {}), []);
  assert.deepEqual(Object.keys(pkg.optionalDependencies ?? {}), []);
});

test('domain source imports only its own files', () => {
  const importRe =
    /(?:^|\s)(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\s)import\s+['"]([^'"]+)['"]/g;
  const src = join(root, 'packages/domain/src');
  const offenders: string[] = [];
  for (const file of tsFiles(src)) {
    for (const m of readFileSync(file, 'utf8').matchAll(importRe)) {
      const spec = m[1] ?? m[2] ?? m[3];
      const relative = spec.startsWith('./') || spec.startsWith('../');
      if (!relative || !resolve(dirname(file), spec).startsWith(src + sep)) offenders.push(`${file}: ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('Node version is pinned in exactly one place (root package.json engines)', () => {
  assert.match(readJson('package.json').engines.node, /^>=22\.18/);
  for (const ws of workspaces()) {
    assert.equal(readJson(join(ws, 'package.json')).engines, undefined, `${ws} must not pin Node itself`);
  }
  for (const f of ['.nvmrc', '.node-version', '.tool-versions']) {
    assert.equal(existsSync(join(root, f)), false, `${f} would be a second Node pin`);
  }
});

test('every app workspace depends on @reco/domain', () => {
  for (const ws of workspaces().filter((w) => w.startsWith('apps'))) {
    assert.equal(readJson(join(ws, 'package.json')).dependencies?.['@reco/domain'], 'workspace:*', ws);
  }
});
