import { describe, expect, test } from 'vitest';

import {
  governanceWithMediaLimits,
  hasRoomForVideo,
  maxSizeOf,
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
    ['a zero photo size', { ...decided, maxPhotoSizeBytes: 0 }],
    ['a photo above the largest object', { ...decided, maxPhotoSizeBytes: 524_288_001 }],
    [
      'a photo size alone',
      {
        allowedContentTypes: undefined,
        maxSizeBytes: undefined,
        maxAssetsPerCase: undefined,
        maxDurationSeconds: undefined,
        maxPhotoSizeBytes: 1,
      },
    ],
  ])('refuses %s with a TypeError', (_name, values) => {
    expect(() => mediaLimitsFromValues(values)).toThrow(TypeError);
  });
});

describe('the photo size and the video total (OD-W2-02)', () => {
  const MB = 1024 * 1024;
  const limits = mediaLimitsFromValues({ ...decided, maxPhotoSizeBytes: 15 * MB });
  if (limits === null) throw new Error('no limits');

  test('a photo has its own limit, anything else the general one; without it a photo has that too', () => {
    expect(maxSizeOf(limits, 'image/heic')).toBe(15 * MB);
    expect(maxSizeOf(limits, 'video/mp4')).toBe(500 * MB);
    const before = mediaLimitsFromValues(decided);
    expect(before).not.toHaveProperty('maxPhotoSizeBytes');
    expect(before === null ? null : maxSizeOf(before, 'image/heic')).toBe(500 * MB);
  });

  test('all videos of a case share 500 MB, to the last byte; photos take nothing of it', () => {
    const held = [
      { contentType: 'video/mp4', sizeBytes: 200 * MB },
      { contentType: 'video/quicktime', sizeBytes: 100 * MB },
      { contentType: 'image/jpeg', sizeBytes: 15 * MB },
    ];
    expect(hasRoomForVideo(limits, held, 200 * MB)).toBe(true);
    expect(hasRoomForVideo(limits, held, 200 * MB + 1)).toBe(false);
    expect(hasRoomForVideo(limits, [], 500 * MB)).toBe(true);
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
