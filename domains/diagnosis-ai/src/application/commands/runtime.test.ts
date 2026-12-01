import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { DIAGNOSIS_PERMISSIONS, readBody } from './runtime.js';
import {
  assertReleaseMediaLimits,
  assertMediaLimits,
  placeholderGovernance,
} from '../../domain/state-machines/settings.js';

const migration = (file: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../../../../../platform/database/migrations/${file}`, import.meta.url)),
    'utf8',
  );
// 0024 seeds the case and review permissions; 0106 the four AI version and rollout permissions
// (FIX-DIAG-011 D-13, platform_admin only)
const MIGRATION =
  migration('0024_identity-diagnosis-permissions.sql') +
  migration('0115_identity-ai-rollout-permissions.sql');

describe('the permission table (AC-13 pattern)', () => {
  test('every declaration equals its identity.permissions row, key and resource type', () => {
    for (const declared of DIAGNOSIS_PERMISSIONS) {
      const type = declared.resourceType === null ? 'NULL' : `'${declared.resourceType}'`;
      expect(MIGRATION, declared.permission.key).toContain(
        `('${declared.permission.key}', ${type}, false)`,
      );
    }
    expect(DIAGNOSIS_PERMISSIONS).toHaveLength(11);
  });
});

describe('governed media limits (OD-W2-02)', () => {
  test('the placeholder is null and is refused for release', () => {
    expect(placeholderGovernance().mediaLimits).toBeNull();
    expect(() => {
      assertReleaseMediaLimits(null);
    }).toThrow(/not for release/);
    expect(() => {
      assertMediaLimits(
        { allowedContentTypes: [], maxSizeBytes: 1, maxAssetsPerCase: 1, maxDurationSeconds: null },
        't',
      );
    }).toThrow(TypeError);
  });
});

describe('closed bodies', () => {
  test('refuse a non-object and an unknown key without naming the key', () => {
    expect(() => readBody('x', ['a'])).toThrow();
    try {
      readBody({ secret_key: 1 }, ['a']);
    } catch (error) {
      expect(JSON.stringify((error as { details?: unknown }).details)).not.toContain('secret_key');
    }
  });
});
