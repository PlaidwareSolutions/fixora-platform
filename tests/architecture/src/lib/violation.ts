/**
 * Stable machine-readable codes of the architecture suite (FIX-REPO-005; `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`
 * by FIX-DATA-003; the three browser rules by FIX-SEC-001; `ARCH_APP_EXTERNAL_IMPORT` by
 * FIX-API-001; `ARCH_POLICY_BACKDOOR_WRITE` by FIX-RISK-001; the five ADR-0011 rules
 * `ARCH_DOMAIN_CROSS_IMPORT`, `ARCH_FACADE_TRANSACTION`, `ARCH_FACADE_ROLE_KEY`,
 * `ARCH_DOMAIN_APPLICATION_IMPORT` and `ARCH_ROUTE_SINGLE_APPLICATION` by FIX-ID-002;
 * `ARCH_POLICY_PURITY`, `ARCH_POLICY_VERSION_WRITE_IMPORT` and `ARCH_POLICY_DEFINITION_SNAPSHOT`
 * by FIX-RISK-002; `ARCH_ROLE_LITERAL_COMPARISON` by FIX-ID-005; `ARCH_MONEY_COLUMN_TYPE`,
 * `ARCH_MONEY_NUMBER_FIELD` and `ARCH_MONEY_FLOAT_ARITHMETIC` by FIX-COM-001, ADR-0018 M-15;
 * `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY` by FIX-FUL-009, moved from `@fixora/api`; `ARCH_PROJECTION_IMPORT` by FIX-HOME-008, ADR-0011 R2). CI
 * and humans act on the code; the message explains the rule and names its source.
 */
export const ARCH_CODES = Object.freeze([
  'ARCH_DOMAIN_INTERNAL_IMPORT',
  'ARCH_DOMAIN_CYCLE',
  'ARCH_DOMAIN_EXTERNAL_IMPORT',
  'ARCH_APP_EXTERNAL_IMPORT',
  'ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE',
  'ARCH_FOUNDATION_DOMAIN_IMPORT',
  'ARCH_CLIENT_DATABASE_IMPORT',
  'ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE',
  'ARCH_BROWSER_SERVER_IMPORT',
  'ARCH_BROWSER_ENV_READ',
  'ARCH_CLIENT_BUILD_TIME_ENV',
  'ARCH_POLICY_BACKDOOR_WRITE',
  'ARCH_DOMAIN_CROSS_IMPORT',
  'ARCH_FACADE_TRANSACTION',
  'ARCH_FACADE_ROLE_KEY',
  'ARCH_DOMAIN_APPLICATION_IMPORT',
  'ARCH_ROUTE_SINGLE_APPLICATION',
  'ARCH_POLICY_PURITY',
  'ARCH_POLICY_VERSION_WRITE_IMPORT',
  'ARCH_POLICY_DEFINITION_SNAPSHOT',
  'ARCH_VENDOR_SDK_SINGLE_MODULE',
  'ARCH_DEPLOYABLE_TESTING_IMPORT',
  'ARCH_DOMAIN_TESTING_IMPORT',
  'ARCH_BULLMQ_IMPORT',
  'ARCH_ROLE_LITERAL_COMPARISON',
  'ARCH_MONEY_COLUMN_TYPE',
  'ARCH_MONEY_NUMBER_FIELD',
  'ARCH_MONEY_FLOAT_ARITHMETIC',
  'ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY',
  'ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL',
  'ARCH_INTEGRATIONS_PORT_VENDOR_NEUTRAL',
  'ARCH_RAW_NETWORK_IMPORT',
  'ARCH_PROJECTION_IMPORT',
  'ARCH_WORKSPACE_INVALID',
  'ARCH_SCAN_FAILED',
] as const);

export type ArchCode = (typeof ARCH_CODES)[number];

export interface Violation {
  readonly code: ArchCode;
  readonly message: string;
  /** Repository-relative path of the offending file or manifest. */
  readonly path?: string;
  readonly line?: number;
  /** The module specifier as written in the source. */
  readonly specifier?: string;
}

export interface Location {
  readonly path?: string | undefined;
  readonly line?: number | undefined;
  readonly specifier?: string | undefined;
}

export function violation(code: ArchCode, message: string, location: Location = {}): Violation {
  const result: {
    code: ArchCode;
    message: string;
    path?: string;
    line?: number;
    specifier?: string;
  } = { code, message };
  if (location.path !== undefined) result.path = location.path;
  if (location.line !== undefined) result.line = location.line;
  if (location.specifier !== undefined) result.specifier = location.specifier;
  return result;
}

/** One line per violation: `CODE [path:line] "specifier": message`. */
export function formatViolation(item: Violation): string {
  let where = '';
  if (item.path !== undefined) {
    where = item.line === undefined ? ` [${item.path}]` : ` [${item.path}:${String(item.line)}]`;
  }
  const what = item.specifier === undefined ? '' : ` ${JSON.stringify(item.specifier)}`;
  return `${item.code}${where}${what}: ${item.message}`;
}
