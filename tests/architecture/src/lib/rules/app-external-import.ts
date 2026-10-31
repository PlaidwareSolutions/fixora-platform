import { APP_EXTERNAL_ALLOWLIST } from '../allowlist.js';
import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';

/** A basename matching `*.test.*` or `*.spec.*`. */
const TEST_FILE_BASENAME = /\.(?:test|spec)\.[^/]+$/;

/** Directories whose every file is test support. */
const TEST_DIRECTORIES: ReadonlySet<string> = new Set(['__tests__', 'test-support']);

/**
 * True for a test or test-support file, by the same evidence as the `testFiles` list of
 * `@fixora/eslint-config`: a `*.test.*` or `*.spec.*` basename, or any ancestor directory named
 * `__tests__` or `test-support`. `path` is relative to the package's `src/` directory.
 */
export function isTestFile(path: string): boolean {
  const segments = path.split('/');
  const basename = segments[segments.length - 1] ?? '';
  if (TEST_FILE_BASENAME.test(basename)) return true;
  return segments.slice(0, -1).some((segment) => TEST_DIRECTORIES.has(segment));
}

/**
 * Source under `apps/<app>/src/` of a deployable that extends the Node.js preset imports no
 * third-party module. An application composes domain public contracts, platform packages and
 * shared packages; a provider SDK reaches it only through a platform adapter, so a controller or
 * handler never names one. Node.js built-ins are governed by the TypeScript preset, not here.
 * Type-only imports count, as in `ARCH_DOMAIN_EXTERNAL_IMPORT`. Test files and test support are
 * exempt because the test runner is a third-party module. Web clients are out of scope: their
 * framework is theirs, and the browser rules of FIX-SEC-001 govern what they ship. A module on the
 * governed allowlist is permitted; the list starts empty.
 *
 * Repository & Workspace Specification section 6 (forbidden `controller -> provider SDK`);
 * Architecture Constitution sections 14 and 30; Initial Deployment Specification section 35. Added
 * by FIX-API-001 (plan decision D8), closing the gap this package's README recorded under "Not
 * covered here" as "provider SDKs in applications and controllers"; webhook controllers are covered
 * because they live in `apps/api/src`.
 */
export function appExternalImportRule(
  scan: ScanResult,
  allowlist: ReadonlySet<string> = APP_EXTERNAL_ALLOWLIST,
): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    const origin = edge.file.pkg;
    if (origin.kind !== 'app' || !origin.nodeOnly) continue;
    const sourceRoot = `${origin.dir}/src/`;
    if (!edge.file.path.startsWith(sourceRoot)) continue;
    if (isTestFile(edge.file.path.slice(sourceRoot.length))) continue;
    if (edge.target.kind !== 'external' || allowlist.has(edge.target.name)) continue;
    violations.push(
      violation(
        'ARCH_APP_EXTERNAL_IMPORT',
        `third-party module "${edge.target.name}" in the source of a Node.js deployable; applications import domain public contracts, platform and shared packages only, and provider SDKs stay behind platform adapters`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
