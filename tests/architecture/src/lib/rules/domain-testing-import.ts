import { relative } from 'node:path';

import type { ScanResult } from '../scan.js';
import { toPosix } from '../source-files.js';
import { type Violation, violation } from '../violation.js';
import { isTestFile } from './external-import.js';

/** Any package's testing entry (third review minor 6): `@scope/name/testing` or `name/testing`. */
const TESTING_ENTRY = /^(@[^/]+\/)?[^/]+\/testing$/;
const TEST_SUPPORT = /\.test-support(\.[cm]?[jt]sx?)?$/;

/**
 * No domain ships a test double (FIX-COM-006 second review Maj3), mirroring
 * `ARCH_DEPLOYABLE_TESTING_IMPORT` for the domains. In a module under `domains/<domain>/src/` that is
 * neither a test file nor a `*.test-support.ts` module (which every domain build leaves out of
 * `dist/`), two imports are refused:
 *
 * - a `@fixora/<package>/testing` entry (the scripted payment fake, the test fact builder, ...);
 * - a relative import of a `*.test-support` module (the rule fixtures that mint test facts).
 *
 * Test files and test-support modules may import both; the rule governs what ships. Known limit: a
 * specifier assembled at run time is beyond static analysis, as for every import rule.
 */
export function domainTestingImportRule(scan: ScanResult): Violation[] {
  const found: Violation[] = [];
  for (const edge of scan.edges) {
    const { pkg, path } = edge.file;
    if (pkg.kind !== 'domain' || !path.startsWith(`${pkg.dir}/src/`)) continue;
    if (isTestFile(path) || TEST_SUPPORT.test(path.replace(/\.[cm]?[jt]sx?$/, ''))) continue;
    const location = { path, line: edge.ref.line, specifier: edge.ref.specifier };
    if (TESTING_ENTRY.test(edge.ref.specifier)) {
      found.push(
        violation(
          'ARCH_DOMAIN_TESTING_IMPORT',
          'a domain module imports a test-only entry; test doubles are composed only by tests and test support',
          location,
        ),
      );
      continue;
    }
    // a relative `*.test-support` specifier is refused by its text too, resolved or not
    const relativeTarget =
      edge.target.kind === 'relative'
        ? toPosix(relative(scan.root, edge.target.absolute))
        : edge.ref.specifier;
    if (edge.ref.specifier.startsWith('.')) {
      const target = relativeTarget;
      if (
        TEST_SUPPORT.test(target.replace(/\.[cm]?[jt]sx?$/, '')) ||
        TEST_SUPPORT.test(edge.ref.specifier.replace(/\.[cm]?[jt]sx?$/, ''))
      ) {
        found.push(
          violation(
            'ARCH_DOMAIN_TESTING_IMPORT',
            'a domain module imports a *.test-support module; that code is for tests only and is not built',
            location,
          ),
        );
      }
    }
  }
  return found;
}
