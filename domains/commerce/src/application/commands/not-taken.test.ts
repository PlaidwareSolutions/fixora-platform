import type { Transaction } from '@fixora/platform-database';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { Payment, ProviderCallIntent } from '../../domain/aggregates/model.js';
import { requestInTheWay } from './earlier-requests.js';
import { needsEveryHold } from './every-hold.js';
import { isReadLateEnough, isSaidToHaveArrived, notTakenStanding } from './not-taken.js';
import { isOwnHoldSaidChargedByOther } from './provider-record.js';
import { wasRefundSaidPaid } from './refund-record.js';

/**
 * Two people may end a request that never arrived only while nothing at all says that it did (NT-4, NT-6). In a
 * real case several signs come together, so one alone would never be missed there: each is asked for here by
 * itself, with every other one quiet.
 */
const said = vi.hoisted(() => ({
  uncompared: undefined as { conflict: boolean } | undefined,
  lastShown: null as string | null,
  doubts: [] as string[],
  own: [] as { state: string; providerReference?: string | null; savedOrder?: number }[],
  recorded: 'UNKNOWN',
  /** What its number had carried, when that was another kind of request. */
  carried: null as string | null,
  ownAnswer: null as string | null,
  attempts: 1,
  shownPaid: null as string | null,
  /** What the same read showed of the request for a hold (G-COM-005-44). */
  holdShown: null as string | null,
  answerExpected: false,
  inRepeatWindow: false,
  until: new Date('2026-12-29T09:00:00.000Z'),
  isRecorded: true,
  answerPossibleUntil: new Date('2026-12-29T08:00:00.000Z'),
  chargeReported: false,
  holdReportedCharged: false,
  everCharged: false,
}));

vi.mock('@fixora/platform-payments', async (original) => ({
  ...(await original<object>()),
  readUncomparedAnswer: () => Promise.resolve(said.uncompared),
  closedCallLastShown: () => Promise.resolve(said.lastShown),
  closedCallDoubts: () => Promise.resolve(said.doubts),
  listOwnAnswers: () => Promise.resolve(said.own),
  isPaymentCallInRepeatWindow: () => Promise.resolve(said.inRepeatWindow),
  paymentCallRepeatableUntil: () => Promise.resolve(said.isRecorded ? said.until : undefined),
  readPaymentCall: () =>
    Promise.resolve({ status: said.recorded, operation: said.carried ?? asked.kind }),
  latestClosedCallRead: () =>
    Promise.resolve(
      said.shownPaid === null
        ? undefined
        : {
            finding: 'SUCCEEDED',
            holdShown: said.holdShown,
            fact: { outcome: 'CONFIRMED', providerReference: said.shownPaid },
            otherRefund: null,
          },
    ),
  readPaymentCallStanding: () =>
    Promise.resolve({
      ownAnswer: said.ownAnswer,
      attempts: said.attempts,
      settledAfterLoss: false,
      answerExpected: said.answerExpected,
      answerPossibleUntil: said.answerPossibleUntil,
    }),
}));
vi.mock('./capture-attempts.js', async (original) => ({
  ...(await original<object>()),
  itemsAbout: () => Promise.resolve([]),
  isChargeReported: () => Promise.resolve(said.chargeReported),
}));
vi.mock('./provider-record.js', async (original) => ({
  ...(await original<object>()),
  isHoldReportedCharged: () => Promise.resolve(said.holdReportedCharged),
}));
vi.mock('./ended-payments.js', async (original) => ({
  ...(await original<object>()),
  isEverSaidCharged: () => Promise.resolve(said.everCharged),
}));

const asked = vi.hoisted(() => ({ kind: '' }));
const QUIET = structuredClone(said);
const OPERATION = 'op-1';
const READ_AT = new Date('2026-12-29T10:00:00.000Z');
/** In these tests one number counts the moments: the milliseconds of their time (G-COM-005-39). */
const READ_ORDER = READ_AT.getTime();
const tx = {} as Transaction;
const payment = { id: 'pay-1', provider: 'test' } as Payment;
type Kind = ProviderCallIntent['providerOperation'];

