import { describe, expect, test } from 'vitest';

import type { LabelAccessPort, LabelReaderPort, LabelSubject } from '../ports/label-reader.js';
import { createScriptedLabelReader } from '../ports/label-reader.test-support.js';
import {
  type LabelReading,
  type LabelReadingDependencies,
  extractEquipmentIdentity,
} from './label-reading.js';

const PICTURE = [0xff, 0xc0, 0, 8, 8, 0, 20, 0, 50, 1, 0xff, 0xda, 0, 3, 1, 42, 0xff, 0xd9];
const GPS = [0xff, 0xe1, 0, 13, ...new TextEncoder().encode('GPS=51.5,-0')];
const PHOTO = Uint8Array.of(0xff, 0xd8, ...GPS, ...PICTURE);
const SUBJECT = { userId: 'user-1', purpose: 'HOMEOWNER_EQUIPMENT', id: 'property-1' } as const;
const GOOD = {
  make: { value: 'Acme Air', confidence: 'CLEAR' },
  model: { value: 'AC-1200', confidence: 'CLEAR' },
  serialNumber: null,
};

const access = (over: Partial<LabelAccessPort> = {}): LabelAccessPort => ({
  mayRead: () => Promise.resolve(true),
  hasConsent: () => Promise.resolve(true),
  ...over,
});
type Over = Partial<Omit<LabelReadingDependencies, 'reading'>> &
  Partial<LabelReading> & { readonly subject?: LabelSubject; readonly signal?: AbortSignal };
const run = (over: Over = {}, photo: Uint8Array = PHOTO) => {
  const { reader, maxPhotoBytes, maxPhotoPixels, timeoutMs, subject, signal, ...rest } = {
    reader: createScriptedLabelReader(() => GOOD),
    maxPhotoBytes: 1000,
    maxPhotoPixels: 1000,
    timeoutMs: 1000,
    ...over,
  };
  return extractEquipmentIdentity(
    {
      access: access(),
      reading: { reader, maxPhotoBytes, maxPhotoPixels, timeoutMs },
      workOrderReads: 'REFUSED',
      checkTimeoutMs: 1000,
      ...rest,
    },
    { subject: subject ?? SUBJECT, photo, ...(signal === undefined ? {} : { signal }) },
  );
};

