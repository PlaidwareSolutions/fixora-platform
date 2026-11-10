import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  APPOINTMENT_STATES,
  JOB_OFFER_STATES,
  SERVICE_REQUEST_STATES,
} from '../value-objects/vocabulary.js';
import { stripComments } from './strip-comments.test-support.js';

/**
 * Source scans that hold the shape of the rules (FIX-FUL-003 plan section 6): a status is never set
 * outside an operation, the rules reach nothing outside the domain and name no position, and the one
 * helper that moves a request without checking its dependencies is used only by the operations that
 * check them.
 */
const root = fileURLToPath(new URL('../../', import.meta.url));

/** Position and address words (invariant 5, OD-W4-05, OD-W4-09): none may appear in a rule's code or strings. */
const POSITION_WORDS =
  /latitude|longitude|operational_?location|postal_?code|\bzip\b|\blat\b|\blng\b|\blon\b|\bgeo|location|address/i;
/** Every way the rules could reach the environment or a global. */
const ENVIRONMENT_WORDS = /\bprocess\b|\bglobalThis\b|\bglobal\b|\beval\b|new Function/;

function sources(directory: string): string[] {
  return readdirSync(`${root}${directory}`, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts'))
    .map((e) => `${e.parentPath}/${e.name}`)
    .filter((p) => !/\.test(-support)?\.ts$/.test(p));
}

const machineSources = sources('domain/state-machines');
const text = (path: string): string => readFileSync(path, 'utf8');
const code = (path: string): string => stripComments(text(path));

describe('the rules are the only code that picks a state', () => {
  const allStates = [
    ...new Set([...SERVICE_REQUEST_STATES, ...JOB_OFFER_STATES, ...APPOINTMENT_STATES]),
  ];
  const literal = new RegExp(`\\bstate\\b['"\\]]*\\s*[:=]\\s*['"\`](${allStates.join('|')})['"\`]`);

  test('no source outside the state machines writes a state literal (the repositories included)', () => {
    const outside = [
      ...sources('domain'),
      ...sources('application'),
      ...sources('contracts'),
      ...sources('infrastructure'),
    ].filter((p) => !p.includes('/state-machines/'));
    expect(outside.length).toBeGreaterThan(0);
    for (const path of outside) expect(code(path), path).not.toMatch(literal);
  });

  test('inside the state machines only the tables and the vocabularies name a target state', () => {
    for (const path of machineSources) {
      if (path.endsWith('/transitions.ts')) continue;
      expect(code(path), path).not.toMatch(literal);
    }
  });
});

describe('the rules stay inside the domain', () => {
  test('they import only own modules and the shared packages the domain already uses', () => {
    for (const path of machineSources) {
      for (const match of text(path).matchAll(/from\s+'([^']+)'/g)) {
        const specifier = match[1] ?? '';
        expect(
          specifier.startsWith('.') || ['@fixora/platform-errors'].includes(specifier),
          `${path}: ${specifier}`,
        ).toBe(true);
      }
    }
  });

  test('no rule names a position or an address (invariant 5, OD-W4-05, OD-W4-09)', () => {
    for (const path of machineSources) expect(code(path), path).not.toMatch(POSITION_WORDS);
  });

  test('no rule reaches the environment or a global', () => {
    for (const path of machineSources) expect(code(path), path).not.toMatch(ENVIRONMENT_WORDS);
  });

  test('the request moves that need their dependencies are called only by the operations that check them', () => {
    const callers = machineSources.filter((p) => code(p).includes('requestMove('));
    expect(callers.map((p) => p.split('/').pop()).sort()).toEqual([
      'appointment-operations.ts',
      'assignment-operations.ts',
      'service-request-operations.ts',
    ]);
    for (const path of callers) {
      const body = code(path);
      if (path.endsWith('service-request-operations.ts')) continue;
      for (const match of body.matchAll(/requestMove\([^,]+,\s*'([A-Za-z]+)'/g)) {
        expect(['assignRequest', 'scheduleRequest']).toContain(match[1]);
      }
    }
    for (const operation of ['assignRequest', 'scheduleRequest']) {
      const exported = machineSources.filter((p) =>
        new RegExp(`export const ${operation}\\b|export function ${operation}\\b`).test(code(p)),
      );
      expect(exported, operation).toEqual([]);
    }
  });
});

describe('the scanners themselves (plants a scan must catch)', () => {
  const allStates = ['ASSIGNED'];
  const literal = new RegExp(`\\bstate\\b['"\\]]*\\s*[:=]\\s*['"\`](${allStates.join('|')})['"\`]`);

  test('a comment cannot hide code: text after a block comment on the same line is scanned', () => {
    expect(stripComments("/* note */ const x = { state: 'ASSIGNED' };")).toMatch(literal);
    expect(stripComments('/*\n * note\n */ const lat = 1;')).toMatch(/\blat\b/);
    expect(stripComments("const y = 1; // state: 'ASSIGNED'")).not.toMatch(literal);
  });

  test('a comment marker inside a string hides nothing and reveals nothing', () => {
    expect(stripComments("const u = 'http://x'; const lat = 1;")).toMatch(/\blat\b/);
    expect(stripComments('const t = `/* ${1} */`; state = "ASSIGNED";')).toMatch(literal);
  });

  test('the state, position and environment scans catch their plants', () => {
    for (const plant of [
      "x.state = 'ASSIGNED'",
      "{ ['state']: 'ASSIGNED' }",
      "{ state : 'ASSIGNED' }",
    ]) {
      expect(plant).toMatch(literal);
    }
    for (const plant of [
      'postal_code',
      'postalCode',
      'zip',
      'lat',
      'lng',
      'geohash',
      'location',
      'address',
    ]) {
      expect(plant).toMatch(POSITION_WORDS);
    }
    for (const plant of ['process.env.X', "process['env']", 'globalThis.x', 'global.x']) {
      expect(plant).toMatch(ENVIRONMENT_WORDS);
    }
  });
});