/** What Commerce itself keeps, for one case. */
let kept: {
  /** When a report about the request came, for a question about those since a moment, and the hold it names. */
  reportAt: Date;
  report: boolean;
  reportOf: string | null;
  items: {
    kind: string;
    status: string;
    openedOrder?: number;
    updatedAt?: Date;
    closedOrder?: number;
  }[];
  refundChecks: { operationId: string; refundsShown: string }[];
  state: string;
  unknownRefundAt: Date | null;
  /** The provider's refunds that a report said had failed. */
  reportedFailed: string[];
  refunds: { id: string; status: string; providerReference: string | null }[];
};

beforeEach(() => {
  Object.assign(said, structuredClone(QUIET));
  kept = {
    report: false,
    reportAt: READ_AT,
    reportOf: 'pi_seen',
    items: [],
    refundChecks: [],
    unknownRefundAt: null,
    reportedFailed: [],
    refunds: [],
    state: 'AUTHORIZATION_PENDING',
  };
});

const runtime = () =>
  ({
    providerEvents: {
      hasReportOfCall: (_tx: Transaction, _id: string, since?: number) =>
        Promise.resolve(kept.report && (since === undefined || kept.reportAt.getTime() >= since)),
      hasReportedRefund: () => Promise.resolve(kept.report),
      hasAppliedConfirmation: () => Promise.resolve(false),
      reportedDeclineReferences: () => Promise.resolve(kept.reportedFailed),
      refundsSetAside: () => Promise.resolve([]),
      listRequestReports: () =>
        Promise.resolve(
          kept.report
            ? [
                {
                  outcome: 'CONFIRMED',
                  providerReference: kept.reportOf,
                  amount: null,
                  storedAt: kept.reportAt,
                  storedOrder: kept.reportAt.getTime(),
                },
              ]
            : [],
        ),
      hasUnplacedHoldReport: () => Promise.resolve(false),
      listRefundChecks: () => Promise.resolve(kept.refundChecks),
      latestUnplacedRefundReport: () => Promise.resolve(kept.unknownRefundAt?.getTime() ?? null),
      latestRefundDecline: (_tx: unknown, of: { providerReference: string }) =>
        Promise.resolve(kept.reportedFailed.includes(of.providerReference) ? READ_ORDER : null),
    },
    reconciliation: {
      listItemsOfOperation: () => Promise.resolve(kept.items),
      listReconciliationItemsForPayment: () => Promise.resolve([]),
    },
    intents: {
      listIntentsForPayment: () => Promise.resolve([]),
      listShownHolds: () => Promise.resolve([]),
      latestNotTakenCheck: () =>
        Promise.resolve({ holdGone: true, startedOrder: READ_ORDER, shownHolds: ['pi_seen'] }),
    },
    payments: {
      listAuthorizations: () => Promise.resolve([]),
      listRefunds: () => Promise.resolve(kept.refunds),
      loadPayment: () => Promise.resolve({ state: kept.state }),
    },
    keptHolds: { listFalseChargeReads: () => Promise.resolve([]) },
  }) as never;
const request = (providerOperation: Kind, over: Partial<ProviderCallIntent> = {}) => {
  asked.kind = providerOperation;
  return {
    operationId: OPERATION,
    paymentId: payment.id,
    providerOperation,
    withdrawnAt: null,
    resolution: null,
    notTakenAt: null,
    notTakenOrder: null,
    updatedAt: READ_AT,
    ...over,
  } as ProviderCallIntent;
};
const arrived = (kind: Kind, holdGone = false) =>
  isSaidToHaveArrived(runtime(), tx, payment, request(kind), {
    startedOrder: READ_ORDER,
    nothingTaken: true,
    holdGone,
    shownHolds: [],
  });

