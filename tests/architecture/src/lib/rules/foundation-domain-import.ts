import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { foreignDomainOf } from './shared.js';

/**
 * `platform/*` and `packages/*` never import a domain package, not even its public entry points.
 * They are the foundation beneath the domains: the closed allowed list of the Repository &
 * Workspace Specification section 6 lists `domain -> platform abstractions` and `apps -> packages`
 * but no edge from platform or packages into a domain (FIX-REPO-005 approved decision D7).
 */
export function foundationDomainImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    const origin = edge.file.pkg;
    if (origin.kind !== 'platform' && origin.kind !== 'package') continue;
    const domain = foreignDomainOf(edge);
    if (domain === null) continue;
    violations.push(
      violation(
        'ARCH_FOUNDATION_DOMAIN_IMPORT',
        `${origin.dir} imports the domain ${domain.name}; platform/ and packages/ sit beneath the domains and never depend on one`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
