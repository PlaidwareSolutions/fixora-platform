import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { OfflineOperation } from '../lib/offline-queue';
import type { LoggedAnswer } from '../lib/offline-replay';
import { type CurrentState, sentOutcome } from '../lib/sync-center';
import {
  type OwnerState,
  type SyncSnapshot,
  type SyncViewProps,
  SyncCenterView,
  openSync,
  resultText,
  toldText,
  snapshotOf,
} from './sync-center';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const A = '44444444-4444-4444-8444-444444444444';
const OP = '11111111-1111-4111-8111-111111111111';
const CORR = '22222222-2222-4222-8222-222222222222';

const noop = () => undefined;
const handlers = {
  sendNow: noop,
  reapply: noop,
  askRemove: noop,
  cancelRemove: noop,
  remove: noop,
  forget: noop,
  checkAgain: noop,
};
const operation: OfflineOperation = {
  operation_id: OP,
  operation_type: 'service.record_finding',
  operation_version: 1,
  entity_type: 'WorkOrder',
  entity_id: WORK_ORDER,
  expected_entity_version: 4,
  created_at: '2030-01-05T15:00:00.000Z',
  payload: {
    expected_version: 4,
    description: 'Water stain behind the heater',
    observed_at: '2030-01-05T15:00:00.000Z',
    supersedes_finding_id: null,
  },
  subject_id: REQUEST,
  owner_id: A,
  correlation_id: CORR,
  status: 'QUEUED',
};
const answer = (over: Partial<LoggedAnswer> = {}): LoggedAnswer => ({
  operationId: OP,
  subjectId: REQUEST,
  ownerId: A,
  entityId: WORK_ORDER,
  correlationId: CORR,
  operationType: 'service.record_finding',
  queuedAt: '2030-01-05T15:00:00.000Z',
  replay: 'CONFLICT',
  settled: { kind: 'changed' },
  words: { text: 'Cracked flue collar', correcting: null },
  seq: 1,
  ...over,
});
const EMPTY: SyncSnapshot = {
  waiting: { operations: [], hidden: false, others: false },
  unconfirmed: { items: [], hidden: false, others: false },
  answers: [],
};
const server: OwnerState = { kind: 'server', id: A };
const current = (canRecord: boolean): CurrentState => ({
  kind: 'read',
  answer: {
    kind: 'findings',
    view: {
      workOrderId: WORK_ORDER,
      findings: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          text: 'Recorded elsewhere',
          observedAt: '2030-01-05T15:00:00Z',
          recordedAt: '2030-01-05T15:01:00Z',
          corrects: null,
        },
      ],
      version: 6,
      canRecord,
      correctable: [],
      canAccept: false,
    },
  },
});
const render = (over: Partial<SyncViewProps> = {}) =>
  renderToStaticMarkup(
    <SyncCenterView
      owner={server}
      snapshot={EMPTY}
      current={{}}
      lastTry={() => undefined}
      told={undefined}
      confirming={undefined}
      handlers={handlers}
      {...over}
    />,
  );

