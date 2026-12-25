import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ACTION_KEY } from './claims/offer';

/**
 * The analytics catalogue (FIX-OPSW-015 D-9; specification sections 15 and 22 item 8): the report and
 * action names in this application's source, and in the staff shell it uses, are exactly the ones the
 * README lists, so an undocumented report cannot be added and a removed one cannot stay listed.
 */

const ROOT = join(import.meta.dirname, '../..');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    const skipped = /\.test\.tsx?$|^test-|^fixtures\.ts$/.test(name);
    return /\.tsx?$/.test(name) && !skipped ? [path] : [];
  });
const SOURCE = [...files(join(ROOT, 'src')), ...files(join(ROOT, '../../packages/staff-shell/src'))]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');
const README = readFileSync(join(ROOT, 'README.md'), 'utf8');
const CATALOGUE = README.slice(
  README.indexOf('## Analytics catalogue'),
  README.indexOf('## What is deliberately not here'),
);

const found = (text: string, ...patterns: RegExp[]): string[] => [
  ...new Set(patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => m[1] ?? ''))),
];

/** The names a report may take: a literal, or one of the ways the source hands a literal over. */
const NAMES = found(
  SOURCE,
  /\bname: '([a-z]+(?:_[a-z]+)+)'/g,
  /\b(?:ok|failed): '([a-z]+(?:_[a-z]+)+)'/g,
  /\breportName="([a-z_]+)"/g,
  /\breport\('([a-z]+(?:_[a-z]+)+)'\)/g,
  /name: REFUSALS\.has\([^)]*\) \? '([a-z_]+)'/g,
  /name: REFUSALS\.has\([^)]*\) \? '[a-z_]+' : '([a-z_]+)'/g,
  /report\('error', '([a-z_]+)'/g,
  /report\('funnel', [^,)]*\? '([a-z_]+)'/g,
  /report\('funnel', [^,)]*\? '[a-z_]+' : '([a-z_]+)'/g,
).sort();

describe('the analytics catalogue', () => {
  it('lists exactly the report names the source sends', () => {
    expect(NAMES.length).toBeGreaterThan(40);
    expect(found(CATALOGUE, /^\| `([a-z_]+)` +\|/gm).sort()).toEqual(NAMES);
  });

  it('knows every way a report names itself, so a new way cannot hide a name', () => {
    const calls = [...SOURCE.matchAll(/reporter\.report\(\{([\s\S]*?)\n? *\}\);/g)].map(
      (m) => /(?:\bname(?:: ([^,\n]+))?,|\.\.\.([A-Z_]+))/.exec(m[1] ?? '') ?? [],
    );
    expect(calls.length).toBeGreaterThan(20);
    const indirect = calls
      .map((m) => m[1] ?? m[2] ?? 'name')
      .filter((name) => !/^'[a-z_]+'$/.test(name));
    expect([...new Set(indirect)].sort()).toEqual([
      "REFUSALS.has(access.state) ? 'access_denied' : 'access_check_failed'",
      'TIMELINE_READ_REPORT',
      'name',
      'names.failed',
      'names.ok',
      'report.name',
    ]);
  });

  it('lists exactly the actions the source sends', () => {
    const templates = found(SOURCE, /reportAs=\{(`[^`]+`)\}/g).sort();
    expect(templates).toEqual(['`claim_${action}`', '`complaint_${step}`']);
    const actions = [
      ...found(SOURCE, /\breportAs="([a-z_]+)"/g, /action\.run\(\s*'([a-z_-]+)'/g),
      // the evidence and decision steps have forms, and names, of their own
      ...Object.keys(ACTION_KEY)
        .filter((action) => action !== 'evidence' && action !== 'decide')
        .map((action) => `claim_${action}`),
      // a payment command that is one of two (FIX-OPSW-008): the call's, and a payout's
      ...found(
        SOURCE,
        /reportAs=\{[^}]*\? '([a-z_]+)' : '[a-z_]+'\}/g,
        /reportAs=\{[^}]*\? '[a-z_]+' : '([a-z_]+)'\}/g,
        /reportAs=\{[^}]*\? '([a-z_]+)' : kind\}/g,
      ),
      ...['release', 'retry'],
      ...['triage', 'investigate', 'propose', 'resolve', 'close'].map((s) => `complaint_${s}`),
    ];
    const listed = CATALOGUE.slice(
      CATALOGUE.indexOf('The actions'),
      CATALOGUE.indexOf('Section 15 names'),
    );
    expect(found(listed, /`([a-z_-]+)`/g).sort()).toEqual([...new Set(actions)].sort());
  });
});
