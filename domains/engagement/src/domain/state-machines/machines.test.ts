import { describe, expect, test } from 'vitest';

import {
  NOTIFICATION_STATES,
  NO_FEEDBACK_ANSWERS,
  REFERRAL_STATES,
  REFERRAL_STATES_NOT_BUILT,
  REVIEW_STATES,
  REVIEW_STATES_NOT_APPLICABLE,
  type NotificationState,
  type ReferralState,
} from '../value-objects/vocabulary.js';
import {
  RETRY_POLICY,
  attempts,
  eligibleFacts,
  ineligibleFacts,
  notification,
  outcome,
  promotionalNotification,
  referral,
  review,
  templateVersion,
} from './fixtures.test-support.js';
import {
  abandonRetry,
  dispatchNotification,
  failNotification,
  queueNotification,
  recordDelivered,
  recordDeliveryFailed,
  refusePromotional,
  resendNotification,
  scheduleRetry,
} from './notification-operations.js';
import { attributeReferral, markReferralShared } from './referral-operations.js';
import { submitReview } from './review-operations.js';
import {
  amendedSpecificationEdges,
  amendmentEdges,
  edgesOf,
  specificationEdges,
} from './spec-states.test-support.js';
import {
  MACHINES,
  type MachineDefinition,
  NOTIFICATION_MACHINE,
  NOTIFICATION_OPERATIONS,
  type NotificationOperation,
  REFERRAL_MACHINE,
  REFERRAL_OPERATIONS,
  type ReferralOperation,
  REVIEW_MACHINE,
  isLegalMove,
} from './transitions.js';

/**
 * The mechanical guards of FIX-ENG-003 (plan section 6, AC-1). Derived from specification section 5
 * and its dated amendments, not from a list in this file:
 *  - the notification table's (from, to) pairs EQUAL the arrows of section 5 plus the amendment of
 *    2026-11-24; the review table's equal section 5's minus exactly the arrows into the states
 *    OD-W7-06 option A makes not applicable;
 *  - every (state, operation) pair is driven through the REAL operation, with context that satisfies
 *    every other rule, so a refusal can only be the table's: it moves exactly where the table has a
 *    row and refuses with `ENGAGEMENT_INVALID_STATE_TRANSITION` everywhere else;
 *  - every (from, to) state pair is asserted legal or refused.
 */

const NOTIFICATION_EDGES = amendedSpecificationEdges('Notification');

describe('the notification machine is exactly specification section 5 as amended', () => {
  test('section 5 draws six arrows; the failure branch starts at SENT (the requirement reading)', () => {
    expect([...specificationEdges('Notification')].sort()).toEqual(
      [
        'CREATED>QUEUED',
        'QUEUED>SENT',
        'SENT>DELIVERED',
        'SENT>FAILED',
        'FAILED>RETRYING',
        'RETRYING>FAILED_FINAL',
      ].sort(),
    );
  });

  test('the amendments add exactly RETRYING>SENT and FAILED>FAILED_FINAL (2026-11-24, D-3) and QUEUED>FAILED_FINAL (2026-12-02, FIX-ENG-007 D-7)', () => {
    expect([...amendmentEdges('Notification')].sort()).toEqual(
      ['FAILED>FAILED_FINAL', 'RETRYING>SENT', 'QUEUED>FAILED_FINAL'].sort(),
    );
    expect(amendmentEdges('Review')).toEqual([]);
    expect(NOTIFICATION_EDGES).toHaveLength(9);
  });

  test('the table moves along exactly the amended arrows, one operation per arrow', () => {
    const table = NOTIFICATION_MACHINE.transitions.map((t) => `${t.from}>${t.to}`);
    expect(new Set(table).size).toBe(table.length);
    expect([...table].sort()).toEqual([...NOTIFICATION_EDGES].sort());
  });

  test('the states are the specification states; nothing leaves DELIVERED or FAILED_FINAL; QUEUED leads to SENT, or to FAILED_FINAL for a refused promotional notice only (OD-ENG-003-01; FIX-ENG-007 D-7)', () => {
    const states = new Set(NOTIFICATION_EDGES.flatMap((e) => e.split('>')));
    expect([...NOTIFICATION_MACHINE.states].sort()).toEqual([...states].sort());
    for (const terminal of ['DELIVERED', 'FAILED_FINAL']) {
      expect(NOTIFICATION_EDGES.filter((e) => e.startsWith(`${terminal}>`))).toEqual([]);
    }
    expect(NOTIFICATION_EDGES.filter((e) => e.startsWith('QUEUED>')).sort()).toEqual([
      'QUEUED>FAILED_FINAL',
      'QUEUED>SENT',
    ]);
    // DELIVERED is entered only from SENT (section 17)
    expect(NOTIFICATION_EDGES.filter((e) => e.endsWith('>DELIVERED'))).toEqual(['SENT>DELIVERED']);
  });

  test('the parser reads a branch drawn one column left of its state, and fails on one under no state', () => {
    expect([...edgesOf('A_A -> BB_B\n      \\-> CC')]).toEqual(['A_A>BB_B', 'BB_B>CC']);
    expect(() => edgesOf('AA -> BB\n         \\-> CC')).toThrow(/no state above/);
  });
});

