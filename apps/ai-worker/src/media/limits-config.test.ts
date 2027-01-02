import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { governanceWithMediaLimits } from '@fixora/domain-diagnosis-ai/application';
import { diagnosisMediaSection, governanceFor, mediaLimitsFromConfig } from './limits-config.js';

const RUNTIME = {
  APP_ENV: 'staging',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-ai-worker',
  SERVICE_VERSION: 'test',
};
const DECIDED = {
  DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: 'image/jpeg,image/png,image/heic,video/mp4',
  DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '524288000',
  DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '13',
  DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: '60',
};

const load = (extra: Record<string, string>) =>
  loadServerConfig({ source: { ...RUNTIME, ...extra }, sections: [diagnosisMediaSection] }).config
    .diagnosisMedia;

describe('the ai-worker media limits (OD-W2-02, FIX-VS-002 F-1)', () => {
  test('absent: null, so the admission keeps refusing', () => {
    expect(mediaLimitsFromConfig(load({}))).toBeNull();
  });

  test('valid: the same limits the API builds from the same values', () => {
    expect(mediaLimitsFromConfig(load(DECIDED))).toEqual({
      allowedContentTypes: ['image/jpeg', 'image/png', 'image/heic', 'video/mp4'],
      maxSizeBytes: 524288000,
      maxAssetsPerCase: 13,
      maxDurationSeconds: 60,
    });
  });

  test('every key is optional, an integer of at least 1, and not secret', () => {
    for (const field of Object.values(diagnosisMediaSection.fields)) {
      expect(field.spec.presence).toBe('optional');
      expect(field.spec.secret).toBe(false);
    }
  });

  test.each([
    ['DIAGNOSIS_MEDIA_MAX_SIZE_BYTES', '0'],
    ['DIAGNOSIS_MEDIA_MAX_SIZE_BYTES', '500MB'],
    ['DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE', '-1'],
    ['DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS', '1.5'],
    ['DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES', '  '],
  ])('refuses %s=%s at configuration load, naming the key', (key, value) => {
    expect(() => load({ ...DECIDED, [key]: value })).toThrow(new RegExp(key));
  });

  const TYPES = 'DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES';
  test.each([
    [
      'a partial set',
      { DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '1000' },
      'CONFIG_MISSING',
      [TYPES, 'DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE', 'DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS'],
    ],
    ['a malformed type', { ...DECIDED, [TYPES]: 'Image/JPEG' }, 'CONFIG_INVALID', [TYPES]],
    ['a repeated type', { ...DECIDED, [TYPES]: 'a/b,a/b' }, 'CONFIG_INVALID', [TYPES]],
  ])('refuses %s: a finding per key, and no value', (_name, extra, code, keys) => {
    let thrown: unknown;
    try {
      mediaLimitsFromConfig(load(extra));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConfigError);
    const error = thrown as ConfigError;
    expect(error.findings.map((f) => [f.code, f.section, f.key, f.owner])).toEqual(
      keys.map((key) => [code, 'diagnosisMedia', key, 'FIX-VS-002']),
    );
    expect(error.message).not.toMatch(/Image|1000|a\/b/);
  });
});

describe('the governance the media jobs compose (bootstrap precedence, FIX-VS-002 F-1)', () => {
  test('an explicit governance wins over the configured limits', () => {
    const explicit = governanceWithMediaLimits(null);
    expect(governanceFor(explicit, mediaLimitsFromConfig(load(DECIDED)))).toBe(explicit);
  });

  test('without one, the configured limits arrive; unset keys leave null', () => {
    const limits = mediaLimitsFromConfig(load(DECIDED));
    expect(governanceFor(undefined, limits).mediaLimits).toBe(limits);
    expect(governanceFor(undefined, mediaLimitsFromConfig(load({}))).mediaLimits).toBeNull();
  });
});
