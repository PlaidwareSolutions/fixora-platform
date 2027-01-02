import { describe, expect, it } from 'vitest';

import { ACTION_INTENTS_STORAGE_KEY, createActionIntentStore } from './action-intents';
import { createFindingIntentStore } from './finding-intents';
import type { FindingSettled, FindingsAnswer } from './findings';
import type { JobIntent } from './job-intents';
import { createOfflineQueue } from './offline-queue';
import { createIntentStore } from './pending-intents';
import {
  type CurrentState,
  type SyncStores,
  UNCONFIRMED_LABELS,
  announcementOf,
  announcementText,
  createLatestReads,
  createReturnGate,
  hrefOf,
  labelOf,
  lastTryWords,
  reviewOf,
  toReview,
  forgetUnconfirmed,
  unconfirmedOf,
  waitingOf,
} from './sync-center';
import { testDevice } from './device.test-support';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const APPOINTMENT = '77777777-7777-4777-8777-777777777777';
const OFFER = '12121212-1212-4212-8212-121212121212';
const TECH = 'abcdef12-3333-4333-8333-333333333333';
const A = '44444444-4444-4444-8444-444444444444';
const B = '45555555-4444-4444-8444-444444444444';

/** One storage of several keys, as a device holds them. */
const deviceLike = testDevice;
const ids = () => {
  let n = 0;
  return () => `aaaaaaaa-aaaa-4aaa-8aaa-${String((n += 1)).padStart(12, '0')}`;
};
const none = {
  list: () => [],
  hasAny: () => false,
  forget: () => true,
  holds: () => false,
  canRead: () => true,
};
/** A person-bound store holding the given entries (of anyone). */
const holding = (entries: JobIntent<string, unknown>[]) => ({
  list: (owner: string) => entries.filter((e) => e.ownerId === owner),
  hasAny: () => entries.length > 0,
  forget: (subjectId: string, key: string, owner: string) => {
    const at = entries.findIndex(
      (e) => e.subjectId === subjectId && e.idempotencyKey === key && e.ownerId === owner,
    );
    if (at >= 0) entries.splice(at, 1);
    return true;
  },
  holds: (key: string) => entries.some((e) => e.idempotencyKey === key),
  canRead: () => true,
});
const intent = (action: string, ownerId = A, createdAt = 10): JobIntent<string, unknown> => ({
  subjectId: REQUEST,
  ownerId,
  workOrderId: WORK_ORDER,
  action,
  idempotencyKey: `bbbbbbbb-bbbb-4bbb-8bbb-${String(createdAt).padStart(12, '0')}`,
  correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  body: {},
  createdAt,
});

function stores(
  storage: ReturnType<typeof deviceLike>,
  over: Partial<SyncStores> = {},
): SyncStores {
  const now = () => 5000;
  return {
    finding: createFindingIntentStore(storage, { now, generateId: ids() }),
    scope: none,
    scopeChange: none,
    part: none,
    task: none,
    action: createActionIntentStore(storage, { now, generateId: ids() }),
    offer: createIntentStore(storage, { now, generateId: ids() }),
    ...over,
  };
}

const BODY = {
  expected_version: 4,
  description: 'Corroded valve',
  observed_at: '2030-01-05T15:00:00.000Z',
  supersedes_finding_id: null,
};

