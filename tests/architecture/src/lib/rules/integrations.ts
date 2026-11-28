import { DOMAIN_TEST_FILE_ALLOWLIST } from '../allowlist.js';
import { type ScanResult, edgeLocation } from '../scan.js';
import { type Violation, violation } from '../violation.js';
import { externalImportViolations } from './external-import.js';

/** The integrations port package (FIX-ECO-006). */
export const INTEGRATIONS_PORT_DIR = 'platform/integrations';

/**
 * Source under `platform/integrations/src/` imports no third-party module (FIX-ECO-006 plan D-1,
 * D-14): the partner port, its transport and its fake are vendor-neutral, so no partner SDK can enter
 * the one package every partner call goes through. A test file may import the test runner only.
 */
export function integrationsVendorNeutralRule(scan: ScanResult): Violation[] {
  return externalImportViolations(scan, {
    code: 'ARCH_INTEGRATIONS_PORT_VENDOR_NEUTRAL',
    governs: (pkg) => pkg.dir === INTEGRATIONS_PORT_DIR,
    allowlist: new Set<string>(),
    testFileAllowlist: DOMAIN_TEST_FILE_ALLOWLIST,
    message: (name) =>
      `third-party module "${name}" in the integrations port package; a partner SDK belongs only in that partner's adapter (a later row), never in platform/integrations`,
  });
}

/** The Node.js built-ins that open a socket or resolve a name. */
const NETWORK_BUILTIN = /^(?:node:)?(?:http|https|http2|net|tls|dns|dns\/promises|dgram)$/;

/** The two modules of the integrations package that may name a network built-in (plan D-6, D-15). */
export const INTEGRATIONS_NETWORK_MODULES: ReadonlySet<string> = new Set([
  'platform/integrations/src/transport/requester.ts',
  'platform/integrations/src/transport/resolver.ts',
]);

/**
 * No domain opens a socket or resolves a name, and inside `platform/integrations` only the requester
 * and the system resolver do (FIX-ECO-006 plan D-14): a call to a partner goes through the partner
 * port and the guarded transport, never a raw socket (Ecosystem specification section 6 invariant 1;
 * Constitution section 14). Test files of the integrations package may (its loopback tests do).
 */
export function rawNetworkImportRule(scan: ScanResult): Violation[] {
  const violations: Violation[] = [];
  for (const edge of scan.edges) {
    if (edge.target.kind !== 'builtin' || !NETWORK_BUILTIN.test(edge.ref.specifier)) continue;
    const { pkg, path } = edge.file;
    const inDomain = pkg.dir.startsWith('domains/') && path.startsWith(`${pkg.dir}/src/`);
    const inIntegrations =
      pkg.dir === INTEGRATIONS_PORT_DIR &&
      path.startsWith(`${pkg.dir}/src/`) &&
      !INTEGRATIONS_NETWORK_MODULES.has(path) &&
      !path.endsWith('.test.ts') &&
      !path.startsWith(`${pkg.dir}/src/test-support/`);
    if (!inDomain && !inIntegrations) continue;
    violations.push(
      violation(
        'ARCH_RAW_NETWORK_IMPORT',
        `imports "${edge.ref.specifier}"; a partner is called only through the partner port and the guarded transport of ${INTEGRATIONS_PORT_DIR} (FIX-ECO-006)`,
        edgeLocation(edge),
      ),
    );
  }
  return violations;
}
