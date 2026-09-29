import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';

/**
 * A relative import never leaves its own workspace package. Packages are consumed through their
 * public entry points only; a path into another package, or out of every package, bypasses the
 * exports map and the build.
 *
 * Repository & Workspace Specification sections 4 and 10; the package contract of FIX-REPO-003.
 */
export function relativeImportEscapesPackageRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    if (edge.target.kind !== 'relative' || edge.target.pkg === edge.file.pkg) continue;
    const destination =
      edge.target.pkg === null
        ? 'outside every workspace package'
        : `into ${edge.target.pkg.name} (${edge.target.pkg.dir})`;
    violations.push(
      violation(
        'ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE',
        `relative import leaves ${edge.file.pkg.dir} ${destination}; packages are consumed through their public entry points only`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