describe('the other charge under the number of a charge said that it charged (G-COM-005-29)', () => {
  const EARLIER = READ_ORDER - 1;
  const saidIt = async (
    {
      state = 'SUCCEEDED',
      reference = 'hold-1',
      savedOrder = READ_ORDER,
    }: { state?: string; reference?: string | null; savedOrder?: number } = {},
    since: number | null = null,
    over: Partial<ProviderCallIntent> = {},
  ) => {
    kept.items = [{ kind: 'PROVIDER_CALL_MISMATCH', status: 'RESOLVED' }];
    said.own = [{ state, providerReference: reference, savedOrder }];
    const intent = request('capture', { resolution: 'RECONCILIATION', ...over });
    return isOwnHoldSaidChargedByOther(runtime(), tx, [intent], ['hold-1'], since);
  };

  test('this hold, or none that it names; not another hold, nor a refusal', async () => {
    expect(await saidIt()).toBe(true);
    expect(await saidIt({ reference: null })).toBe(true);
    expect(await saidIt({ reference: 'hold-2' })).toBe(false);
    expect(await saidIt({ state: 'DECLINED' })).toBe(false);
    said.carried = 'authorize';
    expect(await saidIt()).toBe(false);
  });

  test('two people set aside only what was saved before they looked', async () => {
    expect(await saidIt({ savedOrder: EARLIER }, READ_ORDER)).toBe(false);
    expect(await saidIt({ savedOrder: READ_ORDER }, READ_ORDER)).toBe(true);
    expect(await saidIt({ savedOrder: EARLIER }, null, { notTakenOrder: READ_ORDER })).toBe(false);
    expect(await saidIt({ savedOrder: READ_ORDER }, null, { notTakenOrder: READ_ORDER })).toBe(
      true,
    );
  });
});

const KINDS = ['authorize', 'adjustAuthorization', 'capture', 'refund'] as const;
const CONFLICT = { kind: 'PROVIDER_ANSWER_CONFLICT', status: 'RESOLVED' };

describe('each single sign that a request arrived after all is enough (NT-6)', () => {
  test.each(KINDS)('%s: nothing says so', async (kind) => {
    expect(await arrived(kind)).toBe(false);
  });

  test.each(
    (
      [
        ['a report about it', () => (kept.report = true)],
        ['a saved answer that nobody compared yet', () => (said.uncompared = { conflict: true })],
        ['an earlier read that showed it', () => (said.lastShown = 'SUCCEEDED')],
        ['an earlier read that showed it as pending', () => (said.doubts = ['PENDING'])],
        ['a conflict that somebody closed', () => (kept.items = [CONFLICT])],
      ] as const
    ).flatMap(([name, set]) => KINDS.map((kind) => [kind, name, set] as const)),
  )('%s: %s', async (kind, _name, set) => {
    set();
    expect(await arrived(kind)).toBe(true);
  });

  test('an earlier read that showed it as declined: it arrived, and only a refund took nothing then', async () => {
    said.lastShown = 'DECLINED';
    for (const kind of KINDS) expect(await arrived(kind)).toBe(kind !== 'refund');
  });

  test('an answer nobody could read, or one that fits what was known, says nothing', async () => {
    said.doubts = ['UNREADABLE', 'UNKNOWN'];
    said.uncompared = { conflict: false };
    for (const kind of KINDS) expect(await arrived(kind)).toBe(false);
  });

  test('each kind has signs of its own', async () => {
    const only = async (set: () => unknown, kind: Kind, holdGone = false) => {
      Object.assign(said, structuredClone(QUIET));
      set();
      for (const other of KINDS)
        expect(await arrived(other, holdGone && other === kind)).toBe(other === kind);
    };
    await only(() => (said.holdReportedCharged = true), 'authorize');
    await only(() => (said.chargeReported = true), 'capture');
    await only(() => (said.everCharged = true), 'adjustAuthorization', true);
    // the hold of a raise that still stands uncharged answers for itself
    expect(await arrived('adjustAuthorization')).toBe(false);
  });

  test('a refund that was reported as anything but declined, or shown as paid with another amount', async () => {
    kept.report = true;
    expect(await arrived('refund')).toBe(true);
    kept.report = false;
    said.doubts = ['PAID_OTHERWISE'];
    expect(await arrived('refund')).toBe(true);
  });

  test('a refund that nobody knows, reported once the read had begun', async () => {
    kept.unknownRefundAt = new Date(READ_AT.getTime() - 1);
    expect(await arrived('refund')).toBe(false);
    kept.unknownRefundAt = READ_AT;
    expect(await arrived('refund')).toBe(true);
  });

  test('a closed conflict is excused only for a refund whose own list did not agree', async () => {
    kept.items = [CONFLICT];
    const list = (operationId: string, refundsShown: string) => [{ operationId, refundsShown }];
    kept.refundChecks = list(OPERATION, 'DIFFERENT');
    expect(await arrived('refund')).toBe(false);
    for (const kind of ['authorize', 'adjustAuthorization', 'capture'] as const) {
      expect(await arrived(kind)).toBe(true);
    }
    kept.refundChecks = list(OPERATION, 'AS_RECORDED');
    expect(await arrived('refund')).toBe(true);
    kept.refundChecks = list('op-2', 'DIFFERENT');
    expect(await arrived('refund')).toBe(true);
  });
});

