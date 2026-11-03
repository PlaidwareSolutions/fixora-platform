/**
 * FIX-HOME-006 AC-02 (requirement invariant 1; FD-01 consequences): the time zone is market data,
 * so the launch market's zone name appears only in the seed migration `0017` and in tests. The walk
 * covers every source tree of the repository (not `docs/`, which records the decision); test files
 * and `test-support` modules are tests. It runs under `pnpm test` through `workspace:test`, outside
 * the Turbo cache, so a change in any package is seen.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ZONE = ['America', 'Chicago'].join('/');
const TREES = [
  'apps',
  'contracts',
  'deploy',
  'domains',
  'engineering',
  'packages',
  'platform',
  'scripts',
  'tests',
];
const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'out']);
const TEXT = /\.(?:[cm]?[jt]sx?|json|ya?ml|sql|toml|md|css|html)$/;
const TEST = /(?:\.test\.[cm]?[jt]sx?$|\.test-support\.[cm]?[jt]sx?$|\/test-support\/)/;
const SEED = 'platform/database/migrations/0017_home-geography.sql';

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile() && TEXT.test(entry.name)) yield full;
  }
}

/** Every non-test source file under `base` that names the zone, repository-relative. */
export function filesNamingZone(base) {
  const found = [];
  for (const tree of TREES) {
    for (const file of walk(join(base, tree))) {
      const rel = relative(base, file).split('\\').join('/');
      if (rel === SEED || TEST.test(rel)) continue;
      if (readFileSync(file, 'utf8').includes(ZONE)) found.push(rel);
    }
  }
  return found.sort();
}

describe('FIX-HOME-006 AC-02: no source holds the launch time zone as a constant', () => {
  test('only the seed migration and tests name it', () => {
    assert.deepEqual(filesNamingZone(root), []);
    assert.ok(readFileSync(join(root, SEED), 'utf8').includes(ZONE));
  });

  test('the walk finds the zone in source and skips tests, test support, the seed and dependencies', () => {
    const base = mkdtempSync(join(tmpdir(), 'fixora-zone-scan-'));
    try {
      const put = (rel, text) => {
        mkdirSync(dirname(join(base, rel)), { recursive: true });
        writeFileSync(join(base, rel), text);
      };
      const constant = `export const zone = '${ZONE}';\n`;
      put('domains/alpha/src/domain/zone.ts', constant);
      put('deploy/railway/development.json', `{ "TZ": "${ZONE}" }\n`);
      put('domains/alpha/src/domain/zone.test.ts', constant);
      put('apps/api/src/test-support/zone.ts', constant);
      put('domains/alpha/node_modules/x/index.js', constant);
      put(SEED, `-- ${ZONE}\n`);
      assert.deepEqual(filesNamingZone(base), [
        'deploy/railway/development.json',
        'domains/alpha/src/domain/zone.ts',
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
