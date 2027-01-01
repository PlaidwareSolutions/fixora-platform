import type { Money } from '@fixora/money';
import { describe, expect, test } from 'vitest';

import type { Dispute, DisputeCheck, DisputeReport } from '../aggregates/model.js';
import { mostOfList, mostReturned, returnedByDisputes, returnedByList } from './dispute-result.js';
import { dispute, payment, usd } from './fixtures.test-support.js';

/** G-COM-005-16: what the ended disputes of a recorded charge gave back, from the provider's reports alone. */
describe('returnedByDisputes', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 29, 10, minute));
  const report = (
    stage: DisputeReport['stage'],
    minute: number,
    more: Partial<DisputeReport> = {},
  ): DisputeReport => ({
    id: `report-${String(minute)}`,
    stage,
    providerReference: 'dp_TEST_1',
    occurredAt: at(minute),
    recorded: true,
    confirmed: true,
    itemOpen: false,
    amount: null,
    receivedAt: at(minute),
    ...more,
  });
  const ended = (outcome: Dispute['outcome'], amount = usd(4_000n), reference = 'dp_TEST_1') => ({
    ...dispute('RESOLVED', amount),
    outcome,
    providerReference: reference,
  });
  const returned = (
    disputes: readonly Dispute[],
    reports: readonly DisputeReport[],
    check: DisputeCheck | null = null,
  ) => returnedByDisputes(payment('DISPUTED'), disputes, reports, check);
  const opened = report('OPENED', 0);

  test('lost: exactly the disputed amount; won, or an inquiry without a chargeback: nothing', () => {
    expect(returned([ended('LOST')], [opened, report('CLOSED_LOST', 5)])).toEqual(usd(4_000n));
    expect(
      returned(
        [ended('LOST')],
        [
          opened,
          report('FUNDS_WITHDRAWN', 1),
          report('CLOSED_LOST', 5),
          report('FUNDS_WITHDRAWN', 6),
        ],
      ),
    ).toEqual(usd(4_000n));
    expect(returned([ended('WON')], [opened, report('CLOSED_WON', 5)])).toEqual(usd(0n));
    expect(returned([ended('OTHER')], [opened, report('CLOSED_OTHER', 5)])).toEqual(usd(0n));
  });

  test('two disputes: only what was lost counts, and one that is open leaves everything undecided', () => {
    const second = 'dp_TEST_2';
    const lost = ended('LOST', usd(1_000n), second);
    const both = [
      opened,
      report('CLOSED_WON', 5),
      report('OPENED', 1, { providerReference: second }),
    ];
    const closing = report('CLOSED_LOST', 6, { providerReference: second });
    expect(returned([ended('WON'), lost], [...both, closing])).toEqual(usd(1_000n));
    const open = { ...lost, status: 'OPENED' as const, outcome: null };
    expect(returned([ended('WON'), open], both)).toBeNull();
  });

  test.each([
    ['a person still has an item about it', [opened, report('CLOSED_LOST', 5, { itemOpen: true })]],
    [
      'a report was never joined',
      [opened, report('CLOSED_LOST', 5), report('UPDATED', 1, { recorded: false })],
    ],
    [
      'another report says that it was won',
      [opened, report('CLOSED_LOST', 5), report('CLOSED_WON', 6)],
    ],
    [
      'the money was reported as given back to Fixora',
      [opened, report('CLOSED_LOST', 5), report('FUNDS_REINSTATED', 6)],
    ],
    [
      'it was shown as open after its end',
      [opened, report('CLOSED_LOST', 5), report('UPDATED', 6)],
    ],
    ['no report says how it ended', [opened]],
  ] as const)('%s: nobody knows, so nothing is counted', (_name, reports) => {
    expect(returned([ended('LOST')], reports)).toBeNull();
  });

  test('money was withdrawn for an inquiry: nobody knows', () => {
    expect(
      returned([ended('OTHER')], [opened, report('CLOSED_OTHER', 5), report('FUNDS_WITHDRAWN', 2)]),
    ).toBeNull();
  });

  test('a staff check that shows every dispute won answers two reports that disagree', () => {
    const reports = [opened, report('CLOSED_LOST', 5), report('CLOSED_WON', 6)];
    const check: DisputeCheck = {
      finding: 'ALL_WON',
      startedAt: at(10),
      knownReports: 3,
      returned: null,
      most: null,
    };
    expect(returned([ended('LOST')], reports, check)).toEqual(usd(0n));
    expect(returned([ended('LOST')], reports, { ...check, knownReports: 2 })).toBeNull();
  });

  describe('the latest check decides, also against reports that agree with each other', () => {
    const check = (more: Partial<DisputeCheck>): DisputeCheck => ({
      finding: 'OPEN',
      startedAt: at(10),
      knownReports: 2,
      returned: null,
      most: null,
      ...more,
    });
    const won = [opened, report('CLOSED_WON', 5)];
    const lost = [opened, report('CLOSED_LOST', 5)];

    test.each(['UNKNOWN_DISPUTE', 'OPEN', 'MISSING_DISPUTE', 'NOT_READ'] as const)(
      'the check found %s: nobody knows, whatever the reports say',
      (finding) => {
        expect(returned([ended('WON')], won, check({ finding }))).toBeNull();
        expect(returned([ended('LOST')], lost, check({ finding }))).toBeNull();
      },
    );

    test.each(['OPENED', 'UPDATED', 'FUNDS_REINSTATED', 'CLOSED_WON'] as const)(
      'the check found a loss, then %s was reported: nobody knows again',
      (stage) => {
        const shown = check({ finding: 'LOST', returned: usd(4_000n) });
        expect(returned([ended('WON')], won, shown)).toEqual(usd(4_000n));
        expect(returned([ended('WON')], [...won, report(stage, 11)], shown)).toBeNull();
      },
    );
  });

  test('a payment that is not disputed has nothing back from a dispute', () => {
    expect(returnedByDisputes(payment('CAPTURED'), [], [], null)).toEqual(usd(0n));
  });

  describe('a payment that does not read as disputed', () => {
    const of = (reports: readonly DisputeReport[], check: DisputeCheck | null = null) =>
      returnedByDisputes(payment('CAPTURED'), [], reports, check);
    const first = { ...opened, recorded: false };
    const refused = [first, report('CLOSED_LOST', 5, { recorded: false })];
    const check = (more: Partial<DisputeCheck> = {}): DisputeCheck => ({
      finding: 'LOST',
      startedAt: at(10),
      knownReports: 2,
      returned: usd(700n),
      most: null,
      ...more,
    });

    test('a dispute that was never recorded: nobody knows, also once its items are closed', () => {
      expect(of(refused)).toBeNull();
    });

    test('a check that names what the bank gave back answers it, until any report comes after it', () => {
      expect(of(refused, check())).toEqual(usd(700n));
      expect(of(refused, check({ finding: 'ALL_WON', returned: usd(0n) }))).toEqual(usd(0n));
      expect(of([...refused, report('CLOSED_LOST', 11)], check())).toBeNull();
      expect(of(refused, check({ knownReports: 1 }))).toBeNull();
      expect(of([first, report('CLOSED_LOST', 5, { itemOpen: true })], check())).toBeNull();
    });

    test.each(['OPEN', 'NOT_READ', 'UNKNOWN_DISPUTE', 'MISSING_DISPUTE'] as const)(
      'a check that found %s settles nothing',
      (finding) => {
        expect(of(refused, check({ finding, returned: null }))).toBeNull();
      },
    );
  });
});

