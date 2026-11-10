import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY` (FIX-FUL-002 fix round F8; lead ruling 2026-11-10 on
 * assumption 1): cross-domain eligibility for Fulfillment is assembled in ONE place,
 * `apps/api/src/composition/fulfillment.ts`. Supply's pure check (`evaluateEligibility`) and its two
 * fact readers (`technicianEligibilityFacts`, `techniciansForTrade`) are named by no other
 * non-test source in the repository outside Supply itself, so a later composition (a FUL-004 worker,
 * a second route module, another facade) cannot assemble eligibility a second way.
 */
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const SINGLE = 'apps/api/src/composition/fulfillment.ts';
const NAMES = /\b(evaluateEligibility|technicianEligibilityFacts|techniciansForTrade)\b/;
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
  test('the scan covers the workspace and the assembly module really uses the names', () => {
    expect(sources.length).toBeGreaterThan(200);
    expect(sources).toContain(SINGLE);
    expect(stripped(join(root, SINGLE))).toMatch(NAMES);
  });

  test('no other non-test source outside Supply names them', () => {
    const offenders = sources
      .filter((path) => path !== SINGLE)
      .filter((path) => NAMES.test(stripped(join(root, path))));
    expect(offenders).toEqual([]);
  });
});
