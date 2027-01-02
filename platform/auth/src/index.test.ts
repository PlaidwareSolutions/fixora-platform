import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isRecord } from '@fixora/shared-types';
import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import * as testing from './testing.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(readFileSync(resolve(packageRoot, file), 'utf8'));
  if (!isRecord(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed;
};

describe('the entry points', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'ANONYMOUS',
      'AUTHENTICATOR_FACTORS',
      'AUTHORIZATION_ERRORS',
      'AUTH_AUTHORIZER_UNAVAILABLE',
      'AUTH_CREDENTIAL_EXPIRED',
      'AUTH_CREDENTIAL_INVALID',
      'AUTH_ERRORS',
      'AUTH_FACTORS',
      'AUTH_FORBIDDEN',
      'AUTH_MULTI_FACTOR_REQUIRED',
      'AUTH_PROVIDER_UNAVAILABLE',
      'AUTH_RECENT_SIGN_IN_REQUIRED',
      'AUTH_REQUIRED',
      'AUTH_SESSION_TOO_OLD',
      'AUTH_SIGN_IN_REPORT_INVALID',
      'BROWSER_SIGN_IN_ALERTS',
      'BROWSER_SIGN_IN_APPS',
      'BROWSER_SIGN_IN_FAILURES',
      'BROWSER_SIGN_IN_STEPS',
      'BearerCredential',
      'CLOCK_SKEW_TOLERANCE_MS',
      'COUNTED_FACTORS',
      'DENY_ALL_AUTHORIZER',
      'MAX_AUTHORIZATION_HEADER_LENGTH',
      'MAX_PERMISSION_KEY_LENGTH',
      'MAX_PROVIDER_NAME_LENGTH',
      'MAX_RESOURCE_ID_LENGTH',
      'MAX_RESOURCE_TYPE_LENGTH',
      'MAX_SUBJECT_LENGTH',
      'RECENT_AUTHENTICATION_WINDOW_MS',
      'SESSION_AGE_RULES',
      'STAFF_SESSION_MAX_AGE_MS',
      'TECHNICIAN_SESSION_MAX_AGE_MS',
      'authenticate',
      'authenticatedPrincipal',
      'authorize',
      'definePermission',
      'enforceStaffGrantStrength',
      'isAuthIdentity',
      'isAuthenticatedPrincipal',
      'isAuthenticationVerdict',
      'isAuthorizationDecision',
      'isAuthorizationPurpose',
      'isPermissionDefinition',
      'isPrincipal',
      'isStaffGrant',
      'parseAuthorizationHeader',
      'readAllowingGrant',
      'readAuthenticationFacts',
      'readBrowserSignInReport',
      'requireAuthenticated',
      'requireMultiFactor',
      'requireRecentAuthentication',
      'requireRecentAuthenticationAt',
      'requireSessionWithin',
      'requireStaffGrantStrength',
    ]);
  });

  test('the testing entry exposes only the two fakes and the port contract cases, and the root entry never does', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'authorizerPortContractCases',
      'createFakeAuthenticationProvider',
      'createFakeAuthorizer',
    ]);
    for (const name of [
      'authorizerPortContractCases',
      'createFakeAuthenticationProvider',
      'createFakeAuthorizer',
    ]) {
      expect(entry).not.toHaveProperty(name);
    }
    expect(Object.values(entry)).not.toContain(testing.createFakeAuthenticationProvider);
    expect(Object.values(entry)).not.toContain(testing.createFakeAuthorizer);
  });
});

describe('the package contract', () => {
  const manifest = readJson('package.json');

  test('declares exactly the three entry points (the staff session layer is FIX-SEC-005)', () => {
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual([
      '.',
      './testing',
      './staff-session',
    ]);
  });

  test('depends at runtime on Fixora workspace packages only: no vendor SDK, no external library', () => {
    const dependencies = isRecord(manifest.dependencies) ? manifest.dependencies : {};
    expect(Object.keys(dependencies).sort()).toEqual([
      '@fixora/platform-errors',
      '@fixora/shared-types',
    ]);
    for (const version of Object.values(dependencies)) expect(version).toBe('workspace:*');
  });

  test('extends the Node.js preset, the evidence the architecture suite uses to keep it out of browser bundles', () => {
    expect(readJson('tsconfig.json').extends).toBe('@fixora/tsconfig/node.json');
  });
});
