import { type ScanResult, edgeLocation } from '../scan.js';
import { type ArchCode, type Violation, violation } from '../violation.js';
import type { WorkspacePackage } from '../workspace.js';

export interface ExternalImportRuleOptions {
  readonly code: ArchCode;
  /** Which packages' `src/` the rule governs. */
  readonly governs: (pkg: WorkspacePackage) => boolean;
  /** Files under `src/` the rule leaves alone, by their path relative to `src/`; none by default. */
  readonly exempt?: (pathWithinSrc: string) => boolean;
  /** Third-party modules permitted anyway; governed, starts empty. */
  readonly allowlist: ReadonlySet<string>;
  /** The violation message for one third-party module name. */
  readonly message: (moduleName: string) => string;
}

/**
 * The one mechanism behind the two external-import rules (`ARCH_DOMAIN_EXTERNAL_IMPORT`,
 * `ARCH_APP_EXTERNAL_IMPORT`): every import edge whose origin file lies under the `src/` of a
 * governed package and whose target is a third-party module (`external`; Node.js built-ins and
 * workspace packages are other kinds) is a violation unless the module is allowlisted or the file
 * is exempt. Type-only imports count: a type import of a vendor SDK still couples the code to it.
 */
export function externalImportViolations(
  scan: ScanResult,
  options: ExternalImportRuleOptions,
): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    const origin = edge.file.pkg;
    if (!options.governs(origin)) continue;
    const sourceRoot = `${origin.dir}/src/`;
    if (!edge.file.path.startsWith(sourceRoot)) continue;
    if (options.exempt?.(edge.file.path.slice(sourceRoot.length)) === true) continue;
    if (edge.target.kind !== 'external' || options.allowlist.has(edge.target.name)) continue;
    violations.push(violation(options.code, options.message(edge.target.name), edgeLocation(edge)));
  }
  return violations;
}
