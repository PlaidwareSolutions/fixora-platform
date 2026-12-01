import { readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-011 (Trust & Risk invariant 6: fraud signals do not automatically become adverse action
 * unless governed policy allows it; OD-W6-22 option A: record only, no consequence). The fraud signal
 * modules reach no other Trust & Risk command, consumer or job (no eligibility block, claim, override,
 * retention hold, finding, incident, complaint or deletion decision can follow from a signal), no
 * other domain's package (no Commerce, Supply, Fulfillment or Service Execution call) and no outbox
 * (no event is published). The scan reads each module's import specifiers against an allow-list, and
 * its source for any outbox or publishing call, with mutation cases, so a pass is not vacuous; the
 * integration suite proves the same at run time (no outbox row and no row in another risk table).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', '..');

const FRAUD_SIGNAL_MODULES = [
  'application/commands/fraud-signal-consumers.ts',
  'application/commands/risk-signal-evaluation.ts',
  'application/queries/get-fraud-signals.ts',
  'domain/aggregates/fraud-signal.ts',
  'domain/aggregates/fraud-signal-repository.ts',
  'infrastructure/repositories/fraud-signal-repository.ts',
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
 * An allow-list, not a block-list, so a barrel (`contracts/application`, an `index`) or a module
 * added later cannot slip through. No outbox package is on it: a signal publishes nothing.
 */
const PACKAGES = new Set([
  '@fixora/event-types',
  '@fixora/platform-database',
  '@fixora/platform-events',
  '@fixora/platform-idempotency',
  '@fixora/shared-types',
]);
const LOCAL = new Set([
  'application/commands/command-support.js',
  'application/commands/permissions.js',
  'application/commands/risk-signal-evaluation.js',
  'domain/aggregates/fraud-signal.js',
  'domain/aggregates/fraud-signal-repository.js',
  'domain/value-objects/identifiers.js',
  'infrastructure/repositories/fraud-signal-repository.js',
  'infrastructure/repositories/sql.js',
]);

/** The imports of `modulePath` (under `src`) outside the allow-list. */
function disallowed(modulePath: string, specifiers: readonly string[]): string[] {
  return specifiers.filter((specifier) => {
    if (!specifier.startsWith('.')) return !PACKAGES.has(specifier);
    const resolved = posix.normalize(posix.join(posix.dirname(modulePath), specifier));
    return !LOCAL.has(resolved);
  });
}

/** A publishing or consequence call in source text (comments stripped). */
const CONSEQUENCE_CALL =
  /\boutbox\b|\.append\s*\(|\bpublish\w*\s*\(|EligibilityBlock|createCreate|PlaceRetentionHold|ManualOverride|openClaim|OpenIncident|OpenComplaint|RecordRiskFinding/;

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('FIX-RISK-011 invariant 6: nothing follows a fraud signal', () => {
  test('the scanner refuses a consequence or publishing import in every spelling, barrels included (it can fail)', () => {
    const injected = [
      "import { createCreateEligibilityBlock } from './create-eligibility-block.js';",
      "import { createOpenClaim } from './claim-commands.js';",
      "import { createPlaceRetentionHold } from './place-retention-hold.js';",
      "import { createCreateManualOverride } from '../commands/create-manual-override.js';",
      "import { y } from './record-risk-finding.js';",
      "import type { Outbox } from '@fixora/platform-outbox';",
      "import { c } from '@fixora/domain-commerce/application';",
      "const s = await import('@fixora/domain-marketplace-supply');",
      "import * as everything from '../../contracts/application.js';",
      "import { createTrustRiskFacade } from '../../contracts/public.js';",
      "export * from './open-incident.js';",
    ];
    for (const line of injected) {
      expect(
        disallowed('application/commands/risk-signal-evaluation.ts', specifiersOf(line)),
        line,
      ).not.toEqual([]);
    }
  });

  test('the source scan refuses an outbox append or a consequence call (it can fail)', () => {
    for (const line of [
      'await outbox.append(tx, event);',
      'await deps.publishEvent(tx, x);',
      'const create = createCreateEligibilityBlock(deps);',
      'const hold = PlaceRetentionHold;',
      'await deps.openClaim(tx, input);',
    ]) {
      expect(CONSEQUENCE_CALL.test(code(line)), line).toBe(true);
    }
    // a comment that names a consequence is not code
    expect(CONSEQUENCE_CALL.test(code('// no EligibilityBlock follows a signal'))).toBe(false);
  });

  test.each(FRAUD_SIGNAL_MODULES)('%s imports only the allow-listed modules', (path) => {
    const source = readFileSync(join(SRC, path), 'utf8');
    const specifiers = specifiersOf(source);
    expect(specifiers.length, path).toBeGreaterThan(0);
    expect(disallowed(path, specifiers), path).toEqual([]);
  });

  test.each(FRAUD_SIGNAL_MODULES)('%s holds no outbox, publishing or consequence call', (path) => {
    const source = code(readFileSync(join(SRC, path), 'utf8'));
    expect(CONSEQUENCE_CALL.exec(source)?.[0], path).toBeUndefined();
  });

  test('the worker composes RiskSignalEvaluation without an outbox', () => {
    const source = readFileSync(join(SRC, 'contracts/application.ts'), 'utf8');
    const start = source.indexOf('const evaluation = createRiskSignalEvaluation({');
    expect(start).toBeGreaterThan(0);
    const call = source.slice(start, source.indexOf('});', start));
    expect(call).not.toMatch(/outbox/);
  });
});
