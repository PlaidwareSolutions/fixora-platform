import { relative } from 'node:path';

import type { ScanResult } from '../scan.js';
import { toPosix } from '../source-files.js';
import { type Violation, violation } from '../violation.js';

/**
 * `ARCH_PROJECTION_IMPORT` (ADR-0011 R2 and Verification: "An architecture test fails if a module
 * under `src/infrastructure/projections/` is imported from `src/application/commands/` or
 * `src/domain/`"; built by the first requirement that adds such a module, FIX-HOME-008 plan D-17).
 * Read models are projections built from events; they serve display, search and enrichment, never
 * a command invariant or a decision, so no command module and no domain module of any domain imports
 * one. Every import form counts (re-exports and type-only imports, test files included: a command's
 * test has no reason to reach a read model either); the target is matched by its resolved path.
 * Another domain's import of the module is `ARCH_DOMAIN_INTERNAL_IMPORT`'s.
 *
 * The rule sees import edges only; a query that a port calls using a projection is checked in
 * review (ADR-0011 Verification).
 */
const PROJECTION = /^domains\/[a-z-]+\/src\/infrastructure\/projections\//;
const FORBIDDEN_IMPORTER = /^domains\/[a-z-]+\/src\/(?:application\/commands|domain)\//;

export function projectionImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    if (edge.target.kind !== 'relative') continue;
    const target = toPosix(relative(scan.root, edge.target.absolute));
    if (!PROJECTION.test(target)) continue;
    const importer = edge.file.path;
    if (!FORBIDDEN_IMPORTER.test(importer)) continue;
    violations.push(
      violation(
        'ARCH_PROJECTION_IMPORT',
        'imports a read-model projection (src/infrastructure/projections/) from a command or domain module; a projection serves display, never a command invariant (ADR-0011 R2)',
        { path: importer, line: edge.ref.line, specifier: edge.ref.specifier },
      ),
    );
  }
  return violations;
}
