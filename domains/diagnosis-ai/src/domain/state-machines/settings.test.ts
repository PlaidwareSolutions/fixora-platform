import { describe, expect, test } from 'vitest';

import {
  governanceWithMediaLimits,
  mediaLimitsFromValues,
  placeholderGovernance,
} from './settings.js';

const decided = {
  allowedContentTypes: 'image/jpeg, image/png,video/mp4',
  maxSizeBytes: 524_288_000,
  maxAssetsPerCase: 13,
  maxDurationSeconds: 60,
};

describe('mediaLimitsFromValues (OD-W2-02, decided 2026-11-08)', () => {
  test('all four absent is the null placeholder', () => {
    expect(
      mediaLimitsFromValues({
        allowedContentTypes: undefined,
        maxSizeBytes: undefined,
        maxAssetsPerCase: undefined,
        maxDurationSeconds: undefined,
      }),
    ).toBeNull();
  });

  test('all four present become the frozen limits, the type list trimmed', () => {
    const limits = mediaLimitsFromValues(decided);
    expect(limits).toEqual({
      allowedContentTypes: ['image/jpeg', 'image/png', 'video/mp4'],
      maxSizeBytes: 524_288_000,
      maxAssetsPerCase: 13,
      maxDurationSeconds: 60,
    });
    expect(Object.isFrozen(limits)).toBe(true);
    expect(Object.isFrozen(limits?.allowedContentTypes)).toBe(true);
  });

  test.each([
    ['one missing', { ...decided, maxDurationSeconds: undefined }],
    ['an empty entry', { ...decided, allowedContentTypes: 'image/jpeg,,video/mp4' }],
    ['an upper-case type', { ...decided, allowedContentTypes: 'IMAGE/JPEG' }],
    ['no subtype', { ...decided, allowedContentTypes: 'image' }],
    ['a repeated type', { ...decided, allowedContentTypes: 'image/jpeg,image/jpeg' }],
    ['a zero size', { ...decided, maxSizeBytes: 0 }],
    ['a fractional count', { ...decided, maxAssetsPerCase: 1.5 }],
    ['a zero duration', { ...decided, maxDurationSeconds: 0 }],
  ])('refuses %s with a TypeError', (_name, values) => {
    expect(() => mediaLimitsFromValues(values)).toThrow(TypeError);
  });
});

describe('governanceWithMediaLimits', () => {
  test('sets the limits and leaves every other value the placeholder', () => {
    const limits = mediaLimitsFromValues(decided);
    const governance = governanceWithMediaLimits(limits);
    expect(governance.mediaLimits).toBe(limits);
    expect(governance.settings).toEqual(placeholderGovernance().settings);
    expect(governanceWithMediaLimits(null).mediaLimits).toBeNull();
  });
});