describe('the review machine is section 5 minus MODERATED and PUBLISHED (OD-W7-06 option A, D-11)', () => {
  test('section 5 draws REQUESTED>SUBMITTED and SUBMITTED>MODERATED/PUBLISHED; only the first is built', () => {
    const drawn = specificationEdges('Review');
    expect([...drawn].sort()).toEqual(
      ['REQUESTED>SUBMITTED', 'SUBMITTED>MODERATED', 'SUBMITTED>PUBLISHED'].sort(),
    );
    const applicable = drawn.filter((e) =>
      e.split('>').every((s) => (REVIEW_STATES as readonly string[]).includes(s)),
    );
    const removed = drawn.filter((e) => !applicable.includes(e));
    expect(removed.map((e) => e.split('>')[1]).sort()).toEqual(
      [...REVIEW_STATES_NOT_APPLICABLE].sort(),
    );
    expect(REVIEW_MACHINE.transitions.map((t) => `${t.from}>${t.to}`)).toEqual(applicable);
  });

  test('the referral machine is section 5 and its amendment minus QUALIFIED and EXPIRED (FIX-ENG-008 D-3; OD-W9-09 option B)', () => {
    const drawn = specificationEdges('Referral');
    expect([...drawn].sort()).toEqual(
      ['CREATED>SHARED', 'SHARED>ATTRIBUTED', 'ATTRIBUTED>QUALIFIED', 'ATTRIBUTED>EXPIRED'].sort(),
    );
    // the dated amendment adds the attribution of a link passed on without the share sheet
    expect(amendmentEdges('Referral')).toEqual(['CREATED>ATTRIBUTED']);
    const all = amendedSpecificationEdges('Referral');
    const built = all.filter((e) =>
      e.split('>').every((s) => (REFERRAL_STATES as readonly string[]).includes(s)),
    );
    expect(
      all
        .filter((e) => !built.includes(e))
        .map((e) => e.split('>')[1])
        .sort(),
    ).toEqual([...REFERRAL_STATES_NOT_BUILT].sort());
    expect(REFERRAL_MACHINE.transitions.map((t) => `${t.from}>${t.to}`).sort()).toEqual(
      [...built].sort(),
    );
  });

  test('the three machines are Notification, Review and Referral (FIX-ENG-008)', () => {
    expect(MACHINES.map((m) => m.aggregate)).toEqual(['Notification', 'Review', 'Referral']);
  });
});

describe('every machine is well formed', () => {
  const machines = MACHINES.map(
    (m) => [m.aggregate, m] as [string, MachineDefinition<string, string>],
  );

  test.each(machines)(
    '%s: every state is initial or entered; the initial state is entered by none',
    (_name, machine) => {
      for (const state of machine.states) {
        const entered = machine.transitions.some((t) => t.to === state);
        expect(entered || state === machine.initial, state).toBe(true);
      }
      expect(machine.transitions.filter((t) => t.to === machine.initial)).toEqual([]);
    },
  );

  test.each(machines)(
    '%s: every state is exactly one of left-by-a-row and terminal',
    (_name, machine) => {
      for (const state of machine.states) {
        const left = machine.transitions.some((t) => t.from === state);
        expect(left !== machine.terminal.includes(state), state).toBe(true);
      }
    },
  );

  test.each(machines)(
    '%s: no row repeats a (state, operation) pair, none loops, every state is known',
    (_name, machine) => {
      const pairs = machine.transitions.map((t) => `${t.from}|${t.operation}`);
      expect(new Set(pairs).size).toBe(pairs.length);
      for (const t of machine.transitions) {
        expect(machine.states).toContain(t.from);
        expect(machine.states).toContain(t.to);
        expect(t.from).not.toBe(t.to);
      }
    },
  );

  test('the machines hold the FIX-ENG-001 vocabularies; terminal sets and initial states are as planned', () => {
    expect(NOTIFICATION_MACHINE.states).toBe(NOTIFICATION_STATES);
    expect(REVIEW_MACHINE.states).toBe(REVIEW_STATES);
    expect(REFERRAL_MACHINE.states).toBe(REFERRAL_STATES);
    expect([...REFERRAL_MACHINE.terminal]).toEqual(['ATTRIBUTED']);
    expect(REFERRAL_MACHINE.initial).toBe('CREATED');
    expect([...NOTIFICATION_MACHINE.terminal]).toEqual(['DELIVERED', 'FAILED_FINAL']);
    expect([...REVIEW_MACHINE.terminal]).toEqual(['SUBMITTED']);
    expect([NOTIFICATION_MACHINE.initial, REVIEW_MACHINE.initial]).toEqual([
      'CREATED',
      'REQUESTED',
    ]);
  });
});

