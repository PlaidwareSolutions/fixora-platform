import { describe, expect, test } from 'vitest';

import { derivedAssetId, mediaJobOperationId, transcriptId } from './derived-media.js';
import { isUuid } from './checks.js';
import {
  MEDIA_FAILURE_CODES,
  MEDIA_JOB_STEPS,
  MEDIA_REJECTION_CODES,
  isMediaRejectionCode,
} from './vocabulary.js';

const A = '3b1f6c9e-2d4a-4e8b-9f61-7a0c5d3e2b14';
const B = '4c2a7d0f-3e5b-4f9c-8a72-8b1d6e4f3c25';

describe('FIX-DIAG-006 derived media identities (plan D-7)', () => {
  test('an id is a function of the source, the step and the index, and is a lower-case uuid', () => {
    expect(derivedAssetId(A, 'frames', 0)).toBe(derivedAssetId(A, 'frames', 0));
    expect(isUuid(derivedAssetId(A, 'frames', 0))).toBe(true);
    const ids = new Set([
      derivedAssetId(A, 'frames', 0),
      derivedAssetId(A, 'frames', 1),
      derivedAssetId(A, 'audio', 0),
      derivedAssetId(B, 'frames', 0),
      transcriptId(A),
      mediaJobOperationId(A, 'ExtractFrames'),
      mediaJobOperationId(A, 'ExtractAudio'),
    ]);
    expect(ids.size).toBe(7);
  });

  test('a bad source, step or index is a TypeError naming the rule, never the value', () => {
    expect(() => derivedAssetId('nope', 'frames', 0)).toThrow(TypeError);
    expect(() => derivedAssetId(A, 'processed' as never, 0)).toThrow(/unknown step/);
    expect(() => derivedAssetId(A, 'frames', -1)).toThrow(TypeError);
    expect(() => derivedAssetId(A, 'frames', 1.5)).toThrow(TypeError);
    expect(() => transcriptId('nope')).toThrow(TypeError);
    expect(() => mediaJobOperationId(A, 'bad step!')).toThrow(TypeError);
  });
});

describe('FIX-DIAG-006 media job vocabulary (plan D-5)', () => {
  test('every failure code is a closed upper-case token, one per step, and rejection codes are closed', () => {
    expect(Object.keys(MEDIA_FAILURE_CODES).sort()).toEqual([...MEDIA_JOB_STEPS].sort());
    for (const code of [...Object.values(MEDIA_FAILURE_CODES), ...MEDIA_REJECTION_CODES]) {
      expect(code).toMatch(/^[A-Z][A-Z0-9_]{0,63}$/);
    }
    expect(isMediaRejectionCode('MEDIA_CORRUPT')).toBe(true);
    expect(isMediaRejectionCode('TRANSCRIPTION_FAILED')).toBe(false);
  });
});
