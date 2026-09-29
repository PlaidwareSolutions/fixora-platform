import { DATABASE_PLATFORM_DIR } from '../constants.js';
import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { targetPackageOf } from './shared.js';

/**
 * A web client imports nothing from the database platform package. The package is created by
 * FIX-DATA-001; the rule holds from now on and is proven by fixture.
 *
 * Repository & Workspace Specification section 6 (forbidden `client -> database`); Architecture
 * Constitution sections 16 and 17.
 */
export function clientDatabaseImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    const origin = edge.file.pkg;
    if (!origin.webClient) continue;
    const pkg = targetPackageOf(edge);
    if (pkg?.dir !== DATABASE_PLATFORM_DIR) continue;
    violations.push(
      violation(
        'ARCH_CLIENT_DATABASE_IMPORT',
        `web client ${origin.name} imports ${pkg.name} (${pkg.dir}); a client never touches the database`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