// Drivers: every operation with context that satisfies every other rule. A Record keyed by the
// operation union fails to compile when an operation is added without a driver.
const send = (outcomes: (string | null)[]) => ({
  templateVersion: templateVersion(),
  attempts: attempts(...outcomes),
  facts: eligibleFacts(),
  retryPolicy: RETRY_POLICY,
});
const driveNotification: Record<NotificationOperation, (s: NotificationState) => unknown> = {
  queueNotification: (s) => queueNotification(notification(s)),
  dispatchNotification: (s) => dispatchNotification(notification(s), send([null])),
  recordDelivered: (s) => recordDelivered(notification(s), { attempts: attempts('DELIVERED') }),
  recordDeliveryFailed: (s) =>
    recordDeliveryFailed(notification(s), { attempts: attempts('FAILED_TRANSIENT') }),
  scheduleRetry: (s) =>
    scheduleRetry(notification(s), {
      attempts: attempts('FAILED_TRANSIENT'),
      retryPolicy: RETRY_POLICY,
    }),
  resendNotification: (s) => resendNotification(notification(s), send(['FAILED_TRANSIENT', null])),
  abandonRetry: (s) => abandonRetry(notification(s), { facts: ineligibleFacts() }),
  refusePromotional: (s) =>
    refusePromotional(promotionalNotification(s), { facts: { mode: 'OFF' } }),
  failNotification: (s) =>
    failNotification(notification(s), {
      attempts: attempts('FAILED_PERMANENT'),
      retryPolicy: RETRY_POLICY,
    }),
};

