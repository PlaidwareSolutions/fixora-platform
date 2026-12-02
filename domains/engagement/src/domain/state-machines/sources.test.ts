import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  NOTIFICATION_STATES,
  REFERRAL_STATES,
  REVIEW_STATES,
} from '../value-objects/vocabulary.js';
import { stripComments } from './strip-comments.test-support.js';

/**
 * Source scans that hold the shape of the rules (FIX-ENG-003 plan sections 4 and 6, the FIX-SVC-003
 * pattern; AC-3): a state is never picked outside the tables, a change is minted only by the rules,
 * no SQL but the two save statements writes a state, the rules reach nothing outside the domain,
 * read no provider reference, no clock and no environment, and offer no essential bypass. Lexical
 * scans, not proof: the runtime guard is the minted-change check of the repositories (D-2).
 */
const root = fileURLToPath(new URL('../../', import.meta.url));

function sources(directory: string, withTests = false): string[] {
  return readdirSync(`${root}${directory}`, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .map((e) => `${e.parentPath}/${e.name}`)
    .filter((p) => withTests || !/\.test(-support)?\.ts$/.test(p));
}

const isTestFile = (path: string): boolean => /\.test(-support)?\.ts$/.test(path);
const ruleSources = sources('domain/state-machines');
// every source but this scanner, whose plants hold the patterns it looks for
const allSources = sources('', true).filter((p) => !p.endsWith('/state-machines/sources.test.ts'));
const text = (path: string): string => readFileSync(path, 'utf8');
const code = (path: string): string => stripComments(text(path));

const allStates = [...new Set([...NOTIFICATION_STATES, ...REVIEW_STATES, ...REFERRAL_STATES])];
const literal = new RegExp(
  `\\b(state|to)\\b['"\\]]*\\s*[:=]\\s*['"\`](${allStates.join('|')})['"\`]`,
);
const MINT_IMPORT = /import\s*\{[^}]*\bmintChange\b[^}]*\}\s*from/;
const TEST_MINT_IMPORT = /from\s+'[^']*minted\.test-support\.js'/;
/**
 * Review m5: ANY reference to the minting modules, whatever the syntax (named, namespace, side-effect
 * or dynamic import, re-export, `require`): a quoted module specifier naming the file.
 */
