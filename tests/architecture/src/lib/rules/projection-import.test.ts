import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  domainPackageJson,
  LIBRARY_PRESET,
  makeFixture,
  removeFixture,
  tsconfigJson,
} from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { projectionImportRule } from './projection-import.js';

/** ARCH_PROJECTION_IMPORT (ADR-0011 R2 and Verification; FIX-HOME-008 plan D-17). */
const SRC = 'domains/home-intelligence/src';
const PROJECTION = `${SRC}/infrastructure/projections/history.ts`;

const HOME = {
  'domains/home-intelligence/package.json': domainPackageJson('home-intelligence'),
  'domains/home-intelligence/tsconfig.json': tsconfigJson(LIBRARY_PRESET),
  [`${SRC}/contracts/public.ts`]: 'export const home = 1;\n',
  [`${SRC}/contracts/events.ts`]: "export const homeEvent = 'X';\n",
  [PROJECTION]: 'export const history = 1;\n',
};

const roots: string[] = [];
const run = (files: Record<string, string>): string[] => {
  const root = makeFixture({ ...HOME, ...files });
  roots.push(root);
  return projectionImportRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const IMPORT = (from: string): string =>
  `import { history } from '${from}';\nexport const used = history;\n`;
const FROM_LAYER = '../../infrastructure/projections/history.js';

const FOUND = (path: string, line: number, specifier: string): string =>
  `ARCH_PROJECTION_IMPORT [${path}:${String(line)}] ${JSON.stringify(specifier)}: imports a read-model projection (src/infrastructure/projections/) from a command or domain module; a projection serves display, never a command invariant (ADR-0011 R2)`;

describe('ARCH_PROJECTION_IMPORT', () => {
  test('queries, the projections directory, the application entry and repositories may import a projection', () => {
    expect(
      run({
        [`${SRC}/application/queries/history-queries.ts`]: IMPORT(FROM_LAYER),
        [`${SRC}/infrastructure/projections/history-consumers.ts`]: IMPORT('./history.js'),
        [`${SRC}/contracts/application.ts`]:
          "export { history } from '../infrastructure/projections/history.js';\n",
        [`${SRC}/infrastructure/repositories/home.test-support.ts`]: IMPORT(
          '../projections/history.js',
        ),
      }),
    ).toEqual([]);
  });

  test('a command, a command test and a domain module are each reported, type-only re-exports included', () => {
    const command = `${SRC}/application/commands/history-commands.ts`;
    const commandTest = `${SRC}/application/commands/history.integration.test.ts`;
    const domain = `${SRC}/domain/state-machines/history.ts`;
    expect(
      run({
        [command]: IMPORT(FROM_LAYER),
        [commandTest]: IMPORT(FROM_LAYER),
        [domain]: `export type { history } from '${FROM_LAYER}';\n`,
      }).sort(),
    ).toEqual(
      [
        FOUND(command, 1, FROM_LAYER),
        FOUND(commandTest, 1, FROM_LAYER),
        FOUND(domain, 1, FROM_LAYER),
      ].sort(),
    );
  });
});
