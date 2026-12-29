import { describe, expect, test } from 'vitest';

import type { Dispute, DisputeCheck, DisputeReport } from '../aggregates/model.js';
import { returnedByDisputes } from './dispute-result.js';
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
    itemOpen: false,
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
    const check: DisputeCheck = { finding: 'ALL_WON', startedAt: at(10), knownReports: 3 };
    expect(returned([ended('LOST')], reports, check)).toEqual(usd(0n));
    expect(returned([ended('LOST')], reports, { ...check, knownReports: 2 })).toBeNull();
  });

  test('a payment that is not disputed has nothing back from a dispute', () => {
    expect(returnedByDisputes(payment('CAPTURED'), [], [], null)).toEqual(usd(0n));
  });
});
