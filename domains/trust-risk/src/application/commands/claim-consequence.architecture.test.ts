import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-009 decision D-11 (requirement: "No suspension or eligibility block follows
 * automatically; the payout hold is Commerce's, from the event"; ADR-0011 S4): the claim modules
 * reach no other Trust & Risk command, consumer or job (no block, override, retention hold, finding
 * or deletion decision can follow from a claim) and no other domain's package (no Commerce, Supply,
 * Fulfillment, Service Execution or Engagement call). The facts of a work order arrive as command
 * input from the route; an incident is read through this domain's own incident repository. The scan
 * reads each claim module's import specifiers, with mutation cases, so a pass is not vacuous; the
 * integration suite proves the same at run time (no row in the other tables, only claim events).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..');

const CLAIM_MODULES = [
  'application/commands/claim-commands.ts',
  'application/commands/claim-events.ts',
  'application/commands/claim-sla-monitor.ts',
  'application/queries/get-claim.ts',
  'application/queries/list-claims.ts',
  'domain/aggregates/claim.ts',
  'domain/aggregates/claim-repository.ts',
  'infrastructure/repositories/claim-repository.ts',
  'policies/claim-outcomes.ts',
];

/** Module specifiers of `import`, `export ... from`, dynamic `import()` and `require()`. */
function specifiersOf(source: string): string[] {
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.push(match[1] ?? '');
  }
  return found;
}

/** A local module whose use would let a claim act on someone, or another domain's package. */
function isConsequence(specifier: string): boolean {
  return (
    specifier.startsWith('@fixora/domain-') ||
    /(^|\/)domains\//.test(specifier) ||
    /(eligibility-block|manual-override|retention-hold|risk-finding|deletion|consumer|effective-date|evaluate-policy|compliance|open-incident)/.test(
      specifier,
    )
  );
}

describe('FIX-RISK-009: no consequence can follow from a claim', () => {
  test('the scanner flags a consequence import in every spelling (it can fail)', () => {
    const injected = [
      "import { createCreateEligibilityBlock } from './create-eligibility-block.js';",
      "import { createPlaceRetentionHold } from './place-retention-hold.js';",
      "import { createCreateManualOverride } from '../commands/create-manual-override.js';",
      "import { y } from './record-risk-finding.js';",
      "import { z } from './credential-expired-consumer.js';",
      "import { c } from '@fixora/domain-commerce/application';",
      "const s = await import('@fixora/domain-marketplace-fulfillment');",
    ];
    for (const line of injected) {
      expect(specifiersOf(line).some(isConsequence), line).toBe(true);
    }
  });

  test.each(CLAIM_MODULES)('%s imports no other command, consumer, job or domain', (path) => {
    const source = readFileSync(join(SRC, path), 'utf8');
    const specifiers = specifiersOf(source);
    expect(specifiers.length, path).toBeGreaterThan(0);
    expect(specifiers.filter(isConsequence), path).toEqual([]);
  });
});
