import { DOMAIN_EXTERNAL_ALLOWLIST, DOMAIN_TEST_FILE_ALLOWLIST } from '../allowlist.js';
import type { ScanResult } from '../scan.js';
import type { Violation } from '../violation.js';
import { externalImportViolations } from './external-import.js';

/**
 * Source under `domains/<domain>/src/` imports no third-party module. A domain depends on its own
 * internals, other domains' public entry points, platform packages and shared packages; Node.js
 * built-ins are governed by the TypeScript preset, not here. A module on the governed allowlist is
 * permitted; the list starts empty. No file is exempt. Since FIX-ID-001, whose repository tests are
 * the first beside a domain's source, a test file (`*.test.<ext>`, which the domain build excludes
 * from `dist/`) may import the test runner and nothing else third-party
 * (`DOMAIN_TEST_FILE_ALLOWLIST`), so a vendor SDK stays refused in domain tests too (FIX-API-001
 * recorded the question when it exempted the deployables' tests in `ARCH_APP_EXTERNAL_IMPORT`).
 *
 * Repository & Workspace Specification section 6 (allowed list); Architecture Constitution sections
 * 14.1 and 30; Initial Deployment Specification section 35; every domain manifest's
 * `forbidden_dependencies: vendor-sdk`.
 */
export function domainExternalImportRule(
  scan: ScanResult,
  allowlist: ReadonlySet<string> = DOMAIN_EXTERNAL_ALLOWLIST,
  testFileAllowlist: ReadonlySet<string> = DOMAIN_TEST_FILE_ALLOWLIST,
): Violation[] {
  return externalImportViolations(scan, {
    code: 'ARCH_DOMAIN_EXTERNAL_IMPORT',
    governs: (pkg) => pkg.kind === 'domain',
    allowlist,
    testFileAllowlist,
    message: (name) =>
      `third-party module "${name}" in domain source; domains import only their own internals, other domains' public entry points, platform and shared packages, and provider SDKs stay behind platform adapters`,
  });
}
