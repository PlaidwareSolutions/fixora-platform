import { describe, expect, it } from 'vitest';

import { allowedFamily, baseType, countAssets, purposeOf, validateAsset } from './limits';
import { isBusy, isFinal, nextState } from './media-state';
import type { MediaEvent, MediaState } from './media-state';

/** Limits are test data; the real ones are OD-W2-02 and come from the server. */
const LIMITS = {
  allowed_content_types: ['video/webm', 'image/jpeg', 'audio/webm'],
  max_size_bytes: 1000,
  max_assets_per_case: 2,
  max_duration_seconds: null,
};

describe('validateAsset against the limits the server returned (AC-04)', () => {
  it('accepts an allowed type within the size and count, and answers the bare type', () => {
    expect(validateAsset({ type: 'video/webm;codecs=vp9', size: 1000 }, 1, LIMITS)).toEqual({
      ok: true,
      contentType: 'video/webm',
    });
  });

  it('refuses each limit with its own reason', () => {
    expect(validateAsset({ type: 'video/mp4', size: 10 }, 0, LIMITS)).toEqual({
      ok: false,
      reason: 'type',
    });
    expect(validateAsset({ type: 'video/webm', size: 1001 }, 0, LIMITS)).toEqual({
      ok: false,
      reason: 'size',
    });
    expect(validateAsset({ type: 'video/webm', size: 10 }, 2, LIMITS)).toEqual({
      ok: false,
      reason: 'count',
    });
    expect(validateAsset({ type: 'video/webm', size: 0 }, 0, LIMITS)).toEqual({
      ok: false,
      reason: 'empty',
    });
  });

  it('holds no limit of its own: other limits give other answers', () => {
    const bigger = { ...LIMITS, max_size_bytes: 5000, allowed_content_types: ['video/mp4'] };
    expect(validateAsset({ type: 'video/mp4', size: 4000 }, 0, bigger).ok).toBe(true);
    expect(validateAsset({ type: 'video/webm', size: 4000 }, 0, bigger).ok).toBe(false);
  });

  it('names the purpose by the audio family only and lists a family of the server list', () => {
    expect(purposeOf('audio/webm')).toBe('diagnostic_audio');
    expect(purposeOf('video/webm')).toBe('diagnostic_original');
    expect(purposeOf('image/jpeg')).toBe('diagnostic_original');
    expect(allowedFamily(LIMITS, 'video')).toEqual(['video/webm']);
    expect(baseType(' Video/WebM ; codecs=x')).toBe('video/webm');
  });
});

describe('countAssets counts a file once (FIX-HO-005 D9)', () => {
  const place = (asset_id: string, verified = false, processing_status = 'UPLOADED') => ({
    asset_id,
    verified,
    processing_status,
  });
  const none = new Set<string>();

  it('adds what is on the page to what the case holds; a rejected place is free', () => {
    const media = [place('a', true), place('r', false, 'REJECTED')];
    expect(countAssets(media, [{}, {}], none)).toBe(3);
    // the server already has the name of this one
    expect(countAssets([place('a')], [{ assetId: 'a' }], none)).toBe(1);
    expect(countAssets([place('a')], [{ assetId: 'b' }], none)).toBe(2);
  });

  it('a file whose link answer was lost is the place that nothing else accounts for', () => {
    const lost = { placeUnknown: true };
    expect(countAssets([place('a', true), place('x')], [lost], none)).toBe(2);
    // the case was not read since, or the request made no place
    expect(countAssets([place('a', true)], [lost], none)).toBe(2);
    // one place explains one file only
    expect(countAssets([place('x')], [lost, lost], none)).toBe(2);
    // a file with its own answer, or one never asked for, is not explained by it
    expect(countAssets([place('x')], [{}], none)).toBe(2);
  });

  it('a received file, another file, and a place that belongs to something else explain nothing', () => {
    const lost = { placeUnknown: true };
    expect(countAssets([place('a', true)], [lost], none)).toBe(2);
    expect(countAssets([place('b')], [lost, { assetId: 'b' }], none)).toBe(2);
    expect(countAssets([place('o')], [lost], new Set(['o']))).toBe(2);
    // the place may be that of a removed file whose own link answer was lost
    expect(countAssets([place('x')], [lost], none, 1)).toBe(2);
    expect(countAssets([place('x'), place('y')], [lost], none, 1)).toBe(2);
    expect(countAssets([], [lost], none, 1)).toBe(1);
  });
});

describe('the client media state machine (Client Standard section 16, AC-05)', () => {
  const states: MediaState[] = [
    'SELECTED_OR_CAPTURED',
    'VALIDATING',
    'UPLOAD_AUTHORIZED',
    'UPLOADING',
    'UPLOADED',
    'FAILED',
    'REMOVED',
  ];
  const events: MediaEvent[] = [
    'validate',
    'authorized',
    'start',
    'reauthorize',
    'confirmed',
    'failed',
    'retry',
    'remove',
  ];

  it('moves to UPLOADED only from UPLOADING, on the confirmation', () => {
    const into = states.flatMap((state) =>
      events
        .filter((event) => nextState(state, event) === 'UPLOADED')
        .map((event) => [state, event]),
    );
    expect(into).toEqual([['UPLOADING', 'confirmed']]);
  });

  it('never leaves UPLOADED or REMOVED, and never removes a stored asset', () => {
    for (const event of events) {
      expect(nextState('UPLOADED', event)).toBeUndefined();
      expect(nextState('REMOVED', event)).toBeUndefined();
    }
    expect(isFinal('UPLOADED')).toBe(true);
  });

  it('a failed asset can be tried again or removed, and a retry starts at validation', () => {
    expect(nextState('FAILED', 'retry')).toBe('VALIDATING');
    expect(nextState('FAILED', 'remove')).toBe('REMOVED');
    expect(isBusy('UPLOADING')).toBe(true);
    expect(isBusy('FAILED')).toBe(false);
    expect(isBusy('UPLOADED')).toBe(false);
  });
});
