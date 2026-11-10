import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY` (FIX-FUL-002; lead ruling 2026-11-10 on assumption 1): the
 * cross-domain eligibility for Fulfillment is assembled in ONE place, the `apps/api` composition-root
 * adapter, which calls Supply, Trust & Risk and Home Intelligence each at depth 1 (ADR-0011 P2). A
 * Supply facade must therefore never reach another domain on a caller's behalf: it may not use
 * Supply's outside-input ports (requirements, blocks, service area) nor import them, because a
 * facade that did would make Fulfillment's call depth 2.
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('the Supply facade makes no cross-domain call of its own', () => {
  test.each(['../application/queries/facade.ts', './public.ts'])('%s', (file) => {
    const text = read(file);
    expect(text).not.toMatch(/ports\/eligibility/);
    expect(text).not.toMatch(/\b(requirementsFor|blockStateOf|coverageOf)\b/);
    expect(text).not.toMatch(/@fixora\/domain-(?!marketplace-supply)/);
  });
});
