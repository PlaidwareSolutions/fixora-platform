import { DOMAIN_EXTERNAL_ALLOWLIST } from '../allowlist.js';
import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';

/**
 * Source under `domains/<domain>/src/` imports no third-party module. A domain depends on its own
 * internals, other domains' public entry points, platform packages and shared packages; Node.js
 * built-ins are governed by the TypeScript preset, not here. A module on the governed allowlist is
 * permitted; the list starts empty.
 *
 * Repository & Workspace Specification section 6 (allowed list); Architecture Constitution sections
 * 14.1 and 30; Initial Deployment Specification section 35; every domain manifest's
 * `forbidden_dependencies: vendor-sdk`.
 */
export function domainExternalImportRule(
  scan: ScanResult,
  allowlist: ReadonlySet<string> = DOMAIN_EXTERNAL_ALLOWLIST,
): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    const origin = edge.file.pkg;
    if (origin.kind !== 'domain' || !edge.file.path.startsWith(`${origin.dir}/src/`)) continue;
    if (edge.target.kind !== 'external' || allowlist.has(edge.target.name)) continue;
    violations.push(
      violation(
        'ARCH_DOMAIN_EXTERNAL_IMPORT',
        `third-party module "${edge.target.name}" in domain source; domains import only their own internals, other domains' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
