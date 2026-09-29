import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { foreignDomainOf } from './shared.js';

const CODE = 'ARCH_DOMAIN_INTERNAL_IMPORT';

function entryPoints(name: string, subpaths: ReadonlySet<string>): string {
  return [...subpaths]
    .map((subpath) => (subpath === '' ? name : `${name}/${subpath}`))
    .join(' and ');
}

/**
 * Nothing outside a domain imports its `domain/`, `application/` or `infrastructure/` layers, its
 * `src/` or its `dist/`. A domain is reached only through the entry points of its exports map,
 * from applications and from other domains alike.
 *
 * Architecture Constitution section 3.4; Repository & Workspace Specification section 6 (forbidden
 * `domain A -> domain B repository / infrastructure`); Initial Deployment Specification sections
 * 7.2 and 35; Data Architecture section 29.
 */
export function domainInternalImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    const domain = foreignDomainOf(edge);
    if (domain === null) continue;
    if (edge.target.kind === 'relative') {
      violations.push(
        violation(
          CODE,
          `a relative path reaches into ${domain.name} (${domain.dir}); a domain is imported only through its public entry points`,
          edgeLocation(edge),
        ),
      );
      continue;
    }
    if (edge.target.kind !== 'workspace') continue;
    const subpaths = domain.exportsSubpaths;
    if (subpaths === null) {
      violations.push(
        violation(
          CODE,
          `${domain.name} declares no exports map, so nothing in it is importable`,
          edgeLocation(edge),
        ),
      );
    } else if (!subpaths.has(edge.target.subpath)) {
      violations.push(
        violation(
          CODE,
          `bypasses the public boundary of ${domain.name}; only ${entryPoints(domain.name, subpaths)} are importable, and domain/, application/ and infrastructure/ are internal`,
          edgeLocation(edge),
        ),
      );
    }
  }
  return violations;
}
