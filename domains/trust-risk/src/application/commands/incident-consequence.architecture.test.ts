import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-007 decision D-6 (OD-W5-14: "nothing opens one automatically and no consequence,
 * eligibility effect or notification follows"; ADR-0011 S4): the incident modules reach no other
 * Trust & Risk command, consumer or job (no block, override, hold, finding or deletion decision can
 * follow from an incident) and no other domain's package (no Supply, Fulfillment, Service Execution
 * or Engagement call, so no notification). The facts of a work order arrive as command input from
 * the route. The scan reads each incident module's import specifiers, with mutation cases, so a pass
 * is not vacuous; the integration suite proves the same at run time (no row in the other tables, one
 * event type).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..');

const INCIDENT_MODULES = [
  'application/commands/open-incident.ts',
  'application/commands/incident-events.ts',
  'application/queries/get-incident.ts',
  'application/queries/list-incidents.ts',
  'domain/aggregates/incident.ts',
  'domain/aggregates/incident-repository.ts',
  'infrastructure/repositories/incident-repository.ts',
  'policies/incident-reasons.ts',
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

/** A local module whose use would let an incident act on someone, or another domain's package. */
function isConsequence(specifier: string): boolean {
  return (
    specifier.startsWith('@fixora/domain-') ||
    /(^|\/)domains\//.test(specifier) ||
    /(eligibility-block|manual-override|retention-hold|risk-finding|deletion|consumer|effective-date|evaluate-policy|compliance)/.test(
      specifier,
    )
  );
}

describe('FIX-RISK-007: no consequence can follow from an incident', () => {
  test('the scanner flags a consequence import in every spelling (it can fail)', () => {
    const injected = [
      "import { createCreateEligibilityBlock } from './create-eligibility-block.js';",
      "import { createCreateManualOverride } from '../commands/create-manual-override.js';",
      "import { x } from '../../infrastructure/repositories/retention-hold-repository.js';",
      "import { y } from './record-risk-finding.js';",
      "import { z } from './safety-escalated-consumer.js';",
      "import { e } from '@fixora/domain-engagement/application';",
      "const s = await import('@fixora/domain-service-execution');",
    ];
    for (const line of injected) {
      expect(specifiersOf(line).some(isConsequence), line).toBe(true);
    }
  });

  test.each(INCIDENT_MODULES)('%s imports no other command, consumer, job or domain', (path) => {
    const source = readFileSync(join(SRC, path), 'utf8');
    const specifiers = specifiersOf(source);
    expect(specifiers.length, path).toBeGreaterThan(0);
    expect(specifiers.filter(isConsequence), path).toEqual([]);
  });
});
