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
      'AUTHORIZATION_ERRORS',
      'AUTH_AUTHORIZER_UNAVAILABLE',
      'AUTH_CREDENTIAL_EXPIRED',
      'AUTH_CREDENTIAL_INVALID',
      'AUTH_ERRORS',
      'AUTH_FORBIDDEN',
      'AUTH_PROVIDER_UNAVAILABLE',
      'AUTH_REQUIRED',
      'BearerCredential',
      'DENY_ALL_AUTHORIZER',
      'MAX_AUTHORIZATION_HEADER_LENGTH',
      'MAX_PERMISSION_KEY_LENGTH',
      'MAX_PROVIDER_NAME_LENGTH',
      'MAX_RESOURCE_ID_LENGTH',
      'MAX_RESOURCE_TYPE_LENGTH',
      'MAX_SUBJECT_LENGTH',
      'authenticate',
      'authenticatedPrincipal',
      'authorize',
      'definePermission',
      'isAuthIdentity',
      'isAuthenticatedPrincipal',
      'isAuthenticationVerdict',
      'isAuthorizationDecision',
      'isAuthorizationPurpose',
      'isPermissionDefinition',
      'isPrincipal',
      'parseAuthorizationHeader',
      'requireAuthenticated',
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

  test('declares exactly the two entry points', () => {
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual([
      '.',
      './testing',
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
