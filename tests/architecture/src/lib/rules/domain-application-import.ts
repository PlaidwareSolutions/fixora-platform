import { resolveRelativeModule } from '../browser-graph.js';
import { type ImportEdge, type ScanResult, edgeLocation } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { compareStrings } from '../util.js';
import { type Violation, violation } from '../violation.js';
import { foreignDomainOf } from './shared.js';

/** The optional composition-root entry of a domain (FIX-ID-002 decision D5). */
export const APPLICATION_SUBPATH = 'application';

/** The source of a deployable: `apps/<dir>/src/...`. */
const DEPLOYABLE_SOURCE = /^apps\/[^/]+\/src\//;

function applicationDomainOf(edge: ImportEdge): string | null {
  if (edge.target.kind !== 'workspace' || edge.target.subpath !== APPLICATION_SUBPATH) return null;
  return foreignDomainOf(edge)?.name ?? null;
}

/**
 * A domain's `./application` entry is imported only from the source of a backend deployable under
 * `apps/` (FIX-ID-002 decision D5; ADR-0011 names the bootstrap of `apps/api` or `apps/worker` the
 * composition root): its commands run in the request transaction the API pipeline opens (FIX-API-003
 * D2), which only a composition root holds. A domain, a platform or shared package, a test package,
 * a web client or a deployable file outside `src/` never imports it.
 */
export function domainApplicationImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    const domain = applicationDomainOf(edge);
    if (domain === null) continue;
    if (
      edge.file.pkg.kind === 'app' &&
      !edge.file.pkg.webClient &&
      DEPLOYABLE_SOURCE.test(edge.file.path)
    ) {
      continue;
    }
    violations.push(
      violation(
        'ARCH_DOMAIN_APPLICATION_IMPORT',
        `imports the application entry of ${domain}, which only a backend deployable's src/ under apps/ may import (FIX-ID-002 D5); reach a domain through its facade (.) or its events (./events)`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}

/**
 * The composition modules of a deployable (FIX-ID-002 decision D5): the process entry, the bootstrap
 * (ADR-0011's composition root) and the route collection (`ApiDomains`, `apiRoutes`). They hold
 * every domain the deployable composes, so they may reach several application entries.
 */
const COMPOSITION_MODULE = /^apps\/[^/]+\/src\/(?:main|bootstrap|routes\/index)\.[cm]?tsx?$/;
const COMPOSITION_MODULES_TEXT = 'src/main.ts, src/bootstrap.ts, src/routes/index.ts';
/** Test code, which no deployable runs: test files and `test-support` modules. */
const TEST_CODE = /(?:\.test\.[cm]?tsx?$|\.test-support\.[cm]?tsx?$|\/test-support\/)/;

/**
 * No module under `apps/*\/src` reaches the `./application` entries of two domains through its
 * imports (FIX-ID-002 decision D5): a module that could call two domains' commands could run them
 * in one request transaction, the pattern ADR-0011 rejected (T1). Reach is transitive over the
 * deployable's own modules and counts type-only imports, so a route module that takes `ApiDomains`
 * (or imports a module that composes two domains) is refused like one that imports both entries.
 * Only the composition modules and test code may reach several. The check is structural, so it
 * holds whether or not a per-command T1 test exists; a module that re-declares another domain's
 * types without importing them is outside what an import scan can see.
 */
export function routeSingleApplicationRule(scan: ScanResult): Violation[] {
  const files = new Map(scan.files.map((file) => [file.absolute, file]));
  const edgesByFile = new Map<string, ImportEdge[]>();
  for (const edge of scan.edges) {
    const list = edgesByFile.get(edge.file.path) ?? [];
    list.push(edge);
    edgesByFile.set(edge.file.path, list);
  }
  /** The module an edge leads to inside the scanned sources, for a relative import. */
  const nextModule = (edge: ImportEdge): SourceFile | null => {
    if (edge.target.kind !== 'relative') return null;
    const resolved = resolveRelativeModule(edge.target.absolute, files);
    return resolved.kind === 'module' ? resolved.file : null;
  };
  /** Every domain whose application entry `start` reaches through its imports (cycles included). */
  const reach = (start: string): ReadonlySet<string> => {
    const domains = new Set<string>();
    const seen = new Set<string>([start]);
    const queue = [start];
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      for (const edge of edgesByFile.get(path) ?? []) {
        const domain = applicationDomainOf(edge);
        if (domain !== null) domains.add(domain);
        const next = nextModule(edge);
        if (next !== null && !seen.has(next.path)) {
          seen.add(next.path);
          queue.push(next.path);
        }
      }
    }
    return domains;
  };

  const violations: Violation[] = [];
  for (const file of scan.files) {
    if (file.pkg.kind !== 'app' || !DEPLOYABLE_SOURCE.test(file.path)) continue;
    if (COMPOSITION_MODULE.test(file.path) || TEST_CODE.test(file.path)) continue;
    const domains = reach(file.path);
    if (domains.size < 2) continue;
    // the first import through which the module reaches any application entry
    const first = (edgesByFile.get(file.path) ?? []).find((edge) => {
      if (applicationDomainOf(edge) !== null) return true;
      const next = nextModule(edge);
      return next !== null && reach(next.path).size > 0;
    });
    violations.push(
      violation(
        'ARCH_ROUTE_SINGLE_APPLICATION',
        `reaches the application entries of ${String(domains.size)} domains (${[...domains].sort(compareStrings).join(', ')}) through its imports; one module composes one domain's commands, so no request transaction writes two domains (ADR-0011 T1, FIX-ID-002 D5); only the composition modules (${COMPOSITION_MODULES_TEXT}) and test code may reach several`,
        { path: file.path, ...(first === undefined ? {} : { line: first.ref.line }) },
      ),
    );
  }
  return violations.sort((a, b) => compareStrings(a.path ?? '', b.path ?? ''));
}
