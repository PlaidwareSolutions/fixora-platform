/**
 * FIX-HO-002 AC-05 / AC-11 geography check tests: temporary source and chunk trees with and without
 * geography, the corridor names read from the founder record, and findings that never echo content.
 * Offending values are assembled at runtime.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { corridorNames, inspectGeography, main, scanFiles } from './check-homeowner-geography.mjs';

const roots = [];
const FD =
  '1. **Corridor.** The launch corridor is West / Southwest Greater Houston: Alpha, Beta Gamma and Delta City (Omega County and the neighbouring parts of Harris and Waller counties).\n';

function tree(files, { record = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'geo-check-'));
  roots.push(root);
  const all = record
    ? { 'docs/01-business/founder-decisions/FD-01-launch-corridor.md': FD, ...files }
    : files;
  for (const [rel, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const SRC = 'apps/homeowner/src/lib/x.ts';
const ZIP = ['7', '7', '0', '0', '2'].join('');
const ZONE = ['America', 'New_York'].join('/');
const PLACEHOLDER = ['acd061c7', '60c3', '4619', 'b6e2', 'c138cbb34abe'].join('-');

describe('the corridor names', () => {
  test('are read from statement 1 of the record', () => {
    const root = tree({});
    assert.deepEqual(corridorNames(root), ['Alpha', 'Beta Gamma', 'Delta City', 'Omega']);
  });
});

describe('the sources', () => {
  test('a clean tree passes', () => {
    const root = tree({ [SRC]: "export const COUNTRY = 'US';\n" });
    assert.deepEqual(inspectGeography(root).findings, []);
    assert.equal(main(['--root', root]), 0);
  });

  test('a ZIP literal fails', () => {
    const root = tree({ [SRC]: `export const z = '${ZIP}';\n` });
    assert.deepEqual(inspectGeography(root).findings, [{ path: SRC, code: 'GEO_ZIP_LITERAL' }]);
    assert.equal(main(['--root', root]), 1);
  });

  test('a ZIP+4 literal fails', () => {
    const root = tree({ [SRC]: `const z = "${ZIP}-1234";\n` });
    assert.equal(inspectGeography(root).findings[0].code, 'GEO_ZIP_LITERAL');
  });

  test('numbers and long digit runs that are not ZIP literals pass', () => {
    const root = tree({ [SRC]: 'const a = 12345;\nconst b = "1234567";\n' });
    assert.deepEqual(inspectGeography(root).findings, []);
  });

  test('a time-zone literal fails', () => {
    const root = tree({ [SRC]: `const t = '${ZONE}';\n` });
    assert.equal(inspectGeography(root).findings[0].code, 'GEO_TIME_ZONE');
  });

  test('a seeded placeholder identifier fails', () => {
    const root = tree({ [SRC]: `const m = '${PLACEHOLDER}';\n` });
    assert.equal(inspectGeography(root).findings[0].code, 'GEO_PLACEHOLDER_ID');
  });

  test('a corridor name fails, whatever its case', () => {
    const root = tree({ [SRC]: '// serving DELTA city\n' });
    assert.equal(inspectGeography(root).findings[0].code, 'GEO_CORRIDOR_NAME');
  });

  test('test files are not scanned', () => {
    const root = tree({
      'apps/homeowner/src/lib/x.test.ts': `const z = '${ZIP}';\n`,
      'apps/homeowner/src/lib/test-support/y.ts': `const z = '${ZIP}';\n`,
    });
    assert.deepEqual(inspectGeography(root).findings, []);
  });

  test('findings never echo content', () => {
    const root = tree({ [SRC]: `const z = '${ZIP}'; const t = '${ZONE}';\n` });
    const text = JSON.stringify(inspectGeography(root));
    assert.ok(!text.includes(ZIP) && !text.includes(ZONE));
  });
});

describe('the built chunks', () => {
  const CHUNK = 'apps/homeowner/.next/static/chunks/a.js';

  test('a time zone in a chunk fails; a bare ZIP-like number does not', () => {
    const root = tree({ [CHUNK]: `var a="${ZONE}",b="${ZIP}";\n` });
    assert.deepEqual(
      inspectGeography(root).findings.map((f) => f.code),
      ['GEO_TIME_ZONE'],
    );
  });

  test('a clean chunk passes', () => {
    const root = tree({ [CHUNK]: 'var a=1;\n' });
    assert.deepEqual(inspectGeography(root).findings, []);
  });
});

describe('the files a change adds (AC-11)', () => {
  test('scanFiles applies the same rules to given files', () => {
    const root = tree({});
    assert.deepEqual(scanFiles([{ path: 'a.ts', text: `x('${ZIP}')` }], root), [
      { path: 'a.ts', code: 'GEO_ZIP_LITERAL' },
    ]);
  });
});

describe('missing input', () => {
  test('a missing founder record fails closed', () => {
    const root = tree({ [SRC]: 'export {};\n' }, { record: false });
    assert.equal(main(['--root', root]), 2);
  });

  test('an unknown option is a usage error', () => {
    assert.equal(main(['--nope']), 2);
  });
});
