import { readFileSync } from 'node:fs';

import type { ScanResult } from '../scan.js';
import { compareStrings } from '../util.js';
import { type Violation, violation } from '../violation.js';
import { isTestFile } from './external-import.js';

/**
 * One vendor SDK, one module (FIX-HO-001 decision D16; Architecture Constitution section 14): a
 * governed vendor's browser SDK is imported by exactly the adapter module its entry names, anywhere
 * in the workspace, and no web client's source names the vendor outside its one composition module
 * (the module that maps the configured provider to the adapter entry). The server-side adapter
 * package of the same vendor (`platform/auth-stytch`, OD-HO-001-01) and its configuration keys in
 * the Node.js API are governed by `ARCH_APP_EXTERNAL_IMPORT` and the adapter conventions instead.
 * Lexical: the vendor name is matched case-insensitively anywhere in the web client's source text,
 * identifiers included.
 */
export interface GovernedVendorSdk {
  readonly vendor: string;
  /** The SDK's module names: the exact name or anything under `<prefix>`. */
  readonly modulePrefix: string;
  /** The one module that may import the SDK (repository-relative). */
  readonly adapterModule: string;
  /**
   * The web-client modules that may name the vendor (repository-relative): the composition module
   * that maps the configured value to the adapter entry, and the configuration modules that declare
   * and validate that value (the configuration value is allowed by name, plan D16).
   */
  readonly allowedModules: readonly string[];
}

export const GOVERNED_VENDOR_SDKS: readonly GovernedVendorSdk[] = Object.freeze([
  Object.freeze({
    vendor: 'stytch',
    modulePrefix: '@stytch/',
    adapterModule: 'packages/auth-client/src/adapters/stytch.ts',
    allowedModules: Object.freeze([
      'apps/homeowner/src/lib/sign-in-provider.ts',
      'apps/homeowner/src/lib/public-config.ts',
      'apps/homeowner/src/lib/settings.ts',
      'apps/technician/src/lib/sign-in-provider.ts',
      'apps/technician/src/lib/public-config.ts',
      'apps/technician/src/lib/settings.ts',
      'apps/contractor/src/lib/sign-in-provider.ts',
      'apps/contractor/src/lib/public-config.ts',
      'apps/contractor/src/lib/settings.ts',
      'apps/operations/src/lib/sign-in-provider.ts',
      'apps/operations/src/lib/public-config.ts',
      'apps/operations/src/lib/settings.ts',
      // FIX-SEC-005: the server half of the operations backend-for-frontend; its configuration
      // module loads the provider's server keys and its composition module composes the server
      // adapter (no browser module imports either: ARCH_BROWSER_SERVER_IMPORT)
      'apps/operations/src/lib/server-settings.ts',
      'apps/operations/src/lib/server/staff-session.ts',
      // FIX-SEC-005 Part 2: the same two server modules of the management backend-for-frontend
      'apps/management/src/lib/server-settings.ts',
      'apps/management/src/lib/server/staff-session.ts',
      'apps/management/src/lib/sign-in-provider.ts',
      'apps/management/src/lib/public-config.ts',
      'apps/management/src/lib/settings.ts',
    ]),
  }),
  // FIX-COM-006 Part 2 (ADR-0021 SC-1, plan P2-D1): the Stripe server SDK, imported only by the
  // client module of the payments adapter package; the one web-client module that names the vendor
  // is the homeowner app's payment entry port (FIX-HO-013 D-6, hand-off H-2), its composition module
  Object.freeze({
    vendor: 'stripe',
    modulePrefix: 'stripe',
    adapterModule: 'platform/payments-stripe/src/transport.ts',
    allowedModules: Object.freeze(['apps/homeowner/src/lib/payment/entry.ts']),
  }),
]);

export function vendorSdkSingleModuleRule(
  scan: ScanResult,
  governed: readonly GovernedVendorSdk[] = GOVERNED_VENDOR_SDKS,
): Violation[] {
  const found: Violation[] = [];
  for (const entry of governed) {
    for (const edge of scan.edges) {
      const { specifier } = edge.ref;
      if (!specifier.startsWith(entry.modulePrefix)) continue;
      if (edge.file.path === entry.adapterModule) continue;
      found.push(
        violation(
          'ARCH_VENDOR_SDK_SINGLE_MODULE',
          `imports the ${entry.vendor} SDK outside its one adapter module ${entry.adapterModule}`,
          { path: edge.file.path, line: edge.ref.line, specifier },
        ),
      );
    }
    // anywhere in a line, inside identifiers too (`createStytchSignInProvider`, `STYTCH_ENV`, a
    // vendor cookie name): review finding E
    const name = new RegExp(entry.vendor, 'i');
    for (const file of scan.files) {
      if (!file.pkg.webClient || !file.path.startsWith(`${file.pkg.dir}/src/`)) continue;
      if (entry.allowedModules.includes(file.path) || isTestFile(file.path)) continue;
      const lines = readFileSync(file.absolute, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (!name.test(line)) return;
        found.push(
          violation(
            'ARCH_VENDOR_SDK_SINGLE_MODULE',
            `names the vendor ${entry.vendor} outside the web client's composition and configuration modules; screens see the sign-in port only`,
            { path: file.path, line: index + 1 },
          ),
        );
      });
    }
  }
  return found.sort((a, b) =>
    compareStrings(
      `${a.path ?? ''}:${String(a.line ?? 0)}`,
      `${b.path ?? ''}:${String(b.line ?? 0)}`,
    ),
  );
}