describe('returnedByList', () => {
  const listed = (standing: 'OPEN' | 'WON' | 'LOST' | 'OTHER', amount = usd(700n)) => ({
    providerReference: `dp_${standing}`,
    standing,
    amount,
  });
  const of = payment('CAPTURED');

  test('exactly the lost ones count, and only when every dispute has ended and is known', () => {
    const list = [listed('LOST'), listed('LOST', usd(1n)), listed('WON'), listed('OTHER')];
    expect(returnedByList(of, list, 'LOST')).toEqual(usd(701n));
    expect(returnedByList(of, [listed('WON')], 'ALL_WON')).toEqual(usd(0n));
    expect(returnedByList(of, [listed('OTHER')], 'OTHER')).toEqual(usd(0n));
    for (const finding of ['OPEN', 'NOT_READ', 'UNKNOWN_DISPUTE', 'MISSING_DISPUTE'] as const) {
      expect(returnedByList(of, list, finding), finding).toBeNull();
    }
    expect(returnedByList(of, null, 'LOST')).toBeNull();
  });

  test('a dispute in another currency: nobody can count it', () => {
    expect(
      returnedByList(
        of,
        [listed('LOST', { ...usd(700n), currency: 'CAD' as Money['currency'] })],
        'LOST',
      ),
    ).toBeNull();
  });
});

