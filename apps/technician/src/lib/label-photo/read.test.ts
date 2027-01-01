import type {
  ApiClient,
  ApiFailure,
  ApiResult,
  EquipmentLabelReadResponse,
} from '@fixora/api-client';
import type { BoundSession } from '@fixora/auth-client';
import { describe, expect, it, vi } from 'vitest';

import { LONGEST_SIDE, drawnSize, labelPicture } from './picture';
import { type LabelOutcome, type Suggestions, fillFrom, readLabelFor } from './read';

const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const value = (text: string, confidence: 'CLEAR' | 'UNSURE' = 'CLEAR') => ({
  value: text,
  confidence,
});
const read = (over: Partial<EquipmentLabelReadResponse> = {}) => ({
  ok: true,
  status: 200,
  data: { outcome: 'READ', make: null, model: null, serial_number: null, ...over },
});
const failed = (failure: Partial<ApiFailure>) => ({
  ok: false,
  failure: { correlationId: 'c', ...failure },
});
const refused = (code: string, status: number, retryAfterMs?: number) =>
  failed({ kind: 'api', code, status, details: {}, retryAfterMs } as Partial<ApiFailure>);
const me = (id: string) => ({ ok: true, status: 200, data: { user_id: id, memberships: [] } });

/** A signed-in person whose session is never renewed, or renewed once after the first answer. */
const session = (renew = false): BoundSession => ({
  current: () => true,
  withRenewal: async (call, isExpired) => {
    const first = await call();
    return renew && isExpired(first) ? call() : first;
  },
});

function world(
  answer: () => unknown,
  options: { owners?: readonly unknown[]; renew?: boolean; aborted?: boolean } = {},
) {
  const owners = [...(options.owners ?? [me('me')])];
  const sent: { key: string; body: unknown; params: unknown }[] = [];
  const call = vi.fn((operation: string, input: Record<string, unknown>) => {
    if (operation === 'getOrganizationMemberships')
      return Promise.resolve(owners.length > 1 ? owners.shift() : owners[0]);
    sent.push({
      key: String(input.idempotencyKey),
      body: input.body,
      params: input.params,
    });
    return Promise.resolve(answer() as ApiResult<never>);
  });
  const startOver = vi.fn();
  const onRefused = vi.fn();
  const controller = new AbortController();
  if (options.aborted === true) controller.abort();
  const go = (): Promise<LabelOutcome> =>
    readLabelFor({
      api: { call } as unknown as Pick<ApiClient, 'call'>,
      bound: session(options.renew),
      ownerId: 'me',
      workOrderId: WORK_ORDER,
      photoBase64: 'AAAA',
      signal: controller.signal,
      startOver,
      onRefused,
    });
  return { go, sent, startOver, onRefused, controller };
}
const meaning = (answer: unknown): Promise<LabelOutcome> => world(() => answer).go();

describe('what a label read means for a technician (FIX-TECH-023)', () => {
  it('suggests what was read, marks what was unclear, and names what is missing', async () => {
    expect(
      await meaning(read({ make: value('Northvale'), serial_number: value('SYN1', 'UNSURE') })),
    ).toEqual({
      kind: 'read',
      found: {
        manufacturer: { value: 'Northvale', unsure: false },
        modelNumber: null,
        serialNumber: { value: 'SYN1', unsure: true },
      },
    });
  });

  it.each([
    ['unreadable', read({ outcome: 'COULD_NOT_READ' })],
    ['nothing_found', read()],
    ['not_allowed', refused('DIAGNOSIS_MEDIA_CONSENT_REQUIRED', 403)],
    ['refused_picture', refused('DIAGNOSIS_LABEL_PHOTO_REFUSED', 422)],
    ['refused_picture', refused('API_BODY_TOO_LARGE', 413)],
    ['day_full', refused('DIAGNOSIS_LABEL_DAY_LIMIT_REACHED', 429)],
    ['failed', refused('DIAGNOSIS_LABEL_READ_FAILED', 502)],
    ['failed', refused('RATE_LIMIT_UNAVAILABLE', 503)],
    ['failed', failed({ kind: 'timeout' })],
    ['offline', failed({ kind: 'network' })],
  ])('has its own ending: %s (%#)', async (problem, answer) => {
    expect(await meaning(answer)).toEqual({ kind: 'problem', problem });
  });

  it('says how long to wait after too many', async () => {
    expect(await meaning(refused('RATE_LIMITED', 429, 90_000))).toEqual({
      kind: 'problem',
      problem: 'too_many',
      retryAfterMs: 90_000,
    });
  });

  it.each([
    ['DIAGNOSIS_LABEL_READING_NOT_AVAILABLE', 503],
    ['DIAGNOSIS_LABEL_PURPOSE_NOT_PERMITTED', 403],
    ['AUTH_FORBIDDEN', 403], // no longer the technician of this work order
  ])('takes the offer away on %s', async (code, status) => {
    expect(await meaning(refused(code, status))).toEqual({ kind: 'not_available' });
  });
});