const CHANGES_REFERENCE = /['"`][^'"`\n]*\bchanges(\.js)?['"`]/;
const TEST_MINT_REFERENCE = /['"`][^'"`\n]*\bminted\.test-support(\.js)?['"`]/;
/** The files that may name `changes.js`: the operations that mint, the test helper, the two saves. */
const CHANGES_ALLOWED = [
  '/state-machines/notification-operations.ts',
  // FIX-HO-014 Part 4: submitReview mints its change since the founder named the form
  '/state-machines/review-operations.ts',
  // FIX-ENG-008: the two referral operations mint their changes
  '/state-machines/referral-operations.ts',
  '/state-machines/minted.test-support.ts',
  '/repositories/notification-repository.ts',
  '/repositories/review-repository.ts',
  '/repositories/referral-repository.ts',
];
/** The repositories may take only the check from it, never the minting function. */
const REPOSITORY_CHANGES_IMPORT =
  /^import \{ isMintedChange \} from '\.\.\/\.\.\/domain\/state-machines\/changes\.js';$/m;
const STATE_WRITE_SQL = /\bSET\b[\s\S]{0,200}?\bstate\s*=\s*\$/;
const ENVIRONMENT_WORDS = /\bprocess\b|\bglobalThis\b|\bglobal\b|\beval\b|new Function/;

describe('AC-3: the rules are the only code that picks a state or mints a change', () => {
  test('no production source outside the state machines writes a state literal (the repositories included)', () => {
    const outside = sources('').filter((p) => !p.includes('/state-machines/'));
    expect(outside.length).toBeGreaterThan(10);
    for (const path of outside) expect(code(path), path).not.toMatch(literal);
  });

  test('inside the state machines only the tables name a target state', () => {
    expect(ruleSources.length).toBeGreaterThanOrEqual(6);
    for (const path of ruleSources) {
      if (path.endsWith('/transitions.ts')) continue;
      expect(code(path), path).not.toMatch(literal);
    }
  });

  test('only the operation modules import mintChange; only tests import the test minting helper', () => {
    const minting = allSources.filter((p) => MINT_IMPORT.test(text(p)));
    for (const path of minting) {
      expect(
        path.endsWith('-operations.ts') || path.endsWith('/minted.test-support.ts'),
        path,
      ).toBe(true);
    }
    // FIX-HO-014 Part 4: + review-operations.ts; FIX-ENG-008: + referral-operations.ts
    expect(minting.filter((p) => p.endsWith('-operations.ts'))).toHaveLength(3);
    for (const path of allSources.filter((p) => TEST_MINT_IMPORT.test(text(p)))) {
      expect(isTestFile(path), path).toBe(true);
    }
  });

  test('any reference to changes.js, in any syntax, is in an allowed file; the repositories take only isMintedChange (review m5)', () => {
    const referencing = allSources.filter((p) => CHANGES_REFERENCE.test(code(p)));
    for (const path of referencing) {
      expect(
        CHANGES_ALLOWED.some((allowed) => path.endsWith(allowed)),
        path,
      ).toBe(true);
    }
    expect(referencing).toHaveLength(CHANGES_ALLOWED.length);
    for (const path of referencing.filter((p) => p.includes('/repositories/'))) {
      expect(text(path), path).toMatch(REPOSITORY_CHANGES_IMPORT);
      expect(code(path).match(/['"`][^'"`\n]*\bchanges(\.js)?['"`]/g), path).toHaveLength(1);
      expect(code(path), path).not.toMatch(/\bmintChange\b/);
    }
  });

  test('any reference to minted.test-support, in any syntax, is in a test file (review m5)', () => {
    const referencing = allSources.filter((p) => TEST_MINT_REFERENCE.test(code(p)));
    expect(referencing.length).toBeGreaterThan(0);
    for (const path of referencing) expect(isTestFile(path), path).toBe(true);
  });

  test('the three saves check the minted change; no other SQL writes a state column', () => {
    for (const name of [
      'notification-repository.ts',
      'review-repository.ts',
      'referral-repository.ts',
    ]) {
      const source = code(`${root}infrastructure/repositories/${name}`);
      expect(source, name).toMatch(/assertThat\(\s*isMintedChange\(change\)/);
      expect(source.match(new RegExp(STATE_WRITE_SQL, 'g')) ?? [], name).toHaveLength(1);
    }
    for (const path of sources('')) {
      if (/\/(notification|review|referral)-repository\.ts$/.test(path)) continue;
      expect(code(path), path).not.toMatch(STATE_WRITE_SQL);
    }
  });
});

describe('the rules stay inside the domain and read what the plan says (D-1, D-8, D-15, D-16)', () => {
  test('they import only own modules and @fixora/platform-errors', () => {
    for (const path of ruleSources) {
      for (const match of text(path).matchAll(/from\s+'([^']+)'/g)) {
        const specifier = match[1] ?? '';
        expect(
          specifier.startsWith('.') || specifier === '@fixora/platform-errors',
          `${path}: ${specifier}`,
        ).toBe(true);
      }
    }
  });

  test('no rule reads a provider reference (invariant 5)', () => {
    for (const path of ruleSources) expect(code(path), path).not.toMatch(/providerReference/);
  });

  test('no rule offers an essential bypass (OD-W7-12, OD-W7-18) or a time-based input (OD-W7-10)', () => {
    for (const path of ruleSources) {
      expect(code(path), path).not.toMatch(/essential|critical|scheduled?At|sendAt/i);
    }
  });

  test('FIX-ENG-002 D-8: the quiet-hours input exists in the recheck alone, and admits only null', () => {
    for (const path of ruleSources) {
      if (path.endsWith('/delivery-rules.ts')) continue;
      expect(code(path), path).not.toMatch(/quietHours/i);
    }
    const rules = code(ruleSources.find((p) => p.endsWith('/delivery-rules.ts')) ?? '');
    expect(rules).toMatch(/f\.quietHours === null/);
    expect(rules).toMatch(/readonly undecided: never;/);
  });

  test('no rule reaches the environment, a global or a clock', () => {
    for (const path of ruleSources) {
      expect(code(path), path).not.toMatch(ENVIRONMENT_WORDS);
      expect(code(path), path).not.toMatch(/Date\.now|new Date\(/);
    }
  });
});

describe('the scanners themselves (plants a scan must catch)', () => {
  test('state, minting, SQL and environment plants', () => {
    for (const plant of [
      "x.state = 'DELIVERED'",
      "{ state: 'SENT' }",
      "{ to : 'FAILED_FINAL' }",
      "{ state: 'SUBMITTED' }",
    ]) {
      expect(plant).toMatch(literal);
    }
    expect("import { isMintedChange, mintChange } from './changes.js';").toMatch(MINT_IMPORT);
    expect("import { isMintedChange } from './changes.js';").not.toMatch(MINT_IMPORT);
    expect("import { testChange } from '../minted.test-support.js';").toMatch(TEST_MINT_IMPORT);
    // review m5: every syntax that can reach a module
    for (const plant of [
      "import * as c from './changes.js';",
      "import './changes.js';",
      "const c = await import('./changes.js');",
      "export { mintChange } from './changes.js';",
      "export * from '../state-machines/changes.js';",
      'const c = require("./changes");',
      'const c = await import(`./changes.js`);',
    ]) {
      expect(plant).toMatch(CHANGES_REFERENCE);
      expect(plant.replace('changes', 'minted.test-support')).toMatch(TEST_MINT_REFERENCE);
    }
    expect("import { x } from './exchanges.js';").not.toMatch(CHANGES_REFERENCE);
    expect('UPDATE engagement.notifications SET state = $2 WHERE id = $1').toMatch(STATE_WRITE_SQL);
    expect('UPDATE engagement.reviews SET updated_at = now(), state = $2').toMatch(STATE_WRITE_SQL);
    for (const plant of ['process.env.X', 'globalThis.x']) expect(plant).toMatch(ENVIRONMENT_WORDS);
    expect(stripComments("/* note */ const x = { state: 'SENT' };")).toMatch(literal);
  });
});
