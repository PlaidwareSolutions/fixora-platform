import type { ScanResult } from '../scan.js';
import type { ArchCode, Violation } from '../violation.js';
import { appExternalImportRule } from './app-external-import.js';
import { browserEnvReadRule, clientBuildTimeEnvRule } from './browser-env.js';
import { browserServerImportRule } from './browser-server-import.js';
import { clientDatabaseImportRule } from './client-database-import.js';
import { domainCycleRule } from './domain-cycle.js';
import { domainExternalImportRule } from './domain-external-import.js';
import { domainForeignSchemaReferenceRule } from './domain-foreign-schema-reference.js';
import { domainInternalImportRule } from './domain-internal-import.js';
import { foundationDomainImportRule } from './foundation-domain-import.js';
import { policyBackdoorWriteRule } from './policy-backdoor-write.js';
import { relativeImportEscapesPackageRule } from './relative-import-escapes-package.js';

export interface ArchitectureRule {
  readonly code: ArchCode;
  readonly title: string;
  readonly run: (scan: ScanResult) => Violation[];
}

/** The import-level rules, in reporting order. `ARCH_WORKSPACE_INVALID` runs separately (validator bridge). */
export const RULES: readonly ArchitectureRule[] = Object.freeze([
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
    code: 'ARCH_APP_EXTERNAL_IMPORT',
    title: "no third-party module in a Node.js deployable's source",
    run: appExternalImportRule,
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
  {
    code: 'ARCH_POLICY_BACKDOOR_WRITE',
    title: 'no migration, seed or script writes a risk policy table (ADR-0010 PE-21)',
    run: policyBackdoorWriteRule,
  },
]);

export function runRules(scan: ScanResult): Violation[] {
  return RULES.flatMap((rule) => rule.run(scan));
}
