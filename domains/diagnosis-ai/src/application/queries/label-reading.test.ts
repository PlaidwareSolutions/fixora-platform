import { describe, expect, test } from 'vitest';

import type {
  LabelAccessPort,
  LabelCallAccount,
  LabelReaderPort,
  LabelSubject,
} from '../ports/label-reader.js';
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
const account = (over: Partial<LabelCallAccount> = {}): LabelCallAccount => ({
  available: () => Promise.resolve('ALLOWED'),
  begin: () => Promise.resolve('ALLOWED'),
  used: () => undefined,
  ...over,
});
type Over = Partial<Omit<LabelReadingDependencies, 'reading'>> &
  Partial<LabelReading> & {
    readonly account?: LabelCallAccount;
    readonly takeOfDay?: NonNullable<LabelReadingDependencies['reading']>['takeOfDay'];
    readonly subject?: LabelSubject;
    readonly signal?: AbortSignal;
  };
const run = (over: Over = {}, photo: Uint8Array = PHOTO) => {
  const {
    reader,
    account: money,
    takeOfDay,
    maxPhotoBytes,
    maxPhotoPixels,
    maxPhotoSidePixels,
    timeoutMs,
    subject,
    signal,
    ...rest
  } = {
    reader: createScriptedLabelReader(() => GOOD),
    account: account(),
    takeOfDay: () => Promise.resolve('ALLOWED' as const),
    maxPhotoBytes: 1000,
    maxPhotoPixels: 1000,
    maxPhotoSidePixels: 50,
    timeoutMs: 1000,
    ...over,
  };
  return extractEquipmentIdentity(
    {
      access: access(),
      reading: {
        reader,
        account: money,
        takeOfDay,
        maxPhotoBytes,
        maxPhotoPixels,
        maxPhotoSidePixels,
        timeoutMs,
      },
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

  test.each<[string, Partial<LabelCallAccount>, string]>([
    [
      'no active rollout or no money left',
      { available: () => Promise.resolve('NOT_AVAILABLE') },
      'NOT_AVAILABLE',
    ],
    [
      'the same, by the time of the call',
      { begin: () => Promise.resolve('NOT_AVAILABLE') },
      'NOT_AVAILABLE',
    ],
    ["the environment's day full", { available: () => Promise.resolve('LIMIT_DAY') }, 'LIMIT_DAY'],
    [
      'the same day, full by the time of the call',
      { begin: () => Promise.resolve('LIMIT_DAY') },
      'LIMIT_DAY',
    ],
    [
      'an answer that is not a yes',
      { begin: () => Promise.resolve(true as never) },
      'NOT_AVAILABLE',
    ],
    [
      'the rollout unknown',
      { available: () => Promise.reject(new Error('down')) },
      'CHECK_UNAVAILABLE',
    ],
    [
      'a call that cannot be recorded',
      { begin: () => Promise.reject(new Error('down')) },
      'CHECK_UNAVAILABLE',
    ],
    [
      'a record that never answers',
      { begin: () => new Promise(() => undefined) },
      'CHECK_UNAVAILABLE',
    ],
  ])('%s: the photo is not sent', async (_name, over, kind) => {
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ account: account(over), reader, checkTimeoutMs: 20 })).toEqual({ kind });
    expect(reader.calls).toBe(0);
  });

  test('the call is recorded before the photo is sent, once the photo may be sent, and what it used is passed on', async () => {
    const steps: unknown[] = [];
    const money = account({
      begin: () => {
        steps.push('recorded');
        return Promise.resolve('ALLOWED');
      },
      used: (usage) => steps.push(usage),
    });
    const usage = { inputUnits: 9, outputUnits: 2, costMicroUsd: 30 };
    const takeOfDay = () => {
      steps.push('counted');
      return Promise.resolve('ALLOWED' as const);
    };
    const reader = createScriptedLabelReader((_photo, _signal, used) => {
      steps.push('sent');
      used(usage);
      return { text: 'not an answer' };
    });
    expect(await run({ account: money, takeOfDay, reader }, new Uint8Array())).toMatchObject({
      kind: 'PHOTO_REFUSED',
    });
    expect(steps).toEqual([]);
    // an answer nobody can use is paid for all the same
    expect(await run({ account: money, takeOfDay, reader })).toEqual({
      kind: 'FAILED',
      reason: 'MALFORMED',
    });
    expect(steps).toEqual(['counted', 'recorded', 'sent', usage]);
  });

  test.each<[string, () => Promise<never>, string]>([
    ["the person's day full", () => Promise.resolve('LIMIT_PERSON' as never), 'LIMIT_PERSON'],
    ["the home's day full", () => Promise.resolve('LIMIT_HOME' as never), 'LIMIT_HOME'],
    ['a count that cannot be had', () => Promise.reject(new Error('down')), 'CHECK_UNAVAILABLE'],
    ['a count that never answers', () => new Promise(() => undefined), 'CHECK_UNAVAILABLE'],
    ['an answer that is not a yes', () => Promise.resolve(true as never), 'NOT_AVAILABLE'],
  ])('%s: the call is not recorded and the photo is not sent', async (_name, takeOfDay, kind) => {
    const reader = createScriptedLabelReader(() => GOOD);
    let recorded = 0;
    const money = account({
      begin: () => {
        recorded += 1;
        return Promise.resolve('ALLOWED');
      },
    });
    expect(await run({ account: money, takeOfDay, reader, checkTimeoutMs: 20 })).toEqual({ kind });
    expect([recorded, reader.calls]).toEqual([0, 0]);
  });

  test('a caller who leaves while the call is recorded: nothing is sent', async () => {
    const caller = new AbortController();
    const reader = createScriptedLabelReader(() => GOOD);
    const money = account({
      begin: () => {
        caller.abort();
        return Promise.resolve('ALLOWED');
      },
    });
    expect(await run({ account: money, reader, signal: caller.signal })).toEqual({
      kind: 'CHECK_UNAVAILABLE',
    });
    expect(reader.calls).toBe(0);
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

  test.each([
    ['a huge picture', { maxPhotoPixels: 999 }],
    ['a picture with a side too long', { maxPhotoSidePixels: 49 }],
  ])('a small file that declares %s is refused before any provider call', async (_name, limit) => {
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ reader, ...limit })).toEqual({
      kind: 'PHOTO_REFUSED',
      reason: 'TOO_LARGE',
    });
    expect(reader.calls).toBe(0);
  });

  test('the side limit holds for a tall picture as for a wide one', async () => {
    // PICTURE is 50 wide and 20 high; this one is 20 wide and 50 high
    const tall = Uint8Array.of(
      ...[0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 50, 0, 20, 1],
      ...[0xff, 0xda, 0, 3, 1, 42, 0xff, 0xd9],
    );
    const reader = createScriptedLabelReader(() => GOOD);
    expect(await run({ reader, maxPhotoSidePixels: 49 }, tall)).toEqual({
      kind: 'PHOTO_REFUSED',
      reason: 'TOO_LARGE',
    });
    expect(reader.calls).toBe(0);
    expect(await run({ reader }, tall)).not.toMatchObject({ kind: 'PHOTO_REFUSED' });
    expect(reader.calls).toBe(1);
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
      await expect(run({ reader, maxPhotoSidePixels: limit })).rejects.toThrow(RangeError);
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
