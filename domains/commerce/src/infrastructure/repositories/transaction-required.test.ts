import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-COM-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-COM-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  // FIX-COM-002: the intent repository (six methods, the lock since review M2) and the items of a payment (one)
  // FIX-COM-004: the sweep's candidates (one) and the consumed-fact repository (six)
  // FIX-COM-004 Part 2: the provider event's kept fact (record and load, two); the review rounds:
  // an item's operation (record and find, two) and an applied confirmation of an operation (one)
  test('the walk covers the sixteen repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'checkFailureRepository',
      'consumedFactRepository',
      'customerPaymentProfileRepository',
      'holdLookRepository',
      'intentRepository',
      'itemSettlementRepository',
      'keptHoldRepository',
      'operationRepository',
      'payeeStatusRepository',
      'paymentRepository',
      'payoutComparisonRepository',
      'payoutOutcomeReviewRepository',
      'payoutRepository',
      'providerEventRepository',
      'reconciliationRepository',
      'unreadableEventRepository',
    ]);
    // FIX-COM-002 Part 2 review MINOR-1: the operation of an unlinked item (one)
    // FIX-COM-004 Part 3: the provider sweep's facts (list, load, record, awaiting: four) and the
    // examinations of unknown calls (candidates, claim and outcome: three; review M-1)
    // FIX-TECH-013: the payout statuses of work orders (one)
    // FIX-CON-010: the payouts of a payee company (one)
    // G-COM-002-6: the captures awaiting their processing fee (one)
    // FIX-COM-002 Part 9: the payouts awaiting evaluation (one)
    // FIX-COM-002 Part 12: the payment of a disputed capture (one)
    // G-COM-005-3: the payment locked before a report's event is inserted (one)
    // G-COM-005-2: disputes kept before their capture, a payment's reported disputes and its
    // unjoined ones, and a failed sweep of one fact (four)
    // G-COM-005-2, a dispute that ended: every dispute report held for a payment (one)
    // G-COM-002-10: the reports about a payout that were not applied (one; the silent releases are
    // in the payout release repository, outside this walk)
    // FIX-OPSW-008: the open reconciliation items and the payouts of a payment (two)
    // FIX-COM-004 Part 4: the expiry of old operation keys and the oldest overdue one (two)
    // FIX-COM-005: whether a charge was ever reported for a payment (one)
    // FIX-COM-005: a refund marked failed, one that counts again, and whether one was reported (three)
    // FIX-COM-002 Part 14: the payouts the applied reports of a release named (one)
    // G-COM-002-14: the items of an operation, its reported declines, and the ended requests that may
    // still hold back the next one (three)
    // G-COM-005-7: whether an unmatched dispute is open, and the lock of its report and of a send (two)
    // G-COM-005-9, rule E: the captures whose fee could not be read (one)
    // G-COM-002-2: whether a report about a call is recorded (one)
    // G-COM-002-20 part 3: the companies of a payout report's item (one)
    // G-COM-005-5: the payment of a recorded dispute, and the start, the record and the latest of a
    // staff check of a payment's disputes (four)
    // G-COM-005-9: the reports of a stuck payout's request, and who closed its items (two)
    // G-COM-002-19: a payout failure applied already, the reports of a payout, who closed a conflict
    // G-COM-002-13: whether an operation ever had an item of a kind (one)
    // G-COM-005-13: the reports about a refund (one)
    // G-COM-002-20: the payout request whose report names a provider payout (one)
    // G-COM-005-15: the hold request whose report names a hold (one)
    // G-OPSW-008-8: what each item of a payment is about (one)
    // G-COM-002-9: whoever a provider's customer record is stored for (one)
    // G-COM-005-27: whether a provider's dispute names a charge (one)
    // G-COM-002-26: one question about a reported dispute instead of two (one less)
    // G-COM-002-31: a failure of a scheduled check counted, and set back (two)
    // G-COM-002-23: what became of the reports about a refund, and the request a refund belongs to (two)
    // G-COM-005-28: whether a report of a paid refund belongs to no request (one)
    // G-COM-005-28: who closed an item that held the payout because of a refund (one)
    // G-COM-004-1 step 3: the open releases, and the payments that hold money (two)
    // FIX-COM-005 box 4: a request taken back (one), and the decisions about a kept hold with the check of a
    // false report (ten)
    // the same, a reported charge that was true: whether it is confirmed, and those of a company (two)
    // G-COM-005-16: the jobs whose pay waits for a decision, the recorded charges, and a correction of what one
    // is for (three)
    // G-COM-005-13: a staff check of a refund kept, the checks of one, the newest report nobody could place (three)
    // G-COM-002-16: a read of a request that never arrived kept, the newest one, and its confirmation (three)
    // FIX-COM-005 box 4: the reads of a payout with contradicting reports, and who confirmed them (three)
    // G-COM-005-15: whether a report of a hold names nothing that Fixora knows, the holds a list showed, and a report that joins
    // an open item (three)
    // G-COM-005-34: whether a check found more disputed than the reports say (one)
    // G-COM-005-21: the request whose read two people confirmed (one)
    // G-COM-002-7: the answers about a company's account and the item about one (seven)
    // G-COM-006-3: the events nobody could read and the item that holds them (six)
    // G-COM-002-20 part 3: the reports about a company's payout that name nobody (one)
    // G-COM-005-17: what two people settled about a refund, the check it names, and the names of other refunds
    // (three)
    // G-COM-005-37: a refund's record taken back, the newest report that it failed, and the items about another
    // refund of the same request (three)
    // FIX-COM-005 box 4: how an alert about money ended outside Fixora, by two people, and who confirmed a request (ten)
    // FIX-COM-005 box 4: the payments whose company's pay waits for a rule (one)
    // G-COM-005-21: the decision that the payment's charge was recorded for (one)
    // G-COM-005-42: whether the list shows a recorded refund as failed, and those called paid once more, and
    // who took such a record back (four)
    // G-COM-005-40: money given back outside the provider, written down and confirmed (two)
    // FIX-COM-005 box 4: the lists of payouts that are due, and what they showed (five)
    // G-COM-005-41: the newest fee the provider showed (one)
    // G-COM-002-20: every request that a provider payout is named for (one)
    // G-COM-002-27: the charges without a completion
    // FIX-CON-013: the newest reading of a company's account, to show only (one)
    // G-COM-005-56: whose a payout is, the reports that were not applied to a request, and who has a payout on record
    // G-COM-006-1: the card holds to look at, those not shown, what staff were told, and one look (four)
    // FIX-COM-005: whether an open item that names no payment is about a hold of one (one)
    expect(entries).toHaveLength(208);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