describe('the Sync Center view (FIX-TECH-017)', () => {
  it('nothing held: says nothing is waiting, and draws no group, no photo, told or checklist row', () => {
    const out = render();
    expect(out).toContain('Nothing on this device is waiting to be sent or confirmed.');
    expect(out).not.toMatch(/data-testid="sync-(waiting|unconfirmed|review|confirmed)"/);
    expect(out).not.toMatch(/photo|upload|evidence|\bnotes?\b|checklist/i);
  });

  it('AC-1: a queued finding is listed with its words, its time and Send now; a last try is worded', () => {
    const out = render({
      snapshot: { ...EMPTY, waiting: { operations: [operation], hidden: false, others: false } },
      lastTry: () => 'The last try got no answer, so it may or may not have been saved.',
    });
    expect(out).toContain('Not sent to Fixora yet');
    expect(out).toContain('data-testid="sync-waiting-text">Water stain behind the heater<');
    expect(out).toContain('Sat, Jan 5, 9:00 AM CST');
    expect(out).toContain('data-testid="sync-send-now"');
    expect(out).toContain('may or may not');
    expect(out).toContain(`href="/jobs/${REQUEST}/findings"`);
    expect(out).not.toContain('Nothing on this device is waiting');
  });

  it('a finding the device never confirmed is said to wait for a tap', () => {
    const waiting = { operations: [operation], hidden: false, others: false };
    const snapshot = { ...EMPTY, waiting };
    const out = render({ snapshot, stands: () => 'provisional' });
    expect(out).toContain('data-testid="sync-waiting-by-tap"');
    expect(out).toContain('the app does not send it by itself');
    expect(out).toContain('One that says so below goes only when you press Send now.');
    const plain = render({ snapshot });
    expect(plain).not.toContain('sync-waiting-by-tap');
    expect(plain).not.toContain('One that says so below');
    const pageOnly = render({ snapshot, stands: () => 'memory' });
    expect(pageOnly).toContain('kept on this page only');
    expect(pageOnly).not.toContain('kept on this device at');
    expect(render({ snapshot, stands: () => 'suspended' })).toContain('may still send it');
  });

  it('Send now refused offline says nothing was sent', () => {
    const out = render({
      snapshot: { ...EMPTY, waiting: { operations: [operation], hidden: false, others: false } },
      told: 'offline',
    });
    expect(out).toContain('This device is offline, so nothing was sent.');
    expect(toldText('offline')).toBe('This device is offline, so nothing was sent.');
  });

  it('AC-1: an unconfirmed send is listed with its screen, never with a send control of its own, and can be forgotten after a confirmation', () => {
    const over: Partial<SyncViewProps> = {
      snapshot: {
        ...EMPTY,
        unconfirmed: {
          items: [
            {
              key: 'action:k',
              store: 'action',
              action: 'reschedule',
              label: 'Rescheduling an appointment',
              createdAt: Date.parse('2030-01-05T15:00:00Z'),
              href: '/schedule/x',
            },
          ],
          hidden: false,
          others: false,
        },
      },
    };
    const out = render(over);
    expect(out).toContain('Sent, but not confirmed by Fixora');
    expect(out).toContain('Rescheduling an appointment');
    expect(out).toContain('href="/schedule/x"');
    const group = /data-testid="sync-unconfirmed"[\s\S]*?<\/section>/.exec(out)?.[0] ?? '';
    // its only control drops it from the device
    expect(group.match(/<button/g)).toHaveLength(1);
    expect(group).toContain('data-testid="sync-forget"');
    expect(group).not.toContain('data-testid="sync-forget-confirm"');
    const asked = render({ ...over, confirming: 'action:k' });
    expect(asked).toContain('data-testid="sync-forget-confirm"');
    expect(asked).toContain('If Fixora already took it, it stays done');
    expect(asked).not.toContain('data-testid="sync-forget"');
    expect(toldText('forgotten')).toContain('If Fixora already took it, it stays done.');
  });

  it('no unsynced item hidden: with no owner known, it says the device holds work it cannot show', () => {
    const out = render({
      owner: { kind: 'unknown', reference: 'ref-9' },
      snapshot: { ...EMPTY, waiting: { operations: [], hidden: true, others: false } },
    });
    expect(out).toContain('This device holds work that Fixora has not confirmed');
    expect(out).toContain('ref-9');
    expect(out).not.toContain('Nothing on this device is waiting');
  });

  it('a remembered owner (Fixora not reachable) is said', () => {
    expect(render({ owner: { kind: 'memory', id: A, reference: 'r' } })).toContain(
      'Fixora could not be reached, so this is what this device holds now.',
    );
  });

  it('AC-2: a conflict shows Fixora’s record now, keeps the words, and offers them back when Fixora takes a finding', () => {
    const out = render({
      snapshot: { ...EMPTY, answers: [answer()] },
      current: { [OP]: current(true) },
    });
    expect(out).toContain('The job changed before your finding was sent');
    expect(out).toContain('data-testid="sync-review-text">Cracked flue collar<');
    expect(out).toContain('This device no longer keeps them');
    expect(out).toContain('data-testid="sync-current-finding">Recorded elsewhere<');
    expect(out).toContain('Fixora takes a new finding on this job now.');
    expect(out).toContain('data-testid="sync-reapply"');
    expect(out).toContain('data-escalate="help"');
    expect(out).toContain(CORR);
  });

  it('AC-3: a refusal (403) offers no reapply; a person is the only path, with the reference', () => {
    const out = render({
      snapshot: {
        ...EMPTY,
        answers: [answer({ replay: 'REJECTED', settled: { kind: 'forbidden' } })],
      },
      current: { [OP]: current(true) },
    });
    expect(out).toContain('Fixora did not let you record this finding');
    expect(out).not.toContain('data-testid="sync-reapply"');
    expect(out).toContain('data-escalate="person"');
    expect(out).toContain('A person needs to look at this.');
    expect(out).toContain('Cracked flue collar');
  });

  it('AC-3: a conflict while Fixora takes no finding now offers no reapply', () => {
    const out = render({
      snapshot: { ...EMPTY, answers: [answer()] },
      current: { [OP]: current(false) },
    });
    expect(out).not.toContain('data-testid="sync-reapply"');
    expect(out).toContain('Fixora does not take a finding on this job now.');
    expect(out).toContain('data-escalate="person"');
  });

  it('removing an answer asks first, in place, and says the words go', () => {
    const asking = render({ snapshot: { ...EMPTY, answers: [answer()] }, confirming: OP });
    expect(asking).toContain('Your words are kept nowhere else');
    expect(asking).toContain('data-testid="sync-remove-yes"');
    expect(asking).not.toContain('data-testid="sync-remove"');
  });

  it('a commit is listed as confirmed, with no words', () => {
    const out = render({
      snapshot: {
        ...EMPTY,
        answers: [answer({ replay: 'COMMITTED', settled: { kind: 'saved' }, words: null })],
      },
    });
    expect(out).toContain('Confirmed by Fixora');
    expect(out).not.toContain('Needs your review');
    expect(out).not.toContain('Cracked flue collar');
  });

  it('the snapshot keeps the owner’s answers only when the owner is known', () => {
    const queue = {
      list: () => [],
      hasAny: () => false,
      hasReadable: () => false,
      canRead: () => true,
    };
    const none = {
      list: () => [],
      hasAny: () => false,
      forget: () => true,
      holds: () => false,
      canRead: () => true,
    };
    const stores = {
      finding: none,
      scope: none,
      scopeChange: none,
      part: none,
      task: none,
      action: none,
      offer: none,
    };
    const mine = answer();
    const theirs = answer({ operationId: 'x', ownerId: 'someone-else' });
    expect(snapshotOf(stores, queue, [mine, theirs], A).answers).toEqual([mine]);
    expect(snapshotOf(stores, queue, [mine, theirs], undefined).answers).toHaveLength(2);
  });

  it('a device that cannot be read is said so, never "Nothing is waiting"', () => {
    const out = render({ snapshot: { ...EMPTY, unread: true } });
    expect(out).toContain('data-testid="sync-unread"');
    expect(out).toContain('cannot read what it keeps right now');
    expect(out).not.toContain('Nothing on this device is waiting');
    expect(render({ snapshot: EMPTY })).not.toContain('sync-unread');
  });

  it('MINOR-2: another sign-in’s work on the device: a neutral line, never "Nothing is waiting"', () => {
    const out = render({
      snapshot: { ...EMPTY, waiting: { operations: [], hidden: false, others: true } },
    });
    expect(out).toContain('This device also holds work kept under another sign-in.');
    expect(out).not.toContain('Nothing on this device is waiting');
    const unconfirmedOthers = render({
      snapshot: { ...EMPTY, unconfirmed: { items: [], hidden: false, others: true } },
    });
    expect(unconfirmedOthers).toContain('data-testid="sync-others"');
    expect(unconfirmedOthers).not.toContain('data-testid="sync-empty"');
  });

  it('MINOR-4: while Fixora’s record is read, the item says neither "a person" nor offers the words back', () => {
    const out = render({ snapshot: { ...EMPTY, answers: [answer()] }, current: {} });
    expect(out).toContain('data-escalate="pending"');
    expect(out).not.toContain('A person needs to look at this.');
    expect(out).not.toContain('data-testid="sync-reapply"');
  });

  it('MINOR-3: Send now that sent nothing says so, never "Sending finished"', () => {
    // nothing sent while something still waits: the owner could not be read (or the sign-in changed)
    expect(sentOutcome([], 1)).toBe('not_sent');
    // second review MINOR-4: nothing left to send (another tab sent it) is not an owner failure
    expect(sentOutcome([], 0)).toBe('nothing_left');
    // a round of retryable tries only confirmed nothing: never "Sending finished"
    expect(sentOutcome([{ replay: 'RETRYABLE_FAILURE' }], 1)).toBe('no_answer');
    expect(sentOutcome([{ replay: 'RETRYABLE_FAILURE' }, { replay: 'COMMITTED' }], 0)).toBe('done');
    expect(resultText('no_answer')).not.toContain('Sending finished');
    expect(resultText('no_answer')).toContain('no definite answer');
    expect(resultText('nothing_left')).not.toContain('who is signed in');
    expect(resultText('nothing_left')).toContain('Nothing was waiting any more');
    const out = render({
      snapshot: { ...EMPTY, waiting: { operations: [operation], hidden: false, others: false } },
      told: 'not_sent',
    });
    expect(out).toContain('Nothing was sent.');
    expect(out).not.toContain('Sending finished');
    expect(resultText('removed')).toBe('Removed from this list.');
  });

  it('MINOR-5: the result line is focusable (it takes focus after an action)', () => {
    const out = render({ told: 'removed' });
    expect(out).toContain('tabindex="-1"');
    expect(out).toContain('data-testid="sync-result"');
    const confirm = render({ snapshot: { ...EMPTY, answers: [answer()] }, confirming: OP });
    expect(confirm).toMatch(/data-testid="sync-remove-confirm" tabindex="-1"/);
  });
});

