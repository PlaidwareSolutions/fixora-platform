import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { EXPERIMENT_STATES, PROJECTION_STATES } from '../value-objects/vocabulary.js';
import { stripComments } from './strip-comments.test-support.js';

/**
 * Source scans that hold the shape of the rules (FIX-INT-003 decisions D-1, D-2, D-12;
 * specification section 5: "Controllers MUST NOT set status fields directly"; no threshold, target
 * or band): a state is never picked outside the tables, a change is minted only by the operations,
 * no SQL but the two save statements writes a state, the rules reach nothing outside the domain, no
 * clock and no environment, and hold no number but 0 and 1. Lexical scans, not proof: the runtime
 * guard is the minted-change check of the repositories.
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
const allSources = sources('', true).filter((p) => !p.endsWith('/state-machines/sources.test.ts'));
const text = (path: string): string => readFileSync(path, 'utf8');
const code = (path: string): string => stripComments(text(path));

const allStates = [...new Set([...PROJECTION_STATES, ...EXPERIMENT_STATES])];
const literal = new RegExp(
  `\\b(state|to)\\b['"\\]]*\\s*[:=]\\s*['"\`](${allStates.join('|')})['"\`]`,
);
const MINT_IMPORT = /import\s*\{[^}]*\bmintChange\b[^}]*\}\s*from/;
/** A relative module specifier naming the file, in any syntax (import, re-export, require). */
const CHANGES_REFERENCE = /['"`]\.{1,2}\/[^'"`\n]*\bchanges(\.js)?['"`]/;
const TEST_MINT_REFERENCE = /['"`]\.{1,2}\/[^'"`\n]*\bminted\.test-support(\.js)?['"`]/;
const OPERATION_MODULES = ['/projection-operations.ts', '/experiment-operations.ts'];
const REPOSITORIES = ['projection-repository.ts', 'experiment-repository.ts'];
const CHANGES_ALLOWED = [
  ...OPERATION_MODULES.map((m) => `/state-machines${m}`),
  '/state-machines/minted.test-support.ts',
  '/state-machines/projection-operations.test.ts',
  '/state-machines/experiment-operations.test.ts',
  ...REPOSITORIES.map((r) => `/repositories/${r}`),
];
const REPOSITORY_CHANGES_IMPORT =
  /^import \{ isMintedChange \} from '\.\.\/\.\.\/domain\/state-machines\/changes\.js';$/m;
const STATE_WRITE_SQL = /\bSET\b[\s\S]{0,200}?\bstate\s*=\s*\$/;
const ENVIRONMENT_WORDS = /\bprocess\b|\bglobalThis\b|\bglobal\b|\beval\b|new Function/;
/** A numeric literal other than 0 and 1 (a threshold, a target or a band would be one). */
const NUMBER = /(?<![\w.$])(?:\d*\.\d+|[2-9]\d*|1\d+|0[xXbBoO][\da-fA-F]+|\d+e\d+)(?![\w$])/;
/** An anchored regular expression literal (`/^...$/`): its quantifiers are not values. */
const ANCHORED_PATTERN = /\/\^[^\n]*\$\//g;

describe('D-2: the rules are the only code that picks a state or mints a change', () => {
  test('no production source outside the state machines writes a state literal', () => {
    const outside = sources('').filter((p) => !p.includes('/state-machines/'));
    expect(outside.length).toBeGreaterThan(10);
    for (const path of outside) expect(code(path), path).not.toMatch(literal);
  });

  test('inside the state machines only the tables name a target state', () => {
    expect(ruleSources.length).toBeGreaterThanOrEqual(7);
    for (const path of ruleSources) {
      if (path.endsWith('/transitions.ts')) continue;
      expect(code(path), path).not.toMatch(literal);
    }
  });

  test('only the two operation modules import mintChange', () => {
    const minting = allSources.filter((p) => MINT_IMPORT.test(text(p)));
    for (const path of minting) {
      expect(
        [...OPERATION_MODULES, '/minted.test-support.ts'].some((m) => path.endsWith(m)),
        path,
      ).toBe(true);
    }
    expect(minting.filter((p) => p.endsWith('-operations.ts'))).toHaveLength(2);
  });

  test('any reference to changes.js, in any syntax, is in an allowed file; the repositories take only isMintedChange', () => {
    const referencing = allSources.filter((p) => CHANGES_REFERENCE.test(code(p)));
    for (const path of referencing) {
      expect(
        CHANGES_ALLOWED.some((allowed) => path.endsWith(allowed)),
        path,
      ).toBe(true);
    }
    for (const name of REPOSITORIES) {
      const source = text(`${root}infrastructure/repositories/${name}`);
      expect(source, name).toMatch(REPOSITORY_CHANGES_IMPORT);
      expect(stripComments(source), name).not.toMatch(/\bmintChange\b/);
    }
  });

  test('any reference to minted.test-support is in a test file', () => {
    const referencing = allSources.filter((p) => TEST_MINT_REFERENCE.test(code(p)));
    expect(referencing.length).toBeGreaterThan(0);
    for (const path of referencing) expect(isTestFile(path), path).toBe(true);
  });

  test('the two state saves check the minted change; no other SQL writes a state column', () => {
    for (const name of REPOSITORIES) {
      const source = code(`${root}infrastructure/repositories/${name}`);
      expect(source, name).toMatch(/assertThat\(\s*isMintedChange\(change\)/);
      expect(source.match(new RegExp(STATE_WRITE_SQL, 'g')) ?? [], name).toHaveLength(1);
    }
    for (const path of sources('')) {
      if (/\/(projection|experiment)-repository\.ts$/.test(path)) continue;
      expect(code(path), path).not.toMatch(STATE_WRITE_SQL);
    }
  });
});

describe('D-1: the rules stay inside the domain', () => {
  test('they import only own modules and @fixora/platform-errors; the assignment rule node:crypto only', () => {
    for (const path of ruleSources) {
      for (const match of text(path).matchAll(/from\s+'([^']+)'/g)) {
        const specifier = match[1] ?? '';
        const allowed =
          specifier.startsWith('.') ||
          specifier === '@fixora/platform-errors' ||
          (path.endsWith('/assignment.ts') && specifier === 'node:crypto');
        expect(allowed, `${path}: ${specifier}`).toBe(true);
      }
    }
  });

  test('no rule reaches the environment, a global, a clock or randomness', () => {
    for (const path of ruleSources) {
      expect(code(path), path).not.toMatch(ENVIRONMENT_WORDS);
      expect(code(path), path).not.toMatch(/Date\.now|new Date\(|Math\.random|random(UUID|Bytes)/);
    }
  });

  test('D-12: no rule holds a number but 0 and 1 (no threshold, target or band)', () => {
    for (const path of ruleSources) {
      const withoutStrings = code(path)
        .replace(ANCHORED_PATTERN, '//')
        .replace(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g, "''");
      expect(withoutStrings, path).not.toMatch(NUMBER);
    }
  });
});

describe('the scanners themselves (plants a scan must catch)', () => {
  test('state, minting, SQL, environment and number plants', () => {
    for (const plant of [
      "x.state = 'CURRENT'",
      "{ state: 'REBUILDING' }",
      "{ to : 'COMPLETED' }",
      "{ state: 'RUNNING' }",
    ]) {
      expect(plant).toMatch(literal);
    }
    expect("import { isMintedChange, mintChange } from './changes.js';").toMatch(MINT_IMPORT);
    expect("import { isMintedChange } from './changes.js';").not.toMatch(MINT_IMPORT);
    for (const plant of [
      "import * as c from './changes.js';",
      "import './changes.js';",
      "const c = await import('./changes.js');",
      'const c = require("./changes");',
    ]) {
      expect(plant).toMatch(CHANGES_REFERENCE);
      expect(plant.replace('changes', 'minted.test-support')).toMatch(TEST_MINT_REFERENCE);
    }
    expect("import { x } from './exchanges.js';").not.toMatch(CHANGES_REFERENCE);
    expect('UPDATE intelligence.experiments SET state = $2 WHERE id = $1').toMatch(STATE_WRITE_SQL);
    for (const plant of ['process.env.X', 'globalThis.x']) expect(plant).toMatch(ENVIRONMENT_WORDS);
    for (const plant of ['minWeight = 50', 'x > 2', 'w = 0.5', 'n >= 10', 'h = 0x1f', 'd = 1e3']) {
      expect(plant).toMatch(NUMBER);
    }
    for (const plant of ['x >= 0', 'x >= 1', 'a[1]', 'v2', 'sha256', 'x.y1']) {
      expect(plant).not.toMatch(NUMBER);
    }
    // an anchored pattern is removed; a number outside it still counts
    expect('const C = /^[A-Z]{0,63}$/; const t = 50;'.replace(ANCHORED_PATTERN, '//')).toMatch(
      NUMBER,
    );
    expect('const C = /^[A-Z]{0,63}$/;'.replace(ANCHORED_PATTERN, '//')).not.toMatch(NUMBER);
  });
});
