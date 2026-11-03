import type { ScanResult } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { isTestFile } from './external-import.js';

/**
 * No deployable composes a test double (FIX-HO-001 decision D16, AC-17): no module under
 * `apps/<app>/src/` imports a `@fixora/<package>/testing` entry, except test files and the
 * `src/test-support/` directory, which every build excludes. So no bootstrap can compose the test
 * sign-in provider or the test authoriser, whose own contracts already say they are test-only.
 */
const TESTING_ENTRY = /^@fixora\/[^/]+\/testing$/;

export function deployableTestingImportRule(scan: ScanResult): Violation[] {
  return scan.edges
    .filter((edge) => {
      const { pkg, path } = edge.file;
      if (pkg.kind !== 'app' || !path.startsWith(`${pkg.dir}/src/`)) return false;
      if (isTestFile(path) || path.startsWith(`${pkg.dir}/src/test-support/`)) return false;
      return TESTING_ENTRY.test(edge.ref.specifier);
    })
    .map((edge) =>
      violation(
        'ARCH_DEPLOYABLE_TESTING_IMPORT',
        'a deployable imports a test-only entry; test doubles are composed only by tests and src/test-support/',
        { path: edge.file.path, line: edge.ref.line, specifier: edge.ref.specifier },
      ),
    );
}