describe('MINOR-6: opening the page sends nothing (openSync, the whole of the mount-time work)', () => {
  const fakeReplayer = () => {
    const calls: string[] = [];
    return {
      calls,
      replayer: {
        replay: () => {
          calls.push('replay');
          throw new Error('opening the Sync Center must not replay');
        },
        rememberOwner: (id: string) => {
          calls.push(`remember:${id}`);
        },
        knownOwner: () => A,
      },
    };
  };
  const session = { withRenewal: <T,>(run: () => Promise<T>) => run() };
  const reporter = { report: () => undefined };

  it('reads the owner only; never calls replay; remembers the owner the server named', async () => {
    const { calls, replayer } = fakeReplayer();
    const seen: string[] = [];
    const api = {
      call: (operation: string) => {
        seen.push(operation);
        return Promise.resolve({
          ok: true,
          status: 200,
          replayed: false,
          correlationId: 'c',
          data: { user_id: A, memberships: [] },
        });
      },
    };
    const owner = await openSync({
      api: api as never,
      session: session,
      reporter,
      replayer,
      correlationId: 'c',
    });
    expect(owner).toEqual({ kind: 'server', id: A });
    expect(seen).toEqual(['getOrganizationMemberships']);
    expect(calls).toEqual([`remember:${A}`]);
  });

  it('the owner read failing falls back to the session’s owner, still without a replay', async () => {
    const { calls, replayer } = fakeReplayer();
    const api = {
      call: () =>
        Promise.resolve({
          ok: false,
          failure: { kind: 'network', correlationId: 'ref-3' },
        }),
    };
    const owner = await openSync({
      api: api as never,
      session: session,
      reporter,
      replayer,
      correlationId: 'c',
    });
    expect(owner).toEqual({ kind: 'memory', id: A, reference: 'ref-3' });
    expect(calls).toEqual([]);
  });
});
