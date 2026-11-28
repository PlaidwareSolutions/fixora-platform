import type { ScanResult } from '../scan.js';
import type { ArchCode, Violation } from '../violation.js';
import { appExternalImportRule } from './app-external-import.js';
import { bullmqImportRule } from './bullmq-import.js';
import { browserEnvReadRule, clientBuildTimeEnvRule } from './browser-env.js';
import { browserServerImportRule } from './browser-server-import.js';
import { clientDatabaseImportRule } from './client-database-import.js';
import {
  domainApplicationImportRule,
  routeSingleApplicationRule,
} from './domain-application-import.js';
import { domainCrossImportRule } from './domain-cross-import.js';
import { domainCycleRule } from './domain-cycle.js';
import { domainExternalImportRule } from './domain-external-import.js';
import { domainForeignSchemaReferenceRule } from './domain-foreign-schema-reference.js';
import { domainInternalImportRule } from './domain-internal-import.js';
import { facadeRoleKeyRule, facadeTransactionRule } from './facade.js';
import { foundationDomainImportRule } from './foundation-domain-import.js';
import { fulfillmentEligibilityAssemblyRule } from './fulfillment-eligibility-assembly.js';
import { moneyColumnTypeRule } from './money-column-type.js';
import { moneyFloatArithmeticRule, moneyNumberFieldRule } from './money-typescript.js';
import { deployableTestingImportRule } from './deployable-testing-import.js';
import { domainTestingImportRule } from './domain-testing-import.js';
import { policyBackdoorWriteRule } from './policy-backdoor-write.js';
import { vendorSdkSingleModuleRule } from './vendor-sdk.js';
import { paymentsVendorNeutralRule } from './payments-vendor.js';
import { integrationsVendorNeutralRule, rawNetworkImportRule } from './integrations.js';
import { policyDefinitionSnapshotRule } from './policy-definition-snapshot.js';
import { policyPurityRule } from './policy-purity.js';
import { policyVersionWriteImportRule } from './policy-version-write-import.js';
import { projectionImportRule } from './projection-import.js';
import { relativeImportEscapesPackageRule } from './relative-import-escapes-package.js';
import { roleLiteralComparisonRule } from './role-literal-comparison.js';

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
    code: 'ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY',
    title:
      "Fulfillment's cross-domain eligibility is assembled once and both deployables compose the same, byte-identical wiring",
    run: (scan) => fulfillmentEligibilityAssemblyRule(scan),
  },
  {
    code: 'ARCH_VENDOR_SDK_SINGLE_MODULE',
    title:
      'a vendor SDK is imported by its one adapter module and named by one web-client composition module (FIX-HO-001 D16)',
    run: vendorSdkSingleModuleRule,
  },
  {
    code: 'ARCH_DEPLOYABLE_TESTING_IMPORT',
    title: 'no deployable source imports a @fixora testing entry (FIX-HO-001 D16, AC-17)',
    run: deployableTestingImportRule,
  },
  {
    code: 'ARCH_DOMAIN_TESTING_IMPORT',
    title:
      'no shipped domain module imports a /testing entry or a *.test-support module (FIX-COM-006)',
    run: domainTestingImportRule,
  },
  {
    code: 'ARCH_POLICY_BACKDOOR_WRITE',
    title: 'no migration, seed or script writes a risk policy table (ADR-0010 PE-21)',
    run: policyBackdoorWriteRule,
  },
  {
    code: 'ARCH_DOMAIN_CROSS_IMPORT',
    title: 'no domain imports another domain, public entry points included (ADR-0011 S2)',
    run: domainCrossImportRule,
  },
  {
    code: 'ARCH_FACADE_TRANSACTION',
    title: 'no facade takes or joins a Transaction (ADR-0011 T2)',
    run: facadeTransactionRule,
  },
  {
    code: 'ARCH_FACADE_ROLE_KEY',
    title: 'no facade names a role or household-role key (ADR-0012 R10)',
    run: facadeRoleKeyRule,
  },
  {
    code: 'ARCH_DOMAIN_APPLICATION_IMPORT',
    title: "a domain's application entry is imported only from a deployable's src/",
    run: domainApplicationImportRule,
  },
  {
    code: 'ARCH_ROUTE_SINGLE_APPLICATION',
    title: "no deployable module imports two domains' application entries (ADR-0011 T1)",
    run: routeSingleApplicationRule,
  },
  {
    code: 'ARCH_POLICY_PURITY',
    title:
      'a code policy module reads no clock, randomness, crypto, timer or process and imports only the policy and shared-types packages and its siblings (ADR-0010 PE-23)',
    run: policyPurityRule,
  },
  {
    code: 'ARCH_POLICY_VERSION_WRITE_IMPORT',
    title:
      'only the lifecycle command modules import the policy-version write repository (ADR-0010 PE-12)',
    run: policyVersionWriteImportRule,
  },
  {
    code: 'ARCH_POLICY_DEFINITION_SNAPSHOT',
    title:
      'the committed policy-definition snapshot and context schemas equal the code definitions (ADR-0010 PE-17, PE-25)',
    run: policyDefinitionSnapshotRule,
  },
  {
    code: 'ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL',
    title:
      'the payments port package imports no third-party module; a payment vendor SDK belongs only in its adapter (FIX-COM-006)',
    run: paymentsVendorNeutralRule,
  },
  {
    code: 'ARCH_INTEGRATIONS_PORT_VENDOR_NEUTRAL',
    title:
      'the integrations port package imports no third-party module; a partner SDK belongs only in its adapter (FIX-ECO-006)',
    run: integrationsVendorNeutralRule,
  },
  {
    code: 'ARCH_RAW_NETWORK_IMPORT',
    title:
      'no domain imports a network built-in, and in platform/integrations only the requester and the system resolver do (FIX-ECO-006)',
    run: rawNetworkImportRule,
  },
  {
    code: 'ARCH_PROJECTION_IMPORT',
    title:
      'no command or domain module imports a read-model projection under src/infrastructure/projections/ (ADR-0011 R2)',
    run: projectionImportRule,
  },
  {
    code: 'ARCH_BULLMQ_IMPORT',
    title: 'bullmq is imported only under platform/queues (FIX-ID-004 AC-10)',
    run: bullmqImportRule,
  },
  {
    code: 'ARCH_MONEY_COLUMN_TYPE',
    title:
      'every *_minor column is bigint NOT NULL in a table with both currency checks, and no money column is a float, numeric, integer or money type (ADR-0018 M-15)',
    run: moneyColumnTypeRule,
  },
  {
    code: 'ARCH_MONEY_NUMBER_FIELD',
    title:
      'no property, parameter or variable named for money (amount, price, fee, *Minor, *_minor) is annotated number (ADR-0018 M-15)',
    run: (scan) => moneyNumberFieldRule(scan),
  },
  {
    code: 'ARCH_MONEY_FLOAT_ARITHMETIC',
    title:
      'outside packages/money no parseFloat, toFixed, Math.round/floor/ceil or division is applied to a *_minor value (ADR-0018 M-15)',
    run: (scan) => moneyFloatArithmeticRule(scan),
  },
  {
    code: 'ARCH_ROLE_LITERAL_COMPARISON',
    title:
      'outside domains/customer-identity no module compares a role or household-role member with a string literal (ADR-0012 R10)',
    run: roleLiteralComparisonRule,
  },
]);

export function runRules(scan: ScanResult): Violation[] {
  return RULES.flatMap((rule) => rule.run(scan));
}