describe('every (state, operation) pair is driven through the real operation', () => {
  test('Notification: 7 states x 9 operations, 9 legal, 54 refused', () => {
    expect(Object.keys(driveNotification).sort()).toEqual([...NOTIFICATION_OPERATIONS].sort());
    let legal = 0;
    let refused = 0;
    for (const state of NOTIFICATION_MACHINE.states) {
      for (const operation of NOTIFICATION_OPERATIONS) {
        const row = NOTIFICATION_MACHINE.transitions.find(
          (t) => t.from === state && t.operation === operation,
        );
        const result = outcome(() => driveNotification[operation](state));
        if (row === undefined) {
          expect(result, `${state} x ${operation} must be refused`).toBe(
            'ENGAGEMENT_INVALID_STATE_TRANSITION',
          );
          refused += 1;
        } else {
          expect(result, `${state} x ${operation} must move to ${row.to}`).toBe(row.to);
          legal += 1;
        }
      }
    }
    expect({ legal, refused }).toEqual({ legal: 9, refused: 54 });
  });

  test('Review: 2 states x 1 operation; the one row moves REQUESTED to SUBMITTED (FIX-HO-014 Part 4), SUBMITTED is terminal', () => {
    const at = new Date('2026-12-01T10:00:00.000Z');
    expect(submitReview(review('REQUESTED'), NO_FEEDBACK_ANSWERS, at).change.state).toBe(
      'SUBMITTED',
    );
    expect(outcome(() => submitReview(review('SUBMITTED'), NO_FEEDBACK_ANSWERS, at))).toBe(
      'ENGAGEMENT_INVALID_STATE_TRANSITION',
    );
  });

  test('Referral: 3 states x 2 operations, 3 legal, 3 refused; each legal move writes its own instant once (FIX-ENG-008 D-3)', () => {
    const at = new Date('2026-12-02T10:00:00.000Z');
    const drive: Record<ReferralOperation, (s: ReferralState) => unknown> = {
      markReferralShared: (s) => markReferralShared(referral(s), at),
      attributeReferral: (s) => attributeReferral(referral(s), at),
    };
    expect(Object.keys(drive).sort()).toEqual([...REFERRAL_OPERATIONS].sort());
    let legal = 0;
    let refused = 0;
    for (const state of REFERRAL_MACHINE.states) {
      for (const operation of REFERRAL_OPERATIONS) {
        const row = REFERRAL_MACHINE.transitions.find(
          (t) => t.from === state && t.operation === operation,
        );
        const result = outcome(() => drive[operation](state));
        if (row === undefined) {
          expect(result, `${state} x ${operation}`).toBe('ENGAGEMENT_INVALID_STATE_TRANSITION');
          refused += 1;
        } else {
          expect(result, `${state} x ${operation}`).toBe(row.to);
          legal += 1;
        }
      }
    }
    expect({ legal, refused }).toEqual({ legal: 3, refused: 3 });
    const shared = markReferralShared(referral('CREATED'), at);
    expect(shared.change).toEqual({
      id: referral().id,
      state: 'SHARED',
      sharedAt: at,
      attributedAt: null,
      version: 2,
    });
    expect(Object.isFrozen(shared.change)).toBe(true);
    // an attribution keeps the share instant already written and never invents one
    expect(attributeReferral(referral('SHARED'), at).change).toMatchObject({
      state: 'ATTRIBUTED',
      sharedAt: referral('SHARED').sharedAt,
      attributedAt: at,
    });
    expect(attributeReferral(referral('CREATED'), at).change).toMatchObject({
      sharedAt: null,
      attributedAt: at,
    });
    expect(() => markReferralShared(referral(), new Date(Number.NaN))).toThrow(TypeError);
    expect(() => attributeReferral({ ...referral(), version: 0 }, at)).toThrow(TypeError);
  });

  test('every state pair of the three machines is legal exactly where an independent source says', () => {
    const expected: Record<string, ReadonlySet<string>> = {
      Notification: new Set(NOTIFICATION_EDGES),
      // plan section 3, written out
      Review: new Set(['REQUESTED>SUBMITTED']),
      // FIX-ENG-008 plan D-3, written out
      Referral: new Set(['CREATED>SHARED', 'CREATED>ATTRIBUTED', 'SHARED>ATTRIBUTED']),
    };
    let seen = 0;
    let legal = 0;
    for (const machine of MACHINES as readonly MachineDefinition<string, string>[]) {
      const pairs = expected[machine.aggregate];
      if (pairs === undefined) throw new Error(`no source for ${machine.aggregate}`);
      for (const from of machine.states) {
        for (const to of machine.states) {
          const isExpected = pairs.has(`${from}>${to}`);
          expect(isLegalMove(machine, from, to), `${machine.aggregate} ${from}>${to}`).toBe(
            isExpected,
          );
          seen += 1;
          if (isExpected) legal += 1;
        }
      }
    }
    expect(seen).toBe(7 ** 2 + 2 ** 2 + 3 ** 2);
    expect(legal).toBe(9 + 1 + 3);
  });

  test('the state is checked first: a pair the table does not hold is refused as such whatever the other inputs', () => {
    // inputs that would also fail every guard: no attempt, ineligible facts, no policy
    const failing = {
      templateVersion: templateVersion({ id: notification().id }),
      attempts: [],
      facts: ineligibleFacts(),
      retryPolicy: null,
    };
    const ops: Record<NotificationOperation, (s: NotificationState) => unknown> = {
      queueNotification: (s) => queueNotification(notification(s)),
      dispatchNotification: (s) => dispatchNotification(notification(s), failing),
      recordDelivered: (s) => recordDelivered(notification(s), failing),
      recordDeliveryFailed: (s) => recordDeliveryFailed(notification(s), failing),
      scheduleRetry: (s) => scheduleRetry(notification(s), failing),
      resendNotification: (s) => resendNotification(notification(s), failing),
      abandonRetry: (s) => abandonRetry(notification(s), { facts: eligibleFacts() }),
      refusePromotional: (s) => refusePromotional(promotionalNotification(s), failing),
      failNotification: (s) => failNotification(notification(s), failing),
    };
    let refused = 0;
    for (const state of NOTIFICATION_MACHINE.states) {
      for (const operation of NOTIFICATION_OPERATIONS) {
        const legal = NOTIFICATION_MACHINE.transitions.some(
          (t) => t.from === state && t.operation === operation,
        );
        if (legal) continue;
        expect(
          outcome(() => ops[operation](state)),
          `${state} x ${operation}`,
        ).toBe('ENGAGEMENT_INVALID_STATE_TRANSITION');
        refused += 1;
      }
    }
    expect(refused).toBe(54);
  });

  test('a refusal names the machine, the state and the operation, and nothing else', () => {
    try {
      queueNotification(notification('DELIVERED'));
      expect.unreachable();
    } catch (error) {
      expect((error as { details?: unknown }).details).toEqual({
        aggregate: 'Notification',
        from: 'DELIVERED',
        operation: 'queueNotification',
      });
    }
  });

  test('a legal move returns the change under the version read and one record', () => {
    const n = notification('CREATED');
    const { change, transition } = queueNotification(n);
    expect(change).toEqual({ id: n.id, state: 'QUEUED', version: 4 });
    expect(Object.isFrozen(change)).toBe(true);
    expect(transition).toEqual({
      aggregate: 'Notification',
      operation: 'queueNotification',
      aggregateId: n.id,
      versionRead: 4,
      from: 'CREATED',
      to: 'QUEUED',
    });
  });
});
