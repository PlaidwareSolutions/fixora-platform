import { DOMAIN_TEST_FILE_ALLOWLIST } from '../allowlist.js';
import type { ScanResult } from '../scan.js';
import type { Violation } from '../violation.js';
import { externalImportViolations } from './external-import.js';

/** The payments port package (FIX-COM-006 Part 1). */
export const PAYMENTS_PORT_DIR = 'platform/payments';

/**
 * Source under `platform/payments/src/` imports no third-party module (FIX-COM-006 plan D-11): the
 * payments port, its provider-call record and its fakes are vendor-neutral, so no payment vendor SDK
 * can enter the one package every payment flow goes through. With `ARCH_DOMAIN_EXTERNAL_IMPORT`
 * (Commerce and every domain) and `ARCH_APP_EXTERNAL_IMPORT` (the deployables, webhook routes
 * included) this refuses a vendor SDK everywhere a payment passes except a future adapter package of
 * the chosen provider (Part 2, OD-W6-17), whose SDK `ARCH_VENDOR_SDK_SINGLE_MODULE` will govern. A
 * test file may import the test runner only, as in a domain. No vendor is named here: naming
 * candidates before the founder picks one would rank them.
 *
 * Architecture Constitution section 14; `platform/adapters/README.md` ("a concrete adapter ... is the
 * only module that imports the vendor SDK").
 */
export function paymentsVendorNeutralRule(scan: ScanResult): Violation[] {
  return externalImportViolations(scan, {
    code: 'ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL',
    governs: (pkg) => pkg.dir === PAYMENTS_PORT_DIR,
    allowlist: new Set<string>(),
    testFileAllowlist: DOMAIN_TEST_FILE_ALLOWLIST,
    message: (name) =>
      `third-party module "${name}" in the payments port package; a payment vendor SDK belongs only in the chosen provider's adapter package (FIX-COM-006 Part 2), never in platform/payments`,
  });
}
