import { readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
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

/**
 * Review MINOR-3: an allow-list, not a block-list, so a barrel (`contracts/application`, an
 * `index`) or a module added later cannot slip through. A package must be one of `PACKAGES`; a
 * relative import, resolved against the importing module, must be one of `LOCAL` (paths under
 * `src`). Everything else is a possible consequence or another domain.
 */
const PACKAGES = new Set([
  '@fixora/platform-auth',
  // founder round 25: the AppEnvironment type of DecideClaim's input (a type, no behaviour)
  '@fixora/platform-config',
  '@fixora/platform-database',
  '@fixora/platform-errors',
  '@fixora/platform-observability',
  '@fixora/platform-outbox',
  '@fixora/platform-policy',
  '@fixora/platform-scheduler',
  '@fixora/shared-types',
]);
const LOCAL = new Set([
  'contracts/events.js',
  'domain/aggregates/claim.js',
  'domain/aggregates/claim-repository.js',
  'domain/aggregates/incident-repository.js',
  'domain/errors/risk-errors.js',
  // founder round 25 (OD-RISK-009-03): a pure function of the configured environment
  'domain/value-objects/deployment-environment.js',
  'domain/value-objects/identifiers.js',
  'infrastructure/repositories/claim-repository.js',
  'infrastructure/repositories/incident-repository.js',
  'infrastructure/repositories/policy-version-read-repository.js',
  'infrastructure/repositories/sql.js',
  'policies/claim-outcomes.js',
  'application/commands/claim-commands.js',
  'application/commands/claim-events.js',
  'application/commands/command-support.js',
  'application/commands/permissions.js',
  'application/queries/policy-source.js',
]);

/** The imports of `modulePath` (under `src`) outside the allow-list. */
function disallowed(modulePath: string, specifiers: readonly string[]): string[] {
  return specifiers.filter((specifier) => {
    if (!specifier.startsWith('.')) return !PACKAGES.has(specifier);
    const resolved = posix.normalize(posix.join(posix.dirname(modulePath), specifier));
    return !LOCAL.has(resolved);
  });
}

describe('FIX-RISK-009: no consequence can follow from a claim', () => {
  test('the scanner refuses a consequence import in every spelling, barrels included (it can fail)', () => {
    const injected = [
      "import { createCreateEligibilityBlock } from './create-eligibility-block.js';",
      "import { createPlaceRetentionHold } from './place-retention-hold.js';",
      "import { createCreateManualOverride } from '../commands/create-manual-override.js';",
      "import { y } from './record-risk-finding.js';",
      "import { z } from './credential-expired-consumer.js';",
      "import { c } from '@fixora/domain-commerce/application';",
      "const s = await import('@fixora/domain-marketplace-fulfillment');",
      // review MINOR-3: the barrels that re-export every command
      "import * as everything from '../../contracts/application.js';",
      "import { createTrustRiskFacade } from '../../contracts/public.js';",
      "import * as all from '../../index.js';",
      "export * from './open-incident.js';",
    ];
    for (const line of injected) {
      expect(
        disallowed('application/commands/claim-commands.ts', specifiersOf(line)),
        line,
      ).not.toEqual([]);
    }
  });

  test.each(CLAIM_MODULES)('%s imports only the allow-listed modules', (path) => {
    const source = readFileSync(join(SRC, path), 'utf8');
    const specifiers = specifiersOf(source);
    expect(specifiers.length, path).toBeGreaterThan(0);
    expect(disallowed(path, specifiers), path).toEqual([]);
  });
});