describe('one press is one paid read (hard condition of FIX-DIAG-013)', () => {
  it.each([
    ['a lost connection', failed({ kind: 'network' })],
    ['a timeout', failed({ kind: 'timeout' })],
    ['a 503', refused('RATE_LIMIT_UNAVAILABLE', 503)],
  ])('sends once on %s, and a second press has its own key', async (_name, answer) => {
    const at = world(() => answer);
    await at.go();
    expect(at.sent).toHaveLength(1);
    expect(at.sent[0]).toMatchObject({
      params: { workOrderId: WORK_ORDER },
      body: { purpose: 'WORK_ORDER_EQUIPMENT', photo_base64: 'AAAA' },
    });
    await at.go();
    expect(at.sent).toHaveLength(2);
    expect(at.sent[1]?.key).not.toBe(at.sent[0]?.key);
  });
});

describe('the photo goes out only for the person of the screen', () => {
  it('sends nothing for another person, and the screen starts over', async () => {
    const at = world(() => read(), { owners: [me('other')] });
    expect(await at.go()).toEqual({ kind: 'cancelled' });
    expect(at.sent).toHaveLength(0);
    expect(at.startOver).toHaveBeenCalledOnce();
  });

  it('sends nothing when the server does not say who is signed in, and keeps the form', async () => {
    const at = world(() => read(), { owners: [failed({ kind: 'network' })] });
    expect(await at.go()).toEqual({ kind: 'problem', problem: 'offline' });
    expect(at.sent).toHaveLength(0);
    expect(at.startOver).not.toHaveBeenCalled();
  });

  it('does not repeat the read after a renewal signed in somebody else', async () => {
    const at = world(() => refused('AUTH_CREDENTIAL_EXPIRED', 401), {
      owners: [me('me'), me('other')],
      renew: true,
    });
    expect(await at.go()).toEqual({ kind: 'cancelled' });
    expect(at.sent).toHaveLength(1);
    expect(at.startOver).toHaveBeenCalledOnce();
  });

  it('tells the screen that the account is refused, heard before the photo goes or from the read itself', async () => {
    const no = refused('IDENTITY_ACCOUNT_RESTRICTED', 403);
    const refusal = { state: 'account_restricted', reference: 'c' };
    const before = world(() => read(), { owners: [no] });
    await before.go();
    expect(before.sent).toHaveLength(0);
    expect(before.onRefused).toHaveBeenCalledExactlyOnceWith(refusal);
    const after = world(() => no);
    await after.go();
    expect(after.onRefused).toHaveBeenCalledExactlyOnceWith(refusal);
    // a refusal of this read alone, or of one the person has ended, says nothing of the page
    const other = world(() => refused('AUTH_FORBIDDEN', 403));
    await other.go();
    expect(other.onRefused).not.toHaveBeenCalled();
    const ended = world(() => {
      ended.controller.abort();
      return no;
    });
    await ended.go();
    expect(ended.onRefused).not.toHaveBeenCalled();
  });

  it('sends nothing once cancelled, and uses nothing of a late answer', async () => {
    const before = world(() => read({ make: value('X') }), { aborted: true });
    expect(await before.go()).toEqual({ kind: 'cancelled' });
    expect(before.sent).toHaveLength(0);
    const late = world(() => {
      late.controller.abort();
      return read({ make: value('X') });
    });
    expect(await late.go()).toEqual({ kind: 'cancelled' });
  });
});

describe('what a read puts into the form (D-4)', () => {
  const found: Suggestions = {
    manufacturer: { value: 'Northvale', unsure: false },
    modelNumber: { value: 'NVC-1', unsure: true },
    serialNumber: null,
  };
  const empty = { manufacturer: '', modelNumber: '', serialNumber: '' };

  it('fills empty fields only, never one the label did not show', () => {
    expect(fillFrom(found, empty, {}, undefined)).toEqual({
      manufacturer: 'Northvale',
      modelNumber: 'NVC-1',
    });
    expect(fillFrom(found, { ...empty, modelNumber: 'TYPED' }, {}, undefined)).toEqual({
      manufacturer: 'Northvale',
    });
  });

  it('replaces what an earlier photo filled, but not once it was corrected', () => {
    const byPhoto = { manufacturer: 'Old', modelNumber: 'OLD-1' };
    expect(
      fillFrom(
        found,
        { manufacturer: 'Old', modelNumber: 'OLD-2', serialNumber: '' },
        byPhoto,
        undefined,
      ),
    ).toEqual({ manufacturer: 'Northvale' });
  });

  it('leaves the field the person is in', () => {
    expect(fillFrom(found, empty, {}, 'modelNumber')).toEqual({ manufacturer: 'Northvale' });
  });
});

describe('the picture that is sent (D-3)', () => {
  it('keeps a small photo, and brings a large one down to the limit in its own shape', () => {
    expect(drawnSize(1200, 900)).toEqual({ width: 1200, height: 900 });
    expect(drawnSize(4000, 3000)).toEqual({ width: LONGEST_SIDE, height: 1500 });
    expect(drawnSize(3000, 4000)).toEqual({ width: 1500, height: LONGEST_SIDE });
    expect(drawnSize(9000, 1)).toEqual({ width: LONGEST_SIDE, height: 1 });
  });

  it('answers nothing for a file no picture can be made of', async () => {
    expect(await labelPicture(new Blob(['not a picture']))).toBeUndefined();
  });
});
