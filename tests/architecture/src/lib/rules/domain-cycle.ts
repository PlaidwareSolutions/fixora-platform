import { findCycles } from '../graph.js';
import type { ScanResult } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { foreignDomainOf } from './shared.js';

interface DomainEdge {
  readonly from: string;
  readonly to: string;
  readonly via: string;
}

/**
 * No circular dependency between domain packages. Edges are every import from a domain's files
 * into another domain, public entry points included, plus every package.json dependency on another
 * domain. Import of a public entry point is itself permitted (Repository & Workspace Specification
 * section 6); a cycle of such imports is not.
 *
 * Architecture Constitution section 30; Initial Deployment Specification sections 7.6 and 35;
 * Repository & Workspace Specification section 14.
 */
export function domainCycleRule(scan: ScanResult): Violation[] {
  const domains = scan.packages.filter((pkg) => pkg.kind === 'domain');
  const domainNames = new Set(domains.map((domain) => domain.name));
  const edges: DomainEdge[] = [];

  for (const edge of scan.edges) {
    if (edge.file.pkg.kind !== 'domain') continue;
    const domain = foreignDomainOf(edge);
    if (domain === null) continue;
    edges.push({
      from: edge.file.pkg.name,
      to: domain.name,
      via: `${edge.file.path}:${String(edge.ref.line)}`,
    });
  }
  for (const domain of domains) {
    for (const name of domain.dependencyNames) {
      if (name !== domain.name && domainNames.has(name)) {
        edges.push({ from: domain.name, to: name, via: `${domain.dir}/package.json` });
      }
    }
  }

  return findCycles({ nodes: [...domainNames], edges }).map((members) => {
    const inCycle = new Set(members);
    const evidence = edges
      .filter((edge) => inCycle.has(edge.from) && inCycle.has(edge.to))
      .map((edge) => `${edge.from} -> ${edge.to} (${edge.via})`);
    return violation(
      'ARCH_DOMAIN_CYCLE',
      `domains form a dependency cycle: ${members.join(', ')}; edges: ${evidence.join('; ')}`,
    );
  });
}
