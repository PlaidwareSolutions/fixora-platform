import { type ScanResult, edgeLocation } from '../scan.js';
import { type ArchCode, type Violation, violation } from '../violation.js';
import type { WorkspacePackage } from '../workspace.js';

/**
 * A test file by the one piece of evidence the builds give: `tsconfig.build.json` of every Node.js
 * deployable and every domain package excludes `src/**\/*.test.ts`, so a `*.test.<ext>` module
 * never reaches `dist/`. Nothing else is a test file here: a `*.spec.*` file, a `__tests__/` or
 * `test-support/` directory is compiled and shipped by those builds, so a vendor import there would
 * ship too, and the lint preset's wider `testFiles` list (which also governs where a `/testing`
 * entry may be imported) is deliberately not mirrored. A package that wants a test-support
 * directory excludes it in its build first, and this definition is widened with that evidence.
 */
const TEST_FILE = /\.test\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** True for a file the builds leave out of `dist/`; `path` is relative to `src/`. */
export function isTestFile(path: string): boolean {
  const basename = path.slice(path.lastIndexOf('/') + 1);
  return TEST_FILE.test(basename);
}

export interface ExternalImportRuleOptions {
  readonly code: ArchCode;
  /** Which packages' `src/` the rule governs. */
  readonly governs: (pkg: WorkspacePackage) => boolean;
  /** Files under `src/` the rule leaves alone, by their path relative to `src/`; none by default. */
  readonly exempt?: (pathWithinSrc: string) => boolean;
  /** Third-party modules permitted anyway; governed, starts empty. */
  readonly allowlist: ReadonlySet<string>;
  /** Third-party modules a test file (`isTestFile`) under `src/` may import anyway; none by default. */
  readonly testFileAllowlist?: ReadonlySet<string>;
  /** The violation message for one third-party module name. */
  readonly message: (moduleName: string) => string;
}

/**
 * The one mechanism behind the two external-import rules (`ARCH_DOMAIN_EXTERNAL_IMPORT`,
 * `ARCH_APP_EXTERNAL_IMPORT`): every import edge whose origin file lies under the `src/` of a
 * governed package and whose target is a third-party module (`external`; Node.js built-ins and
 * workspace packages are other kinds) is a violation unless the module is allowlisted, the file is
 * exempt, or the file is a test file and the module is on the rule's test-file allowlist. Type-only imports count: a type import of a vendor SDK still couples the code to it.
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
    const pathWithinSrc = edge.file.path.slice(sourceRoot.length);
    if (options.exempt?.(pathWithinSrc) === true) continue;
    if (edge.target.kind !== 'external' || options.allowlist.has(edge.target.name)) continue;
    if (options.testFileAllowlist?.has(edge.target.name) === true && isTestFile(pathWithinSrc)) {
      continue;
    }
    violations.push(violation(options.code, options.message(edge.target.name), edgeLocation(edge)));
  }
  return violations;
}
