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

describe('the package contract', () => {
  test('the root entry exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'MAX_POLICY_NAME_LENGTH',
      'MAX_POLICY_SNAPSHOT_BYTES',
      'PARAMETER_KINDS',
      'POLICY_BASIS_NO_ACTIVE_VERSION',
      'POLICY_BLOCKED',
      'POLICY_ERRORS',
      'POLICY_OUTCOMES',
      'POLICY_REVIEW_REQUIRED',
      'POLICY_SOURCE_UNAVAILABLE',
      'POLICY_UNRESOLVED',
      'assertPolicyAllows',
      'definePolicy',
      'evaluatePolicy',
      'isNoActiveVersion',
      'isPolicyDecisionRecord',
      'isPolicyDefinition',
      'isUnresolved',
      'noActiveVersionError',
      'readVersion',
      'undecidedVersionError',
      'undecidedVersionOf',
      'unresolved',
    ]);
  });

  test('the testing entry exposes only the in-memory source and the contract cases, and the root entry never does', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'createInMemoryPolicySource',
      'policySourceContractCases',
    ]);
    expect(Object.values(entry)).not.toContain(testing.createInMemoryPolicySource);
    expect(Object.values(entry)).not.toContain(testing.policySourceContractCases);
  });

  test('the outcome set is exactly allow, deny and review', () => {
    expect(entry.POLICY_OUTCOMES).toEqual(['allow', 'deny', 'review']);
  });

  test('declares two entry points and depends at runtime on Fixora packages only, no database or audit', () => {
    const manifest = readJson('package.json');
    expect(isRecord(manifest.exports) ? Object.keys(manifest.exports) : []).toEqual([
      '.',
      './testing',
    ]);
    const dependencies = isRecord(manifest.dependencies) ? manifest.dependencies : {};
    expect(Object.keys(dependencies).sort()).toEqual([
      '@fixora/platform-errors',
      '@fixora/shared-types',
    ]);
  });

  test('extends the Node.js preset, so the architecture suite keeps it out of browser bundles', () => {
    expect(readJson('tsconfig.json').extends).toBe('@fixora/tsconfig/node.json');
  });
});
