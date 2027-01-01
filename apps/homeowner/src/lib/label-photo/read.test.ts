import type { ApiFailure, ClientState, CommandOutcome } from '@fixora/api-client';
import type { EquipmentLabelReadResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { LONGEST_SIDE, drawnSize, labelPicture } from './picture';
import { labelOutcome } from './read';

const BOTH = ['model', 'serial'] as const;
const intent = { idempotencyKey: 'k', correlationId: 'c' } as never;
const value = (text: string, confidence: 'CLEAR' | 'UNSURE' = 'CLEAR') => ({
  value: text,
  confidence,
});
const answered = (
  over: Partial<EquipmentLabelReadResponse>,
): CommandOutcome<EquipmentLabelReadResponse> => ({
  ok: true,
  replayed: false,
  intent,
  data: { outcome: 'READ', make: null, model: null, serial_number: null, ...over },
});
const refused = (
  state: ClientState,
  code?: string,
  retryAfterMs?: number,
): CommandOutcome<EquipmentLabelReadResponse> => ({
  ok: false,
  state,
  intent,
  failure: (code === undefined
    ? { kind: 'network', correlationId: 'c' }
    : {
        kind: 'api',
        code,
        status: 500,
        details: {},
        correlationId: 'c',
        retryAfterMs,
      }) as ApiFailure,
});

describe('what a label read means (FIX-HO-023)', () => {
  it('suggests what was read, and marks a value the reader was not sure of', () => {
    expect(
      labelOutcome(
        answered({ model: value('NVC-1'), serial_number: value('SYN1', 'UNSURE') }),
        BOTH,
      ),
    ).toEqual({
      kind: 'read',
      found: {
        model: { value: 'NVC-1', unsure: false },
        serial: { value: 'SYN1', unsure: true },
      },
    });
  });

  it('suggests one number when only one was found, and never a maker nothing can save', () => {
    const outcome = labelOutcome(
      answered({ make: value('Northvale'), model: value('NVC-1') }),
      BOTH,
    );
    expect(outcome).toEqual({
      kind: 'read',
      found: { model: { value: 'NVC-1', unsure: false }, serial: null },
    });
    expect(labelOutcome(answered({ make: value('Northvale') }), BOTH)).toEqual({
      kind: 'problem',
      problem: 'no_numbers',
    });
  });

  it('leaves out a number the form has no field for', () => {
    const both = answered({ model: value('NVC-1'), serial_number: value('SYN1') });
    expect(labelOutcome(both, ['serial'])).toEqual({
      kind: 'read',
      found: { serial: { value: 'SYN1', unsure: false } },
    });
    expect(labelOutcome(answered({ model: value('NVC-1') }), ['serial'])).toEqual({
      kind: 'problem',
      problem: 'no_numbers',
    });
  });

  it.each([
    [answered({ outcome: 'COULD_NOT_READ' }), { kind: 'problem', problem: 'unreadable' }],
    [refused('unavailable', 'DIAGNOSIS_LABEL_READING_NOT_AVAILABLE'), { kind: 'not_available' }],
    [refused('forbidden', 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED'), { kind: 'consent' }],
    [
      refused('validation', 'DIAGNOSIS_LABEL_PHOTO_REFUSED'),
      { kind: 'problem', problem: 'refused_picture' },
    ],
    [refused('unexpected', 'API_BODY_TOO_LARGE'), { kind: 'problem', problem: 'refused_picture' }],
    [
      refused('rate_limited', 'RATE_LIMITED', 90_000),
      { kind: 'problem', problem: 'too_many', retryAfterMs: 90_000 },
    ],
    [
      refused('rate_limited', 'DIAGNOSIS_LABEL_DAY_LIMIT_REACHED'),
      { kind: 'problem', problem: 'day_full' },
    ],
    [refused('unexpected', 'DIAGNOSIS_LABEL_READ_FAILED'), { kind: 'problem', problem: 'failed' }],
    [
      refused('unavailable', 'DIAGNOSIS_LABEL_CHECK_UNAVAILABLE'),
      { kind: 'problem', problem: 'failed' },
    ],
    [refused('offline'), { kind: 'problem', problem: 'offline' }],
    [refused('timeout'), { kind: 'problem', problem: 'failed' }],
    [refused('aborted'), { kind: 'cancelled' }],
  ])('gives every other ending its own state (%#)', (outcome, meaning) => {
    expect(labelOutcome(outcome, BOTH)).toEqual(meaning);
  });
});

describe('the picture that is sent (D-5)', () => {
  it('keeps a small photo, and brings a large one down to the limit in its own shape', () => {
    expect(drawnSize(1200, 900)).toEqual({ width: 1200, height: 900 });
    expect(drawnSize(4000, 3000)).toEqual({ width: LONGEST_SIDE, height: 1500 });
    expect(drawnSize(3000, 4000)).toEqual({ width: 1500, height: LONGEST_SIDE });
    expect(drawnSize(9000, 1)).toEqual({ width: LONGEST_SIDE, height: 1 });
  });

  it('answers nothing for a file no picture can be made of', async () => {
    // no browser here: `createImageBitmap` does not exist, as for a file that cannot be opened
    expect(await labelPicture(new Blob(['not a picture']))).toBeUndefined();
  });
});