describe('AC-1: every unresolved send on the device is listed (FIX-TECH-017 S-2, S-4)', () => {
  it('lists the owner’s finding send, every appointment-like tap and every offer response, oldest first, each with its screen', () => {
    const storage = deviceLike();
    const s = stores(storage);
    const at = (n: number) => () => n;
    createFindingIntentStore(storage, { now: at(101), generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    createActionIntentStore(storage, {
      now: at(102),
      generateId: () => 'dddddddd-dddd-4ddd-8ddd-000000000001',
    }).begin(APPOINTMENT, A, 'reschedule', { window: 'x' });
    createIntentStore(storage, {
      now: at(103),
      generateId: () => 'eeeeeeee-eeee-4eee-8eee-000000000001',
    }).begin(OFFER, A, 'accept');
    const listed = unconfirmedOf(s, A);
    expect(listed.hidden).toBe(false);
    expect(listed.items.map((i) => [i.store, i.action, i.label, i.href])).toEqual([
      ['finding', 'record', 'A finding', `/jobs/${REQUEST}/findings`],
      ['action', 'reschedule', 'Rescheduling an appointment', `/schedule/${APPOINTMENT}`],
      ['offer', 'accept', 'Accepting a job offer', `/offers/${OFFER}`],
    ]);
    expect(listed.items.map((i) => i.createdAt)).toEqual([101, 102, 103]);
  });

  it('another person’s entry of a person-bound store is never listed', () => {
    const s = stores(deviceLike(), { scope: holding([intent('confirm', B)]) });
    expect(unconfirmedOf(s, A).items).toEqual([]);
    expect(unconfirmedOf(s, B).items.map((i) => i.label)).toEqual(['Confirming the scope']);
  });

  it('every person-bound store is read: scope, scope change and part sends each appear', () => {
    const s = stores(deviceLike(), {
      scope: holding([intent('start', A, 1)]),
      scopeChange: holding([intent('path', A, 2)]),
      part: holding([intent('record', A, 3)]),
    });
    expect(unconfirmedOf(s, A).items.map((i) => [i.label, i.href])).toEqual([
      ['Starting the work', `/jobs/${REQUEST}/scope`],
      ['Your choice after a rejected scope change', `/jobs/${REQUEST}/scope-change`],
      ['A part you installed', `/jobs/${REQUEST}/parts`],
    ]);
  });

  it('a Wave 4 queued tap (never sent, FIX-TECH-016 Part 2) is not listed and is not written', () => {
    const storage = deviceLike();
    const queued = JSON.stringify({
      version: 1,
      intents: [
        {
          subjectId: APPOINTMENT,
          action: 'arrived',
          idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-000000000009',
          correlationId: 'dddddddd-dddd-4ddd-8ddd-000000000008',
          payload: {},
          createdAt: 4000,
          offline: true,
          sent: false,
        },
      ],
    });
    storage.setItem(ACTION_INTENTS_STORAGE_KEY, queued);
    expect(unconfirmedOf(stores(storage), A).items).toEqual([]);
    expect(storage.raw(ACTION_INTENTS_STORAGE_KEY)).toBe(queued);
  });

  it('G-TECH-017-1: with no owner known no store is shown, and the page is told the device holds something', () => {
    const storage = deviceLike();
    createActionIntentStore(storage, { now: () => 4000, generateId: ids() }).begin(
      TECH,
      A,
      'availability',
      {},
    );
    const s = stores(storage, { part: holding([intent('record', A)]) });
    const listed = unconfirmedOf(s, undefined);
    expect(listed.hidden).toBe(true);
    expect(listed.items).toEqual([]);
    // the appointment store alone holding something also sets it (owner-bound since FIX-TECH-OWNER-BIND)
    const actionOnly = deviceLike();
    createActionIntentStore(actionOnly, { now: () => 4000, generateId: ids() }).begin(
      TECH,
      A,
      'availability',
      {},
    );
    expect(unconfirmedOf(stores(actionOnly), undefined)).toMatchObject({ items: [], hidden: true });
    expect(unconfirmedOf(stores(actionOnly), A).items.map((i) => [i.label, i.href])).toEqual([
      ['Your availability', '/availability'],
    ]);
    expect(unconfirmedOf(stores(deviceLike()), undefined).hidden).toBe(false);
  });

  it('FIX-TECH-OWNER-BIND: another person’s appointment or offer send is not listed; MINOR-2 says other work exists', () => {
    const storage = deviceLike();
    createActionIntentStore(storage, { now: () => 4000, generateId: ids() }).begin(
      APPOINTMENT,
      B,
      'cancel',
      {},
    );
    createIntentStore(storage, { now: () => 4000, generateId: ids() }).begin(OFFER, B, 'decline');
    const asA = unconfirmedOf(stores(storage), A);
    expect(asA.items).toEqual([]);
    expect(asA.others).toBe(true);
    expect(asA.hidden).toBe(false);
    const asB = unconfirmedOf(stores(storage), B);
    expect(asB.items.map((i) => i.label)).toEqual([
      'Cancelling an appointment',
      'Declining a job offer',
    ]);
    expect(asB.others).toBe(false);
    // listing is read only: B's entries are still stored after A's read
    expect(unconfirmedOf(stores(storage), B).items).toHaveLength(2);
  });

  it('every action of every store has words; an unknown one is still listed with neutral words', () => {
    for (const [store, words] of Object.entries(UNCONFIRMED_LABELS)) {
      for (const [action, text] of Object.entries(words)) {
        expect(text, `${store}.${action}`).not.toBe('');
        expect(labelOf(store as keyof typeof UNCONFIRMED_LABELS, action)).toBe(text);
      }
    }
    expect(labelOf('action', 'teleport')).toBe('A request this app does not name');
  });

  it('links go only to this app’s screens, and never from an id that is not a UUID', () => {
    expect(hrefOf('action', 'profile_submit', 'step:x')).toBe('/home');
    expect(hrefOf('action', 'schedule', REQUEST)).toBe(`/jobs/${REQUEST}/visit-time`);
    expect(hrefOf('action', 'en_route', '../x')).toBeUndefined();
    expect(hrefOf('offer', 'decline', 'javascript:alert(1)')).toBeUndefined();
    expect(hrefOf('finding', 'accept', '')).toBeUndefined();
  });
});

describe('AC-1: the queued findings (S-2)', () => {
  it('lists the owner’s queued findings oldest first; with no owner, says the queue holds something', () => {
    let t = 0;
    const queue = createOfflineQueue(deviceLike(), {
      now: () => (t += 1000),
      generateId: ids(),
    });
    const payload = { ...BODY };
    queue.enqueue({
      type: 'service.record_finding',
      subjectId: REQUEST,
      ownerId: A,
      entityId: WORK_ORDER,
      payload,
    });
    queue.enqueue({
      type: 'service.record_finding',
      subjectId: '88888888-8888-4888-8888-888888888888',
      ownerId: B,
      entityId: WORK_ORDER,
      payload,
    });
    expect(waitingOf(queue, A).operations.map((o) => o.owner_id)).toEqual([A]);
    expect(waitingOf(queue, A).hidden).toBe(false);
    expect(waitingOf(queue, A).others).toBe(false);
    expect(waitingOf(queue, undefined)).toEqual({ operations: [], hidden: true, others: false });
    // MINOR-2: a person with nothing queued, while another person's entry remains
    expect(waitingOf(queue, '46666666-4444-4444-8444-444444444444')).toEqual({
      operations: [],
      hidden: false,
      others: true,
    });
  });

  it('the last try is worded: "may or may not" only when no answer came', () => {
    expect(lastTryWords(undefined)).toBeUndefined();
    expect(lastTryWords({ kind: 'unconfirmed' })).toContain('may or may not');
    expect(lastTryWords({ kind: 'not_delivered' })).toContain(
      'Fixora did not take the last try. An earlier try may have been saved.',
    );
  });
});

const findings = (canRecord: boolean): CurrentState => ({
  kind: 'read',
  answer: {
    kind: 'findings',
    view: {
      workOrderId: WORK_ORDER,
      findings: [],
      version: 6,
      canRecord,
      correctable: [],
      canAccept: false,
    },
  } satisfies FindingsAnswer,
});
const review = (kind: FindingSettled, current: CurrentState) =>
  reviewOf({ settled: kind }, current);

describe('AC-2, AC-3: the review of a conflict or refusal (S-7)', () => {
  it('a version conflict offers the words back only when Fixora says it takes a finding now', () => {
    expect(review({ kind: 'changed' }, findings(true))).toMatchObject({
      reapply: true,
      personOnly: false,
    });
    expect(review({ kind: 'changed' }, findings(false))).toMatchObject({
      reapply: false,
      personOnly: true,
    });
    expect(review({ kind: 'correction_stale' }, findings(true)).reapply).toBe(true);
    expect(review({ kind: 'invalid', fields: [] }, findings(true)).reapply).toBe(true);
  });

  it('AC-3: a refusal of the assignment (403) or of the job’s state never offers a reapply: a person resolves it', () => {
    for (const kind of [
      { kind: 'forbidden' },
      { kind: 'not_now' },
      { kind: 'key_reused' },
    ] as FindingSettled[]) {
      for (const current of [findings(true), findings(false)]) {
        expect(review(kind, current), kind.kind).toMatchObject({
          reapply: false,
          personOnly: true,
        });
      }
    }
  });

  it('MINOR-4: while the record is being read, a reapply-capable answer says neither "a person" nor offers the reapply', () => {
    expect(review({ kind: 'changed' }, { kind: 'loading' })).toMatchObject({
      reapply: false,
      personOnly: false,
      pending: true,
    });
    // a refusal never waits for the read: a person is the only path at once
    expect(review({ kind: 'forbidden' }, { kind: 'loading' })).toMatchObject({
      personOnly: true,
      pending: false,
    });
    expect(review({ kind: 'changed' }, findings(false)).pending).toBe(false);
  });

  it('no reapply while Fixora’s record is unread, unreadable, refused or failed (fails closed)', () => {
    const states: CurrentState[] = [
      { kind: 'loading' },
      { kind: 'error', reference: 'r' },
      { kind: 'read', answer: { kind: 'refused' } },
      { kind: 'read', answer: { kind: 'unreadable' } },
    ];
    for (const current of states) {
      expect(review({ kind: 'changed' }, current).reapply, current.kind).toBe(false);
    }
  });

  it('only the exact boolean true opens the reapply', () => {
    const odd = findings(true);
    if (odd.kind === 'read' && odd.answer.kind === 'findings') {
      const view = { ...odd.answer.view, canRecord: 'true' as unknown as boolean };
      expect(
        review({ kind: 'changed' }, { kind: 'read', answer: { kind: 'findings', view } }).reapply,
      ).toBe(false);
    }
  });

  it('every answer kind has a title and a body', () => {
    const kinds: FindingSettled[] = [
      { kind: 'saved' },
      { kind: 'changed' },
      { kind: 'correction_stale' },
      { kind: 'not_now' },
      { kind: 'forbidden' },
      { kind: 'invalid', fields: [] },
      { kind: 'key_reused' },
    ];
    for (const kind of kinds) {
      const r = review(kind, { kind: 'loading' });
      expect(r.title, kind.kind).not.toBe('');
      expect(r.body, kind.kind).not.toBe('');
    }
  });
});

describe('S-6: answers on any screen', () => {
  it('counts only the answers that need review and words an arrival', () => {
    expect(
      toReview([{ replay: 'COMMITTED' }, { replay: 'CONFLICT' }, { replay: 'REJECTED' }]),
    ).toBe(2);
    expect(announcementOf([])).toBe('');
    expect(announcementOf([{ replay: 'COMMITTED' }])).toBe(
      'Fixora confirmed a finding you kept offline.',
    );
    expect(announcementOf([{ replay: 'COMMITTED' }, { replay: 'REJECTED' }])).toContain(
      'Open Sync to review it',
    );
  });
});

describe('MINOR-5: consecutive arrivals are announced again', () => {
  it('the text alternates a trailing no-break space, so two identical arrivals differ', () => {
    const fresh = [{ replay: 'CONFLICT' as const }];
    expect(announcementText(fresh, 1)).not.toBe(announcementText(fresh, 2));
    expect(announcementText(fresh, 1).trim()).toBe(announcementText(fresh, 2).trim());
    expect(announcementText([], 1)).toBe('');
  });
});

describe('second review MINOR-1, MINOR-2: another sign-in’s work and the order of the reads', () => {
  /** A store that deletes other people's entries when the owner's list is read (as `get` does). */
  const deleting = (entries: JobIntent<string, unknown>[]) => {
    let held = [...entries];
    return {
      list: (owner: string) => {
        held = held.filter((e) => e.ownerId === owner);
        return held;
      },
      hasAny: () => held.length > 0,
      forget: () => true,
      holds: () => held.length > 0,
      canRead: () => true,
    };
  };

  it('others is decided from what was held before the owner’s list is read', () => {
    const s = stores(deviceLike(), { part: deleting([intent('record', B)]) });
    expect(unconfirmedOf(s, A)).toMatchObject({ items: [], others: true, hidden: false });
  });

  it('a real job intent store keeps another person’s entry when the Sync Center lists (read only)', () => {
    const storage = deviceLike();
    createFindingIntentStore(storage, { now: () => 4000, generateId: ids() }).begin(
      REQUEST,
      B,
      WORK_ORDER,
      'record',
      BODY,
    );
    const s = stores(storage);
    expect(unconfirmedOf(s, A)).toMatchObject({ items: [], others: true });
    // the next refresh still finds it: the line stays true
    expect(unconfirmedOf(s, A)).toMatchObject({ items: [], others: true });
    expect(unconfirmedOf(s, B).items.map((i) => i.label)).toEqual(['A finding']);
  });

  it('with no owner known no store is listed at all, even one that ignores the owner', () => {
    const ignoring = {
      list: () => [intent('record', A)],
      hasAny: () => true,
      forget: () => true,
      holds: () => true,
      canRead: () => true,
    };
    expect(unconfirmedOf(stores(deviceLike(), { part: ignoring }), undefined)).toEqual({
      items: [],
      hidden: true,
      others: false,
    });
  });
});

describe('second review MINOR-3: only the newest read applies; one re-read per return', () => {
  it('an older answer landing after a newer one is not applied', () => {
    const reads = createLatestReads();
    const first = reads.begin('op');
    const second = reads.begin('op');
    expect(reads.isLatest('op', second)).toBe(true);
    expect(reads.isLatest('op', first)).toBe(false);
  });

  it('a read started before Check again (reset) is not applied after it', () => {
    const reads = createLatestReads();
    const before = reads.begin('op');
    reads.reset();
    expect(reads.has('op')).toBe(false);
    expect(reads.isLatest('op', before)).toBe(false);
    const after = reads.begin('op');
    expect(reads.isLatest('op', after)).toBe(true);
    // tokens never repeat across a reset
    expect(after).toBeGreaterThan(before);
  });

  it('focus and visibilitychange on the same return re-read once; nothing without being away', () => {
    const gate = createReturnGate();
    expect(gate.back()).toBe(false);
    gate.away();
    expect(gate.back()).toBe(true);
    expect(gate.back()).toBe(false);
    gate.away();
    gate.away();
    expect(gate.back()).toBe(true);
  });
});

describe('a kept send can always be forgotten (no send stays on the device for ever)', () => {
  const full = (theirTaskKey = 'dddddddd-dddd-4ddd-8ddd-dddddddddddb') => {
    const storage = deviceLike();
    const s = stores(storage, {
      scope: holding([intent('confirm', A, 1)]),
      scopeChange: holding([intent('request', A, 2)]),
      part: holding([intent('record', A, 3)]),
      task: holding([
        intent('record', A, 4),
        { ...intent('record', B, 4), idempotencyKey: theirTaskKey },
      ]),
    });
    s.finding.list(A);
    createFindingIntentStore(storage, { now: () => 5, generateId: ids() }).begin(
      REQUEST,
      A,
      WORK_ORDER,
      'record',
      BODY,
    );
    const actions = createActionIntentStore(storage, { now: () => 6, generateId: ids() });
    actions.begin(`profile_submit:${TECH}`, A, 'profile_submit', { expected_version: 2 });
    actions.begin(APPOINTMENT, A, 'cancel', {});
    createIntentStore(storage, { now: () => 7, generateId: ids() }).begin(OFFER, A, 'accept');
    return s;
  };

  it('every listed send of every store: that one goes, the others stay', () => {
    const count = unconfirmedOf(full(), A).items.length;
    expect(count).toBe(8);
    for (let n = 0; n < count; n += 1) {
      const s = full();
      const keys = unconfirmedOf(s, A).items.map((i) => i.key);
      expect(forgetUnconfirmed(s, A, keys[n] ?? '')).toBe('forgotten');
      expect(unconfirmedOf(s, A).items.map((i) => i.key)).toEqual(
        keys.filter((_, index) => index !== n),
      );
    }
  });

  it('both people’s task entries share a key: only the caller’s own list is looked in, and only theirs goes', () => {
    const shared = intent('record', A, 4).idempotencyKey;
    const s = full(shared);
    const mine = unconfirmedOf(s, A).items.map((i) => i.key);
    expect(mine).toContain(`task:${shared}`);
    expect(unconfirmedOf(s, B).items.map((i) => i.key)).toEqual([`task:${shared}`]);
    // B's own is not A's: another store's key of A's is not B's to forget
    expect(forgetUnconfirmed(s, B, mine.find((key) => !key.startsWith('task:')) ?? '')).toBe(
      'kept',
    );
    expect(unconfirmedOf(s, A).items.map((i) => i.key)).toEqual(mine);
    expect(forgetUnconfirmed(s, A, `task:${shared}`)).toBe('forgotten');
    expect(unconfirmedOf(s, A).items.map((i) => i.key)).toEqual(
      mine.filter((key) => key !== `task:${shared}`),
    );
    expect(unconfirmedOf(s, B).items.map((i) => i.key)).toEqual([`task:${shared}`]);
  });

  it('a real store: the other person’s send stays when mine is forgotten', () => {
    const storage = deviceLike();
    const item = (owner: string, n: number) => ({
      ownerId: owner,
      idempotencyKey: `dddddddd-dddd-4ddd-8ddd-00000000000${String(n)}`,
      correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      createdAt: 4000 + n,
    });
    const put = (key: string, intents: unknown[]) => {
      storage.setItem(key, JSON.stringify({ version: 1, intents }));
    };
    put('fixora.technician.action-intents.v1', [
      { ...item(A, 1), subjectId: APPOINTMENT, action: 'cancel', payload: {} },
      { ...item(B, 2), subjectId: REQUEST, action: 'cancel', payload: {} },
    ]);
    put('fixora.technician.offer-intents.v1', [
      { ...item(A, 3), offerId: OFFER, action: 'accept' },
      { ...item(B, 4), offerId: REQUEST, action: 'accept' },
    ]);
    const s = stores(storage);
    const theirs = unconfirmedOf(s, B).items;
    expect(theirs).toHaveLength(2);
    for (const mine of unconfirmedOf(s, A).items) forgetUnconfirmed(s, A, mine.key);
    expect(unconfirmedOf(s, A).items).toEqual([]);
    expect(unconfirmedOf(s, B).items).toEqual(theirs);
  });

  it('a late answer to a forgotten send leaves the newer send of the same thing', () => {
    let n = 0;
    const generateId = () => `dddddddd-dddd-4ddd-8ddd-${String((n += 1)).padStart(12, '0')}`;
    const options = { now: () => 4000, generateId };
    const actions = createActionIntentStore(deviceLike(), options);
    const offers = createIntentStore(deviceLike(), options);
    const first = actions.begin(APPOINTMENT, A, 'cancel', { reason: 'x' });
    const taken = offers.begin(OFFER, A, 'accept');
    const firstKey = first.kind === 'intent' ? first.intent.idempotencyKey : '';
    actions.resolve(APPOINTMENT, A, firstKey);
    offers.resolve(OFFER, A, taken?.idempotencyKey);
    const second = actions.begin(APPOINTMENT, A, 'cancel', { reason: 'y' });
    const declined = offers.begin(OFFER, A, 'decline');
    expect(second.kind).toBe('intent');
    expect(declined?.idempotencyKey).not.toBe(taken?.idempotencyKey);
    // the first answers arrive now
    actions.resolve(APPOINTMENT, A, firstKey);
    offers.resolve(OFFER, A, taken?.idempotencyKey);
    expect(second).toEqual({ kind: 'intent', intent: actions.get(APPOINTMENT, A) });
    expect(offers.get(OFFER, A)).toEqual(declined);
  });

  it('another person’s send, or one already gone, is not touched', () => {
    const s = full();
    const mine = unconfirmedOf(s, A).items;
    const other = unconfirmedOf(s, B).items[0]?.key ?? '';
    // only the caller's own list is looked in, and what stays is not said to be gone
    expect(forgetUnconfirmed(s, B, mine[0]?.key ?? '')).toBe('kept');
    expect(forgetUnconfirmed(s, A, 'task:gone')).toBe('gone');
    expect(forgetUnconfirmed(s, A, 'unknown:key')).toBe('gone');
    expect(other).not.toBe('');
    expect(unconfirmedOf(s, A).items).toEqual(mine);
  });

  it('a device that refuses the removal, or cannot be read: the send is said to be kept', () => {
    const storage = deviceLike();
    createIntentStore(storage, { now: () => 7, generateId: ids() }).begin(OFFER, A, 'accept');
    const key = unconfirmedOf(stores(storage), A).items[0]?.key ?? '';
    const refusing = storage.tab();
    refusing.state.refusesWrites = true;
    const s = stores(refusing);
    expect(forgetUnconfirmed(s, A, key)).toBe('kept');
    expect(unconfirmedOf(s, A).items).toHaveLength(1);
    const unreadable = storage.tab();
    unreadable.state.unreadable = true;
    expect(forgetUnconfirmed(stores(unreadable), A, key)).toBe('unchecked');
    expect(unconfirmedOf(stores(storage), A).items).toHaveLength(1);
    expect(forgetUnconfirmed(stores(storage), A, key)).toBe('forgotten');
  });
});
