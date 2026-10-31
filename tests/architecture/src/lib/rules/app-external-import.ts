import { APP_EXTERNAL_ALLOWLIST } from '../allowlist.js';
import type { ScanResult } from '../scan.js';
import type { Violation } from '../violation.js';
import { externalImportViolations } from './external-import.js';

/**
 * A test file by the one piece of evidence the deployables' builds give: `tsconfig.build.json` of
 * every Node.js deployable excludes `src/**\/*.test.ts`, so a `*.test.<ext>` module never reaches
 * `dist/`. Nothing else is exempt: a `*.spec.*` file, a `__tests__/` or `test-support/` directory
 * is compiled and shipped by those builds, so a vendor import there would ship too, and the lint
 * preset's wider `testFiles` list (which also governs where a `/testing` entry may be imported) is
 * deliberately not mirrored here. A deployable that wants a test-support directory excludes it in
 * its build first, and this exemption is widened with that evidence.
 */
const TEST_FILE = /\.test\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/** True for a file the deployables' builds leave out of `dist/`; `path` is relative to `src/`. */
export function isTestFile(path: string): boolean {
  const basename = path.slice(path.lastIndexOf('/') + 1);
  return TEST_FILE.test(basename);
}

/**
 * Source under `apps/<app>/src/` of a deployable that extends the Node.js preset imports no
 * third-party module. An application composes domain public contracts, platform packages and
 * shared packages; a provider SDK reaches it only through a platform adapter, so a controller or
 * handler never names one. Node.js built-ins are governed by the TypeScript preset, not here.
 * Type-only imports count, as in `ARCH_DOMAIN_EXTERNAL_IMPORT`. Test files are exempt because the
 * test runner is a third-party module and the builds leave them out of `dist/`. Web clients are out
 * of scope: their framework is theirs, and the browser rules of FIX-SEC-001 govern what they ship.
 * A module on the governed allowlist is permitted; the list starts empty. Known limits of the
 * shared scanner apply (a `require` obtained from `createRequire`, a `/// <reference types>`
 * directive; see the README).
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
  return externalImportViolations(scan, {
    code: 'ARCH_APP_EXTERNAL_IMPORT',
    governs: (pkg) => pkg.kind === 'app' && pkg.nodeOnly,
    exempt: isTestFile,
    allowlist,
    message: (name) =>
      `third-party module "${name}" in the source of a Node.js deployable; applications import domain public contracts, platform and shared packages only, and provider SDKs stay behind platform adapters`,
  });
}
