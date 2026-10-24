import type { ScanResult } from '../scan.js';
import type { ArchCode, Violation } from '../violation.js';
import { browserEnvReadRule, clientBuildTimeEnvRule } from './browser-env.js';
import { browserServerImportRule } from './browser-server-import.js';
import { clientDatabaseImportRule } from './client-database-import.js';
import { domainCycleRule } from './domain-cycle.js';
import { domainExternalImportRule } from './domain-external-import.js';
import { domainForeignSchemaReferenceRule } from './domain-foreign-schema-reference.js';
import { domainInternalImportRule } from './domain-internal-import.js';
import { foundationDomainImportRule } from './foundation-domain-import.js';
import { relativeImportEscapesPackageRule } from './relative-import-escapes-package.js';
import { providerSdkOutsideAdapterRule } from './provider-sdk-outside-adapter.js';
import { providerAdapterExposedRule } from './provider-adapter-exposed.js';
import { scopedExternalImportRule } from './scoped-external-import.js';
import { testingEntryInRuntimeRule } from './testing-entry-in-runtime.js';

export interface ArchitectureRule {
  readonly code: ArchCode;
  readonly title: string;
  readonly run: (scan: ScanResult) => Violation[];
}

/**
 * The import-level rules, in reporting order. `ARCH_WORKSPACE_INVALID` (validator bridge) and
 * `ARCH_EVENT_CONTRACTS_INVALID` (event contract checker bridge, `./event-contracts.js`) run
 * separately because they invoke command-line checkers instead of reading the scan.
 */
export const RULES: readonly ArchitectureRule[] = Object.freeze([
  {
    code: 'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER',
    title: 'SDKs occur only in exact registered files',
    run: providerSdkOutsideAdapterRule,
  },
  {
    code: 'ARCH_SCOPED_EXTERNAL_IMPORT',
    title: 'selected runtime roots classify every external import',
    run: scopedExternalImportRule,
  },
  {
    code: 'ARCH_PROVIDER_ADAPTER_EXPOSED',
    title: 'safe exports never expose concrete adapters',
    run: providerAdapterExposedRule,
  },
  {
    code: 'ARCH_TESTING_ENTRY_IN_RUNTIME',
    title: 'runtime code never reaches testing-only identities',
    run: testingEntryInRuntimeRule,
  },
  {
    code: 'ARCH_DOMAIN_INTERNAL_IMPORT',
    title: 'no domain internal is imported from outside its owner',
    run: domainInternalImportRule,
  },
  {
    code: 'ARCH_DOMAIN_CYCLE',
    title: 'no circular dependency between domains',
    run: domainCycleRule,
  },
  {
    code: 'ARCH_DOMAIN_EXTERNAL_IMPORT',
    title: 'no third-party module in domain source',
    run: domainExternalImportRule,
  },
  {
    code: 'ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE',
    title: 'no literal foreign-schema SQL reference in domain source',
    run: domainForeignSchemaReferenceRule,
  },
  {
    code: 'ARCH_FOUNDATION_DOMAIN_IMPORT',
    title: 'platform and shared packages import no domain',
    run: foundationDomainImportRule,
  },
  {
    code: 'ARCH_CLIENT_DATABASE_IMPORT',
    title: 'web clients import no database package',
    run: clientDatabaseImportRule,
  },
  {
    code: 'ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE',
    title: 'no relative import leaves its package',
    run: relativeImportEscapesPackageRule,
  },
  {
    code: 'ARCH_BROWSER_SERVER_IMPORT',
    title: 'no browser-bound module of a web client imports server-only code',
    run: browserServerImportRule,
  },
  {
    code: 'ARCH_BROWSER_ENV_READ',
    title: 'no browser-bound module of a web client reads process.env',
    run: browserEnvReadRule,
  },
  {
    code: 'ARCH_CLIENT_BUILD_TIME_ENV',
    title: 'no web client relies on build-time environment substitution',
    run: clientBuildTimeEnvRule,
  },
]);

export function runRules(scan: ScanResult): Violation[] {
  return RULES.flatMap((rule) => rule.run(scan));
}
