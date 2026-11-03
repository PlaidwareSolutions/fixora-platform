import { relative } from 'node:path';

import type { ScanResult } from '../scan.js';
import { toPosix } from '../source-files.js';
import { type Violation, violation } from '../violation.js';
import { isTestModule } from './policy-modules.js';

/**
 * `ARCH_POLICY_VERSION_WRITE_IMPORT` (ADR-0010 PE-12; FIX-RISK-002 decision D16, AC-15; FIX-RISK-003
 * hand-off H-6): only the five lifecycle command modules change a policy version, so only they
 * import the PostgreSQL policy-version write repository. The module is matched by its resolved
 * path, extension removed, so the domain interface of the same basename under
 * `src/domain/aggregates/` is not matched, and every import form counts (re-exports and type-only
 * imports included). Also allowed: the module itself, and test files (`*.test.<ext>`,
 * `*.test-support.<ext>`), which build fixtures through it. Reads go through
 * `policy-version-read-repository`, which this rule does not restrict.
 *
 * The rule sees import edges only; a module reached through a re-export of an allowed importer is
 * not traced further, and human review remains required.
 */
export const POLICY_VERSION_WRITE_MODULE =
  'domains/trust-risk/src/infrastructure/repositories/policy-version-repository';

/** The five lifecycle command modules of FIX-RISK-002 D1, the only production importers. */
export const POLICY_VERSION_WRITE_IMPORTERS: readonly string[] = Object.freeze([
  'domains/trust-risk/src/application/commands/create-policy-version.ts',
  'domains/trust-risk/src/application/commands/validate-policy-version.ts',
  'domains/trust-risk/src/application/commands/approve-policy-version.ts',
  'domains/trust-risk/src/application/commands/activate-policy-version.ts',
  'domains/trust-risk/src/application/commands/retire-policy-version.ts',
]);

const MODULE_EXTENSION = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function withoutExtension(path: string): string {
  return path.replace(MODULE_EXTENSION, '');
}

export function policyVersionWriteImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    if (edge.target.kind !== 'relative') continue;
    const target = withoutExtension(toPosix(relative(scan.root, edge.target.absolute)));
    if (target !== POLICY_VERSION_WRITE_MODULE) continue;
    const importer = edge.file.path;
    if (
      POLICY_VERSION_WRITE_IMPORTERS.includes(importer) ||
      withoutExtension(importer) === POLICY_VERSION_WRITE_MODULE ||
      isTestModule(importer)
    ) {
      continue;
    }
    violations.push(
      violation(
        'ARCH_POLICY_VERSION_WRITE_IMPORT',
        `imports the policy-version write repository; only the five lifecycle command modules of domains/trust-risk/src/application/commands/ change a policy version (ADR-0010 PE-12), and reads use policy-version-read-repository`,
        { path: importer, line: edge.ref.line, specifier: edge.ref.specifier },
      ),
    );
  }
  return violations;
}