describe('extractEquipmentIdentity (FIX-DIAG-013)', () => {
  test('a clear label answers a proposal, with the missing field missing', async () => {
    expect(await run()).toEqual({ kind: 'READ', proposal: GOOD });
  });

  test('an unreadable label answers "could not read"', async () => {
    const reader = createScriptedLabelReader(() => ({
      make: null,
      model: null,
      serialNumber: null,
    }));
    expect(await run({ reader })).toEqual({ kind: 'COULD_NOT_READ' });
  });

  test.each<[string, Partial<LabelAccessPort>, string]>([
    ['no relation', { mayRead: () => Promise.resolve(false) }, 'NOT_ALLOWED'],
    ['no consent', { hasConsent: () => Promise.resolve(false) }, 'CONSENT_REQUIRED'],
    [
      'the relation unknown',
      { mayRead: () => Promise.reject(new Error('down')) },
      'CHECK_UNAVAILABLE',
    ],
    [
      'the consent unknown',
      { hasConsent: () => Promise.reject(new Error('down')) },
      'CHECK_UNAVAILABLE',
    ],
    [
      'an answer that is not a yes',
      { mayRead: () => Promise.resolve('yes' as unknown as boolean) },
      'NOT_ALLOWED',
    ],
  ])('%s is refused before any provider call', async (_name, over, kind) => {
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ access: access(over), reader })).toEqual({ kind });
    expect(reader.calls).toBe(0);
  });

  test('a stranger is refused without the consent being read', async () => {
    let asked = 0;
    await run({
      access: access({
        mayRead: () => Promise.resolve(false),
        hasConsent: () => {
          asked += 1;
          return Promise.resolve(true);
        },
      }),
    });
    expect(asked).toBe(0);
  });

  test('with no reader composed the answer is "not available"', async () => {
    const answer = await extractEquipmentIdentity(
      { access: access(), reading: undefined, workOrderReads: 'REFUSED', checkTimeoutMs: 1000 },
      { subject: SUBJECT, photo: PHOTO },
    );
    expect(answer).toEqual({ kind: 'NOT_AVAILABLE' });
  });

  test('a work order is refused, relation and consent given, unless its photos are synthetic (OD-W12-04)', async () => {
    const subject = { userId: 'user-1', purpose: 'WORK_ORDER_EQUIPMENT', id: 'order-1' } as const;
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ subject, reader })).toEqual({ kind: 'PURPOSE_NOT_PERMITTED' });
    expect(reader.calls).toBe(0);
    expect(await run({ subject, reader, workOrderReads: 'SYNTHETIC_ONLY' })).toMatchObject({
      kind: 'READ',
    });
  });

  test('a caller who is no longer waiting: nothing is sent, and a call under way is aborted', async () => {
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ reader, signal: AbortSignal.abort() })).toEqual({
      kind: 'CHECK_UNAVAILABLE',
    });
    expect(reader.calls).toBe(0);

    const caller = new AbortController();
    let seen: AbortSignal | undefined;
    const slow: LabelReaderPort = {
      readLabel: (_photo, signal) => {
        seen = signal;
        caller.abort();
        return new Promise(() => undefined);
      },
    };
    expect(await run({ reader: slow, signal: caller.signal })).toEqual({
      kind: 'FAILED',
      reason: 'TIMEOUT',
    });
    expect(seen?.aborted).toBe(true);
  });

  test.each<[string, Uint8Array, string]>([
    ['an empty file', new Uint8Array(), 'EMPTY'],
    ['a file over the limit', Uint8Array.from({ length: 1001 }, () => 0xff), 'TOO_LARGE'],
    ['a document', new TextEncoder().encode('%PDF-1.7'), 'NOT_A_PHOTO'],
  ])('%s is refused before any provider call', async (_name, photo, reason) => {
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ reader }, photo)).toEqual({ kind: 'PHOTO_REFUSED', reason });
    expect(reader.calls).toBe(0);
  });

  test('a small file that declares a huge picture is refused before any provider call', async () => {
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ reader, maxPhotoPixels: 999 })).toEqual({
      kind: 'PHOTO_REFUSED',
      reason: 'TOO_LARGE',
    });
    expect(reader.calls).toBe(0);
  });

  test('a provider failure, thrown or rejected, is a failed read', async () => {
    const throwing: LabelReaderPort = {
      readLabel: () => {
        throw new Error('canary-value');
      },
    };
    const rejecting: LabelReaderPort = { readLabel: () => Promise.reject(new Error('canary')) };
    for (const reader of [throwing, rejecting]) {
      expect(await run({ reader })).toEqual({ kind: 'FAILED', reason: 'PROVIDER' });
    }
  });

  test('malformed output is a failed read, never an empty success', async () => {
    const reader = createScriptedLabelReader(() => ({ text: 'AC-1200' }));
    expect(await run({ reader })).toEqual({ kind: 'FAILED', reason: 'MALFORMED' });
  });

  test("the phone's position never reaches the reader; the picture does", async () => {
    let sent: Uint8Array | undefined;
    const reader = createScriptedLabelReader((photo) => {
      sent = photo.bytes;
      return GOOD;
    });
    await run({ reader });
    expect([...(sent ?? [])]).toEqual([0xff, 0xd8, ...PICTURE]);
  });

  test.each<[string, Partial<LabelAccessPort>]>([
    ['relation', { mayRead: () => new Promise(() => undefined) }],
    ['consent', { hasConsent: () => new Promise(() => undefined) }],
  ])('a %s check that never answers refuses, with no provider call', async (_name, over) => {
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ access: access(over), reader, checkTimeoutMs: 5 })).toEqual({
      kind: 'CHECK_UNAVAILABLE',
    });
    expect(reader.calls).toBe(0);
  });

  test.each([Number.NaN, 0, -1, Infinity, undefined as unknown as number])(
    'a size or time limit of %s is refused, not treated as no limit',
    async (limit) => {
      const reader = createScriptedLabelReader(() => GOOD);
      await expect(run({ reader, maxPhotoBytes: limit })).rejects.toThrow(RangeError);
      await expect(run({ reader, maxPhotoPixels: limit })).rejects.toThrow(RangeError);
      await expect(run({ reader, timeoutMs: limit })).rejects.toThrow(RangeError);
      await expect(run({ reader, checkTimeoutMs: limit })).rejects.toThrow(RangeError);
      expect(reader.calls).toBe(0);
    },
  );

  test('a reader that never answers is aborted and reported as a time-out', async () => {
    let seen: AbortSignal | undefined;
    const reader: LabelReaderPort = {
      readLabel: (_photo, signal) => {
        seen = signal;
        return new Promise(() => undefined);
      },
    };
    expect(await run({ reader, timeoutMs: 5 })).toEqual({ kind: 'FAILED', reason: 'TIMEOUT' });
    expect(seen?.aborted).toBe(true);
  });
});
