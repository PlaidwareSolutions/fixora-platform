import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-008 decision D-9 (OD-W6-15 placeholder: "no consequence, eligibility effect or
 * notification"; FD-09; requirement acceptance "No consequence is applied to a technician,
 * contractor or payout"; ADR-0011 S4): the complaint modules reach no other Trust & Risk command,
 * consumer or job (no block, override, hold, finding or deletion decision can follow from a
 * complaint) and no other domain's package (no Supply, Fulfillment, Commerce, Service Execution or
 * Engagement call, so no payout effect and no notification). The facts of a work order arrive as
 * command input from the route. The scan reads each complaint module's import specifiers, with
 * mutation cases, so a pass is not vacuous; the integration suite proves the same at run time (no row
 * in the other tables, only the two complaint event types).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..');

const COMPLAINT_MODULES = [
  'application/commands/open-complaint.ts',
  'application/commands/advance-complaint.ts',
  'application/commands/complaint-events.ts',
  'application/queries/get-complaint.ts',
  'application/queries/list-complaints.ts',
  'domain/aggregates/complaint.ts',
  'domain/aggregates/complaint-repository.ts',
  'domain/state-machines/complaint-state-machine.ts',
  'infrastructure/repositories/complaint-repository.ts',
  'policies/complaint-categories.ts',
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

/** A local module whose use would let a complaint act on someone, or another domain's package. */
function isConsequence(specifier: string): boolean {
  return (
    specifier.startsWith('@fixora/domain-') ||
    /(^|\/)domains\//.test(specifier) ||
    /(eligibility-block|manual-override|retention-hold|risk-finding|deletion|consumer|effective-date|evaluate-policy|compliance|incident|claim|payout|notification)/.test(
      specifier,
    )
  );
}

describe('FIX-RISK-008: no consequence can follow from a complaint', () => {
  test('the scanner flags a consequence import in every spelling (it can fail)', () => {
    const injected = [
      "import { createCreateEligibilityBlock } from './create-eligibility-block.js';",
      "import { createCreateManualOverride } from '../commands/create-manual-override.js';",
      "import { x } from '../../infrastructure/repositories/retention-hold-repository.js';",
      "import { y } from './record-risk-finding.js';",
      "import { z } from './safety-escalated-consumer.js';",
      "import { e } from '@fixora/domain-engagement/application';",
      "const s = await import('@fixora/domain-service-execution');",
      "import { c } from '@fixora/domain-commerce';",
      "import { o } from './open-incident.js';",
    ];
    for (const line of injected) {
      expect(specifiersOf(line).some(isConsequence), line).toBe(true);
    }
  });

  test.each(COMPLAINT_MODULES)('%s imports no other command, consumer, job or domain', (path) => {
    const source = readFileSync(join(SRC, path), 'utf8');
    const specifiers = specifiersOf(source);
    // the pure state machine imports nothing at all; every other module imports something
    if (!path.endsWith('complaint-state-machine.ts')) {
      expect(specifiers.length, path).toBeGreaterThan(0);
    }
    expect(specifiers.filter(isConsequence), path).toEqual([]);
  });
});
