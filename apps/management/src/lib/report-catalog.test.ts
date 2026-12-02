import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'vitest';

/**
 * The analytics catalogue (FIX-MGMT-015 D-5; specification sections 15 and 22 item 8): every report
 * name and every action name in this application's source, and in the staff shell it uses, is a row
 * or an action of the README's catalogue, so an undocumented report cannot be added.
 */

const ROOT = new URL('../..', import.meta.url).pathname;
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    // test files and test helpers (`test-api.ts`, `test-services.tsx`, `test-support.tsx`) report nothing
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$|^test-/.test(name) ? [path] : [];
  });
const SOURCE = [...files(join(ROOT, 'src')), ...files(join(ROOT, '../../packages/staff-shell/src'))]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');

const README = readFileSync(join(ROOT, 'README.md'), 'utf8');
const CATALOGUE = README.slice(
  README.indexOf('## Analytics catalogue'),
  README.indexOf('## Pages hold no data'),
);

const found2 = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map((match) => match[1] ?? '');
const found = (pattern: RegExp): string[] => found2(SOURCE, pattern);

describe('the analytics catalogue', () => {
  test('every report name in the source is a catalogue row', () => {
    const names = new Set([
      ...found(/\bname: '([a-z][a-z_]*)',/g),
      ...found(/\b(?:ok|failed): '([a-z][a-z_]*)'/g),
      ...found(/name: REFUSALS\.has\([^)]*\) \? '([a-z_]+)'/g),
      ...found(/name: REFUSALS\.has\([^)]*\) \? '[a-z_]+' : '([a-z_]+)'/g),
      // the second-factor screen's positional helper, `report('funnel', name)`, both ternary arms
      ...found(/report\('(?:funnel|error)', '([a-z_]+)'/g),
      ...found(/report\(\s*'(?:funnel|error)',\s*[^,]*\? '([a-z_]+)'/g),
      ...found(/report\(\s*'(?:funnel|error)',\s*[^,]*\? '[a-z_]+' : '([a-z_]+)'/g),
    ]);
    // the sign-in provider's "none" is a provider name, not a report
    names.delete('none');
    expect(names.size).toBeGreaterThan(20);
    // a row is the name in the first column (Prettier pads the columns)
    const rows = new Set(found2(CATALOGUE, /^\| `([a-z_]+)` +\|/gm));
    for (const name of names) expect(rows.has(name), name).toBe(true);
  });

  test('every catalogue row names a report the source sends', () => {
    for (const name of found2(CATALOGUE, /^\| `([a-z_]+)` +\|/gm)) {
      expect(SOURCE, name).toContain(`'${name}'`);
    }
  });

  test('every action name in the source is a catalogue action', () => {
    const actions = new Set([
      ...found(/reportAs="([a-z_]+)"/g),
      ...found(/reportAs: '([a-z_]+)'/g),
      ...found(/reportAs=\{[A-Za-z]+ \? '([a-z_]+)'/g),
      ...found(/reportAs=\{[A-Za-z]+ \? '[a-z_]+' : '([a-z_]+)'/g),
      // the template-literal actions of the access forms (`${step}_user`, `${decision}_role_change`)
      ...['suspend', 'reinstate', 'close'].map((step) => `${step}_user`),
      ...['approve', 'decline'].map((decision) => `${decision}_role_change`),
    ]);
    // the templates still exist, so the expansions above are the ones the source sends
    expect(SOURCE).toContain('reportAs={`${step}_user`}');
    expect(SOURCE).toContain('reportAs={`${decision}_role_change`}');
    expect(actions.size).toBeGreaterThan(25);
    for (const action of actions) expect(CATALOGUE, action).toContain(`\`${action}\``);
  });
});