describe('when a request can still arrive, and which read counts (NT-4)', () => {
  const standing = () => notTakenStanding(runtime(), tx, request('authorize'));

  test('an answer that may still come, and the time in which it may be sent, each hold it back', async () => {
    expect(await standing()).toBe('ASK');
    said.answerExpected = true;
    expect(await standing()).toBe('TOO_EARLY');
    said.answerExpected = false;
    said.inRepeatWindow = true;
    expect(await standing()).toBe('TOO_EARLY');
  });

  test('the provider answered one of its attempts: it did arrive', async () => {
    said.own = [{ state: 'NOT_APPLIED' }];
    expect(await standing()).toBe('ASK');
    said.own = [{ state: 'NOT_APPLIED' }, { state: 'PENDING' }];
    kept.state = 'AUTHORIZED';
    const raise = () => notTakenStanding(runtime(), tx, request('adjustAuthorization'));
    expect(await raise()).toBe('NO');
    said.own = [{ state: 'NOT_APPLIED' }];
    expect(await raise()).toBe('ASK');
  });

  test('a first hold that did arrive is asked about by every hold of the homeowner (G-COM-005-15)', async () => {
    const every = () => needsEveryHold(runtime(), tx, request('authorize'));
    said.own = [{ state: 'NOT_APPLIED' }];
    expect(await every()).toBe(false);
    said.own = [{ state: 'NOT_APPLIED' }, { state: 'PENDING' }];
    expect(await every()).toBe(true);
    expect(await standing()).toBe('ASK');
    said.inRepeatWindow = true;
    expect(await standing()).toBe('TOO_EARLY');
    // its number had carried another request: that one may have been for somebody else
    kept.items = [{ kind: 'PROVIDER_CALL_MISMATCH', status: 'OPEN' }];
    const used = request('authorize', { resolution: 'RECONCILIATION' });
    expect(await needsEveryHold(runtime(), tx, used)).toBe(false);
  });

  test('its number had carried a request of another kind: that one says nothing about it (G-COM-005-29)', async () => {
    said.carried = 'capture';
    expect(await standing()).toBe('NO');
  });

  test('a charge is asked about only while its payment waits for it, and never once it was taken back', async () => {
    const charge = (over: Partial<ProviderCallIntent> = {}) =>
      notTakenStanding(runtime(), tx, request('capture', over));
    kept.state = 'CAPTURE_PENDING';
    expect(await charge()).toBe('ASK');
    expect(await charge({ withdrawnAt: READ_AT })).toBe('NO');
    for (const state of [
      'AUTHORIZED',
      'CAPTURED',
      'PARTIALLY_REFUNDED',
      'VOID_PENDING',
      'AUTH_FAILED',
    ]) {
      kept.state = state;
      expect(await charge(), state).toBe('NO');
    }
  });

  test('G-COM-005-12 d: only a charge whose own last answer was "declined", after a try that nobody answered', async () => {
    const closed = (kind: Kind) =>
      notTakenStanding(runtime(), tx, request(kind, { resolution: 'RECONCILIATION' }));
    kept.state = 'CAPTURE_PENDING';
    const declinedAgain = {
      recorded: 'DECLINED',
      ownAnswer: 'DECLINED',
      attempts: 2,
      own: [{ state: 'NOT_APPLIED' }, { state: 'DECLINED' }],
    };
    Object.assign(said, declinedAgain);
    expect(await closed('capture')).toBe('ASK');
    // any other kind of request has a way of its own
    expect(await closed('adjustAuthorization')).toBe('NO');
    // still open: it is settled by its own answer
    expect(await notTakenStanding(runtime(), tx, request('capture'))).toBe('NO');
    // declined at its only try: proven
    said.attempts = 1;
    expect(await closed('capture')).toBe('NO');
    // only a report or a read says "declined"
    Object.assign(said, declinedAgain, { ownAnswer: null, own: [{ state: 'NOT_APPLIED' }] });
    expect(await closed('capture')).toBe('NO');
    // another try was answered with something else
    Object.assign(said, declinedAgain, { own: [...declinedAgain.own, { state: 'PENDING' }] });
    expect(await closed('capture')).toBe('NO');
  });

  describe('a refund whose request is closed (RS-8, RS-9)', () => {
    const of = () =>
      notTakenStanding(
        runtime(),
        tx,
        request('refund', { resolution: 'RECONCILIATION', refundId: 'refund-2' }),
      );
    beforeEach(() => {
      kept.refunds = [
        { id: 'refund-1', status: 'COMPLETED', providerReference: 're_1' },
        { id: 'refund-2', status: 'REQUESTED', providerReference: null },
      ];
      Object.assign(said, { recorded: 'DECLINED', ownAnswer: 'DECLINED', attempts: 2 });
      said.own = [{ state: 'NOT_APPLIED' }, { state: 'DECLINED', providerReference: 're_2' }];
    });

    test('a decline of one try says nothing about another kind of request', async () => {
      Object.assign(said, { recorded: 'UNKNOWN', ownAnswer: null, attempts: 2 });
      expect(await of()).toBe('ASK');
      expect(await notTakenStanding(runtime(), tx, request('authorize'))).toBe('NO');
    });

    test('reports under the name of the other refund are left out only once two people ended it (RS-10)', async () => {
      const left: unknown[] = [];
      said.recorded = 'UNKNOWN';
      const events = (setAside: string[]) =>
        ({
          providerEvents: {
            refundsSetAside: () => Promise.resolve(setAside),
            hasReportedRefund: (_tx: unknown, { except }: { except: unknown }) => {
              left.push(except);
              return Promise.resolve(false);
            },
          },
        }) as never;
      await wasRefundSaidPaid(events([]), tx, OPERATION);
      await wasRefundSaidPaid(events(['re_1']), tx, OPERATION);
      expect(left).toEqual([[], ['re_1']]);
    });

    test('declined at its only try: the answer is proof already, also beside another recorded refund', async () => {
      expect(await of()).toBe('ASK');
      said.attempts = 1;
      expect(await of()).toBe('NO');
    });

    test('shown under the name of another refund: only an answer that names that one, or nothing, is no other news', async () => {
      said.shownPaid = 're_1';
      Object.assign(said, { recorded: 'SUCCEEDED', ownAnswer: 'SUCCEEDED', attempts: 1 });
      said.own = [{ state: 'SUCCEEDED', providerReference: 're_1' }];
      expect(await of()).toBe('ASK');
      said.own = [{ state: 'SUCCEEDED', providerReference: 're_3' }];
      expect(await of()).toBe('NO');
      // the other one is not recorded as paid: nobody knows yet which of the two it is
      said.own = [{ state: 'SUCCEEDED', providerReference: 're_1' }];
      kept.refunds = kept.refunds.map((r) =>
        r.id === 'refund-1' ? { ...r, status: 'REQUESTED' } : r,
      );
      expect(await of()).toBe('NO');
    });
  });

  test.each(['SUCCEEDED', 'PENDING'])(
    'a refund answered %s is asked about once that very refund is reported as failed (RF-15)',
    async (state) => {
      kept.refunds = [{ id: 'refund-9', status: 'REQUESTED', providerReference: null }];
      Object.assign(said, { recorded: state, ownAnswer: state, attempts: 1 });
      said.own = [{ state, providerReference: 're_9' }];
      const closed = request('refund', { resolution: 'RECONCILIATION', refundId: 'refund-9' });
      const standing = () => notTakenStanding(runtime(), tx, closed);
      expect(await standing()).toBe('NO');
      kept.reportedFailed = ['re_8'];
      expect(await standing()).toBe('NO');
      kept.reportedFailed = ['re_9'];
      expect(await standing()).toBe('ASK');
    },
  );

  test('a read counts only from after both limits', async () => {
    const at = (startedAt: Date) => isReadLateEnough(tx, OPERATION, { startedAt });
    const before = (moment: Date) => new Date(moment.getTime() - 1);
    said.until = READ_AT;
    expect(await at(READ_AT)).toBe(true);
    expect(await at(before(READ_AT))).toBe(false);
    said.until = new Date(0);
    said.answerPossibleUntil = READ_AT;
    expect(await at(READ_AT)).toBe(false);
    said.answerPossibleUntil = before(READ_AT);
    expect(await at(READ_AT)).toBe(true);
    said.isRecorded = false;
    expect(await at(READ_AT)).toBe(false);
  });
});

