import { describe, expect, test } from 'vitest';

import { ARCH_CODES, formatViolation, violation } from './violation.js';

describe('violations', () => {
  test('the stable codes are the approved set of FIX-REPO-005 plus the FIX-DATA-003, FIX-SEC-001, FIX-API-001, FIX-RISK-001, FIX-ID-002, FIX-RISK-002, FIX-ID-005, FIX-HO-001 and FIX-COM-001 rules', () => {
    expect([...ARCH_CODES]).toEqual([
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
    ]);
  });

  test('undefined location fields are omitted, never written as undefined', () => {
    expect(violation('ARCH_SCAN_FAILED', 'm', { path: undefined, line: undefined })).toEqual({
      code: 'ARCH_SCAN_FAILED',
      message: 'm',
    });
    expect(violation('ARCH_SCAN_FAILED', 'm', { path: 'a.ts', line: 3, specifier: 'x' })).toEqual({
      code: 'ARCH_SCAN_FAILED',
      message: 'm',
      path: 'a.ts',
      line: 3,
      specifier: 'x',
    });
  });

  test('formatting names the code, location and specifier on one line', () => {
    expect(formatViolation(violation('ARCH_DOMAIN_CYCLE', 'cycle'))).toBe(
      'ARCH_DOMAIN_CYCLE: cycle',
    );
    expect(formatViolation(violation('ARCH_WORKSPACE_INVALID', 'm', { path: 'p.json' }))).toBe(
      'ARCH_WORKSPACE_INVALID [p.json]: m',
    );
    expect(
      formatViolation(
        violation('ARCH_DOMAIN_INTERNAL_IMPORT', 'm', { path: 'a.ts', line: 7, specifier: '@x/y' }),
      ),
    ).toBe('ARCH_DOMAIN_INTERNAL_IMPORT [a.ts:7] "@x/y": m');
  });
});