describe('G-COM-005-34 (b): the most that disputes can have given back', () => {
  const of = payment('CAPTURED');
  const said = (providerReference: string | null, amount: Money | null) => ({
    providerReference,
    amount,
  });
  const listed = (providerReference: string, amount: Money) => ({
    providerReference,
    standing: 'WON' as const,
    amount,
  });
  const reports = [said('dp_1', usd(700n)), said('dp_1', usd(900n)), said('dp_2', usd(50n))];
  const most = (
    from: Parameters<typeof mostOfList>[1],
    list: Parameters<typeof mostOfList>[2] = [],
    finding: Parameters<typeof mostOfList>[3] = 'MISSING_DISPUTE',
  ) => mostOfList(of, from, list, finding);

  test('the highest amount of each, together', () => {
    expect(most(reports)).toEqual(usd(950n));
    expect(most(reports, [listed('dp_2', usd(50n))])).toEqual(usd(950n));
  });

  test('nobody can say: another finding, no list, no report, or an amount that is not known', () => {
    for (const finding of [
      'ALL_WON',
      'OPEN',
      'LOST',
      'OTHER',
      'UNKNOWN_DISPUTE',
      'NOT_READ',
    ] as const) {
      expect(most(reports, [], finding), finding).toBeNull();
    }
    expect(most(reports, null)).toBeNull();
    expect(most([])).toBeNull();
    expect(most([...reports, said('dp_1', null)])).toBeNull();
    expect(most([...reports, said(null, usd(1n))])).toBeNull();
    const other = { ...usd(1n), currency: 'CAD' as Money['currency'] };
    expect(most([...reports, said('dp_3', other)])).toBeNull();
    expect(most(reports, [listed('dp_2', usd(51n))])).toBeNull();
    expect(most(reports, [listed('dp_3', usd(1n))])).toBeNull();
  });

  test('it counts only while no report came after the check and no item about one is open', () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 29, 10, minute));
    const report = (minute: number, itemOpen = false): DisputeReport => ({
      id: `report-${String(minute)}`,
      stage: 'OPENED',
      providerReference: 'dp_1',
      amount: usd(700n),
      occurredAt: at(minute),
      recorded: false,
      confirmed: true,
      itemOpen,
      receivedAt: at(minute),
    });
    const check: DisputeCheck = {
      finding: 'MISSING_DISPUTE',
      startedAt: at(10),
      knownReports: 1,
      returned: null,
      most: usd(700n),
    };
    expect(mostReturned(check, [report(1)])).toEqual(usd(700n));
    expect(mostReturned(check, [report(1, true)])).toBeNull();
    expect(mostReturned(check, [report(1), report(11)])).toBeNull();
    expect(mostReturned(check, [report(1), report(2)])).toBeNull();
    expect(mostReturned(null, [report(1)])).toBeNull();
  });
});