describe('a request that two people ended is in nobody’s way (NT-7)', () => {
  const inTheWay = () =>
    requestInTheWay(
      runtime(),
      tx,
      request('refund', { resolution: 'RECONCILIATION', notTakenAt: READ_AT }),
    );

  test('not even while an item says that the money is still owed', async () => {
    expect(await inTheWay()).toBeUndefined();
    kept.items = [{ kind: 'PROVIDER_NOT_APPLIED', status: 'OPEN' }];
    expect(await inTheWay()).toBeUndefined();
  });

  test('a first hold of which every hold was gone: told of before that read, and nothing since (G-COM-005-15)', async () => {
    const hold = () =>
      requestInTheWay(
        runtime(),
        tx,
        request('authorize', { resolution: 'RECONCILIATION', notTakenAt: READ_AT }),
      );
    const before = new Date(READ_AT.getTime() - 1);
    const after = new Date(READ_AT.getTime() + 1);
    const closed = (updatedAt: Date) => ({
      ...CONFLICT,
      updatedAt,
      closedOrder: updatedAt.getTime() + 1,
    });
    kept.report = true;
    // the hold that the read showed as gone, whenever it is reported
    for (const at of [before, READ_AT, after]) {
      kept.reportAt = at;
      expect(await hold()).toBeUndefined();
    }
    // another one, also when its report was begun before the read
    kept.reportOf = 'pi_third';
    for (const at of [before, after]) {
      kept.reportAt = at;
      expect(await hold()).toBe('EARLIER_REQUEST_UNDECIDED');
    }
    // the item that the confirmation closed is no check of what came later; one closed since is
    kept.items = [closed(READ_AT)];
    expect(await hold()).toBe('EARLIER_REQUEST_UNDECIDED');
    kept.items = [closed(after)];
    expect(await hold()).toBeUndefined();
    // the regular check's own item counts too, but not one from before the read, which the confirmation closed
    const checks = (createdAt: Date) => ({
      kind: 'PROVIDER_OUTCOME_UNKNOWN',
      status: 'RESOLVED',
      openedOrder: createdAt.getTime(),
      updatedAt: after,
      closedOrder: after.getTime() + 1,
    });
    kept.items = [checks(before)];
    expect(await hold()).toBe('EARLIER_REQUEST_UNDECIDED');
    kept.items = [checks(after)];
    expect(await hold()).toBeUndefined();
    // one without its name goes by its time
    kept.items = [];
    kept.reportOf = null;
    kept.reportAt = before;
    expect(await hold()).toBeUndefined();
    kept.reportAt = READ_AT;
    expect(await hold()).toBe('EARLIER_REQUEST_UNDECIDED');
  });

  test('until something is said about it since', async () => {
    kept.report = true;
    expect(await inTheWay()).toBe('EARLIER_REQUEST_UNDECIDED');
    kept.report = false;
    kept.items = [{ kind: 'PROVIDER_OUTCOME_UNKNOWN', status: 'OPEN' }];
    expect(await inTheWay()).toBe('EARLIER_REQUEST_UNDECIDED');
    kept.items = [{ ...CONFLICT, status: 'OPEN' }];
    expect(await inTheWay()).toBe('EARLIER_ANSWER_IN_CONFLICT');
  });
});

describe('a request that a person confirmed as done from what the provider showed (G-COM-002-16)', () => {
  const inTheWay = (kind: Kind) =>
    requestInTheWay(runtime(), tx, request(kind, { resolution: 'APPLIED' }));

  test.each(['refund', 'adjustAuthorization'] as const)(
    '%s: is in nobody’s way, until a report says that it was refused',
    async (kind) => {
      said.ownAnswer = 'PENDING';
      expect(await inTheWay(kind)).toBe('EARLIER_REQUEST_UNDECIDED');
      said.shownPaid = 're_1';
      expect(await inTheWay(kind)).toBeUndefined();
      kept.reportedFailed = ['re_1'];
      expect(await inTheWay(kind)).toBe('EARLIER_REQUEST_UNDECIDED');
    },
  );

  test('a hold: "succeeded" says that it was charged, not that it stands', async () => {
    said.ownAnswer = 'PENDING';
    said.shownPaid = 'pi_1';
    expect(await inTheWay('authorize')).toBe('EARLIER_REQUEST_UNDECIDED');
    said.holdShown = 'MADE';
    expect(await inTheWay('authorize')).toBeUndefined();
  });
});
