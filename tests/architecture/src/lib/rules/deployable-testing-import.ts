import { relative } from 'node:path';

import type { ScanResult } from '../scan.js';
import { toPosix } from '../source-files.js';
import { type Violation, violation } from '../violation.js';
import { isTestFile } from './external-import.js';

/**
 * No deployable composes a test double (FIX-HO-001 decision D16, AC-17). In a module under
 * `apps/<app>/src/` that is neither a test file nor under `src/test-support/` (which every build
 * excludes), two imports are refused:
 *
 * - a `@fixora/<package>/testing` entry (the test sign-in provider, the test authoriser, …);
 * - a relative import that reaches the app's own `src/test-support/` (review finding F): the E2E
 *   composition and its authoriser live there, and an import from a shipped module would compile
 *   them into the deployable despite the build's `exclude`.
 *
 * Test files and test-support modules may import both; the rule governs what ships.
 */
const TESTING_ENTRY = /^@fixora\/[^/]+\/testing$/;

export function deployableTestingImportRule(scan: ScanResult): Violation[] {
  const found: Violation[] = [];
  for (const edge of scan.edges) {
    const { pkg, path } = edge.file;
    if (pkg.kind !== 'app' || !path.startsWith(`${pkg.dir}/src/`)) continue;
    const supportDir = `${pkg.dir}/src/test-support/`;
    if (isTestFile(path) || path.startsWith(supportDir)) continue;
    const location = { path, line: edge.ref.line, specifier: edge.ref.specifier };
    if (TESTING_ENTRY.test(edge.ref.specifier)) {
      found.push(
        violation(
          'ARCH_DEPLOYABLE_TESTING_IMPORT',
          'a deployable imports a test-only entry; test doubles are composed only by tests and src/test-support/',
          location,
        ),
      );
      continue;
    }
    if (edge.target.kind === 'relative') {
      const target = toPosix(relative(scan.root, edge.target.absolute));
      if (target.startsWith(supportDir) || `${target}/` === supportDir) {
        found.push(
          violation(
            'ARCH_DEPLOYABLE_TESTING_IMPORT',
            'a deployable module imports its src/test-support/; that code is for tests and the E2E composition only',
            location,
          ),
        );
      }
    }
  }
  return found;
}
