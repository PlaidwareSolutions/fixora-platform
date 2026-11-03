import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { foreignDomainOf } from './shared.js';

const CODE = 'ARCH_DOMAIN_CROSS_IMPORT';

/**
 * No file of a domain imports another `@fixora/domain-*` package, through any entry point: `.` and
 * `./events` included (ADR-0011 S2; FIX-ID-002 decision D15). A domain that needs another's answer
 * declares a port under `src/application/ports/` in its own vocabulary, and a composition-root
 * adapter in `apps/` implements it with the provider's facade. A relative path into another domain
 * is `ARCH_DOMAIN_INTERNAL_IMPORT`'s; `REPO_DOMAIN_DEPENDENCY` keeps the package-level ban.
 */
export function domainCrossImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    if (edge.file.pkg.kind !== 'domain' || edge.target.kind !== 'workspace') continue;
    const domain = foreignDomainOf(edge);
    if (domain === null) continue;
    violations.push(
      violation(
        CODE,
        `${edge.file.pkg.name} imports ${domain.name}; a domain never imports another domain, not even its public entry points (ADR-0011 S2): declare a port under src/application/ports/ and let a composition-root adapter call the provider's facade`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
