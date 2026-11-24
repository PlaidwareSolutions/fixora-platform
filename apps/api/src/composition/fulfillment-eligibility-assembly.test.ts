import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY` (FIX-FUL-002 fix round F8; lead ruling 2026-11-10 on
 * assumption 1; widened by FIX-FUL-009 decision D-1): cross-domain eligibility for Fulfillment is
 * assembled ONCE, in Marketplace Fulfillment's `createCandidatePool`
 * (`domains/marketplace-fulfillment/src/application/commands/candidate-assembly.ts`), and both
 * deployables compose it through ONE composition module that exists as two byte-identical files
 * (`apps/api/src/composition/fulfillment.ts` and `apps/worker/src/fulfillment-composition.ts`; one
 * deployable may not import another's source). Supply's pure check (`evaluateEligibility`) and its two
 * fact readers (`technicianEligibilityFacts`, `techniciansForTrade`) are named by no other non-test
 * source outside Supply itself, and no other non-test source calls `createCandidatePool`, so a later
 * composition (a second route module, another facade, a third deployable) cannot assemble
 * eligibility a second way, and the two deployables cannot drift apart.
 */
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const SINGLE = 'apps/api/src/composition/fulfillment.ts';
const TWIN = 'apps/worker/src/fulfillment-composition.ts';
const ASSEMBLY = 'domains/marketplace-fulfillment/src/application/commands/candidate-assembly.ts';
const NAMES = /\b(evaluateEligibility|technicianEligibilityFacts|techniciansForTrade)\b/;
const ASSEMBLES = /\bcreateCandidatePool\s*\(/;
const SKIP = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', 'generated']);

function walk(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, found);
    else if (/\.(ts|tsx|mjs|js)$/.test(entry)) found.push(path);
  }
  return found;
}

const stripped = (path: string): string =>
  readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const sources = ['apps', 'domains', 'platform', 'packages']
  .flatMap((top) => walk(join(root, top)))
  .map((path) => relative(root, path))
  .filter(
    (path) =>
      !/\.(test|test-support|integration\.test)\.[a-z]+$/.test(path) &&
      !path.startsWith('domains/marketplace-supply/'),
  );

describe('the single assembly point of cross-domain eligibility for Fulfillment', () => {
  test('the scan covers the workspace and the composition module really uses the names', () => {
    expect(sources.length).toBeGreaterThan(200);
    expect(sources).toContain(SINGLE);
    expect(sources).toContain(TWIN);
    expect(sources).toContain(ASSEMBLY);
    expect(stripped(join(root, SINGLE))).toMatch(NAMES);
    expect(stripped(join(root, SINGLE))).toMatch(ASSEMBLES);
  });

  test('no other non-test source outside Supply names them', () => {
    const offenders = sources
      .filter((path) => path !== SINGLE && path !== TWIN)
      .filter((path) => NAMES.test(stripped(join(root, path))));
    expect(offenders).toEqual([]);
  });

  test('FIX-FUL-009: the worker composes the same module, byte for byte', () => {
    expect(readFileSync(join(root, TWIN), 'utf8')).toBe(readFileSync(join(root, SINGLE), 'utf8'));
  });

  test('FIX-FUL-009: eligibility is assembled in one module, and only the composition module composes it', () => {
    const assembling = sources
      .filter((path) => path !== ASSEMBLY)
      .filter((path) => ASSEMBLES.test(stripped(join(root, path))));
    expect(assembling.sort()).toEqual([SINGLE, TWIN].sort());
    expect(stripped(join(root, ASSEMBLY))).toMatch(/export function createCandidatePool\(/);
  });
});
