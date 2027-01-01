import type { Transaction } from '@fixora/platform-database';
import {
  NAMED_REQUEST_UNCLEAR,
  type NamedPayoutRequest,
  type PaymentProviderFact,
  listCallsOfAnswer,
  heldOperationIdOf,
  readPaymentCall,
} from '@fixora/platform-payments';

import type {
  Payout,
  PayoutReleaseIntent,
  ProviderEventDisposition,
} from '../../domain/aggregates/model.js';
import type { FactSource } from '../../domain/state-machines/common.js';
import {
  confirmPayoutPaid,
  confirmPayoutRelease,
  failPayoutRelease,
  failPendingPayout,
  failReleasedPayout,
  releasePaidPayout,
} from '../../domain/state-machines/payout-operations.js';
import type { CommerceEventActor } from '../ports/ports.js';
import { type ReconciliationKind, asksReconciliation, isWriteConflict } from './advance.js';
import { isRecordedElsewhere, openItem, openItemForRelease } from './payout-advance.js';
import type { PayoutRuntime } from './payout-commands.js';
import { requestsInOrder } from './payout-claims.js';
import { isLaterAttemptTurnedDown } from './payout-repeat.js';
import { requestOfState } from './payout-outcome.js';
import { disagreesWithUnconfirmedRead, failureAwaits, recordPaid } from './payout-silence.js';
import { openItemOfRelease, payoutFailureConfirmed, resolveApplied } from './payout-stuck.js';
import { handOver } from './runtime.js';

/**
 * G-COM-002-8 (FIX-COM-002 Part 5, plan P5-D1 to P5-D4; ADR-0019 PC-5a, PC-7, PC-9; ADR-0021
 * SC-6): a provider fact about a payout, delivered by a verified webhook and joined to the
 * release's recorded call, is applied to the payout. It runs in the webhook receipt's transaction,
 * under the release intent's lock, and never calls a provider.
 *
 * `createPayout` answers `PENDING` with the payout's reference (ADR-0021 SC-7), so the release's
 * own advance leaves the intent open. Then:
 *
 * - `PAYOUT_RELEASE` on the OPEN intent is applied as the advance applies the call's answer:
 *   confirmed, the payout is `RELEASED`; declined, `FAILED`. The intent is resolved `APPLIED`.
 * - `PAYOUT_PAID` confirmed on an APPLIED intent moves the `RELEASED` payout to `PAID`.
 * - Everything else reaches a person as one reconciliation item naming the payout and the event,
 *   and nothing moves: an unknown fact or one that needs a person's confirmation; a fact that
 *   contradicts the call's own recorded answer; a rule refusal; any disagreement with what was
 *   applied (PC-9: nothing picks one).
 * - `PAYOUT_PAID` confirmed on the OPEN intent (the paid report came before the created one):
 *   released, then paid, in one transaction (G-COM-002-10).
 * - A paid or failed report that disagrees with a person's read nobody confirmed yet moves nothing
 *   and opens an item of its own; the release stays as it is, so a person may read again (ADR-0019
 *   PC-5, amendment 2026-12-24).
 * - A paid report that arrives while a failure of the same payout was reported and not applied moves
 *   nothing either, whatever a read found: a person reconciles the two (review H1, PC-9).
 * - The same fact again changes nothing.
 */
export interface PayoutFactSettled {
  readonly disposition: ProviderEventDisposition;
  readonly itemId: string | null;
}

export interface PayoutFactContext {
  readonly source: FactSource;
  /** Commerce's id of the recorded provider event. */
  readonly providerEventId: string;
  readonly actor: CommerceEventActor;
  /** Whether the fact contradicts the call's own recorded answer (review B-1 of FIX-COM-004). */
  readonly contradicts: () => Promise<boolean>;
}

/** The payout subjects of a provider fact. */
export const isPayoutFactSubject = (subject: string): subject is 'PAYOUT_RELEASE' | 'PAYOUT_PAID' =>
  subject === 'PAYOUT_RELEASE' || subject === 'PAYOUT_PAID';

/** The release intent under `operationId`, locked, with its payout; `undefined` when none. */
export async function lockPayoutRelease(
  runtime: PayoutRuntime,
  tx: Transaction,
  operationId: string,
): Promise<{ readonly intent: PayoutReleaseIntent; readonly payout: Payout } | undefined> {
  const intent = await runtime.releaseIntents.lockReleaseIntent(tx, operationId);
  if (intent === undefined) return undefined;
  const payout = await runtime.payoutRecords.loadPayout(tx, intent.payoutId);
  if (payout === undefined) throw new Error('payout fact: the intent names no payout');
  return { intent, payout };
}

/**
 * G-COM-002-20 (ADR-0021 SC-5, amendment 2026-12-25): the request a report's own data names, kept
 * only when it is a payout request to the company whose provider account sent the report. Anything
 * else is `UNCLEAR`: the data can be edited at the provider. `key` is the request that the report's own key
 * names: one that names another payout request is kept beside it, and then both are doubted (G-COM-005-56);
 * beside a key that Fixora does not know, the data is not believed.
 */
export async function namedRequestToKeep(
  runtime: PayoutRuntime | undefined,
  tx: Transaction,
  provider: string,
  named: NamedPayoutRequest | null,
  key: string | null,
): Promise<string | null> {
  if (named === null) return null;
  if (runtime === undefined || named.request === NAMED_REQUEST_UNCLEAR) {
    return NAMED_REQUEST_UNCLEAR;
  }
  const intent = await runtime.releaseIntents.loadReleaseIntent(tx, named.request);
  if (intent?.provider !== provider) return NAMED_REQUEST_UNCLEAR;
  const payee = await runtime.payeeReferences.loadPayeeReferenceById(
    tx,
    intent.payeeProviderReferenceId,
  );
  if (payee?.providerPayeeReference !== named.account) return NAMED_REQUEST_UNCLEAR;
  if (key !== null && key !== named.request) {
    const other = await runtime.releaseIntents.loadReleaseIntent(tx, key);
    if (other?.provider !== provider) return NAMED_REQUEST_UNCLEAR;
  }
  return named.request;
}

interface Release {
  readonly intent: PayoutReleaseIntent;
  readonly payout: Payout;
  /** The provider payout is known for this request itself, not only for another one of the same payout. */
  readonly known: boolean;
}

/**
 * Every request that this provider payout is known for: a report, the provider's list or an own answer names both.
 * With `more`, those too, and with every other request of the same payouts of Fixora, because one open alert is
 * shared by them. All are locked in the order they were asked, as `lockReleaseRequests` takes them.
 */
async function lockRequestsOfPayout(
  runtime: PayoutRuntime,
  tx: Transaction,
  provider: string,
  providerReference: string | null,
  more: readonly (string | null)[],
): Promise<readonly Release[]> {
  const ids = new Set(more);
  if (providerReference !== null) {
    const named = { provider, providerReference };
    for (const id of await runtime.providerEvents.listPayoutRequestsOfReference(tx, named)) {
      ids.add(id);
    }
    for (const id of await listCallsOfAnswer(tx, { ...named, operation: 'createPayout' }))
      ids.add(id);
  }
  const known = await requestsInOrder(runtime, tx, [...ids]);
  const requests: string[] = [];
  for (const payoutId of new Set(known.map((request) => request.payoutId))) {
    const ofPayout = await runtime.releaseIntents.listReleaseIntents(tx, payoutId);
    requests.push(...ofPayout.map((request) => request.operationId));
  }
  const locked: Release[] = [];
  for (const { operationId } of await requestsInOrder(runtime, tx, requests)) {
    const release = await lockPayoutRelease(runtime, tx, operationId);
    if (release !== undefined) locked.push({ ...release, known: ids.has(operationId) });
  }
  return locked;
}

/**
 * G-COM-002-20: a payout report speaks about the request whose call it joins, the one whose id it carries, the
 * one its payout's own data names, and every other one that its payout is known for (G-COM-005-56). All of them
 * are locked until the report is saved, so a send that is being claimed waits and then sees it.
 */
export async function lockRequestsOfReport(
  runtime: PayoutRuntime,
  tx: Transaction,
  provider: string,
  fact: PaymentProviderFact,
  named: string | null,
): Promise<void> {
  if (!isPayoutFactSubject(fact.subject)) return;
  await lockRequestsOfPayout(runtime, tx, provider, fact.providerReference, [
    fact.ask.kind === 'RECORDED' ? fact.ask.operationId : heldOperationIdOf(fact),
    named === NAMED_REQUEST_UNCLEAR ? null : named,
  ]);
}

/**
 * One provider payout, named for requests of two payouts of Fixora (G-COM-002-20): neither is sent again, so each of
 * them gets an alert that says so. Answers the alert of each payout, first the one that was asked first. Not for
 * `applied`: the payout whose call the report joins is told of by `applyPayoutFact` (G-COM-005-56).
 */
export async function tellOfEveryPayout(
  runtime: PayoutRuntime,
  tx: Transaction,
  input: {
    readonly provider: string;
    readonly fact: PaymentProviderFact;
    readonly namedRequest: string | null;
    readonly providerEventId: string;
    readonly actor: CommerceEventActor;
    readonly applied?: Payout;
  },
): Promise<readonly string[]> {
  const { provider, fact, namedRequest, providerEventId, actor, applied } = input;
  if (!isPayoutFactSubject(fact.subject)) return [];
  const releases = await lockRequestsOfPayout(runtime, tx, provider, fact.providerReference, [
    namedRequest === NAMED_REQUEST_UNCLEAR ? null : namedRequest,
  ]);
  const told = new Set<string>(applied === undefined ? [] : [applied.id]);
  const items: string[] = [];
  for (const release of releases) {
    if (!release.known || told.has(release.payout.id)) continue;
    told.add(release.payout.id);
    // the request of this payout that an open alert is about already, or the one that was asked first
    const ofPayout = releases.filter(({ payout }) => payout.id === release.payout.id);
    items.push(
      (await joinOpenConflict(runtime, tx, ofPayout, providerEventId)) ??
        (await openItemForRelease(runtime, tx, release, 'PROVIDER_ANSWER_CONFLICT', {
          actor,
          fact,
          providerEventId,
        })),
    );
  }
  return items;
}

async function joinOpenConflict(
  runtime: PayoutRuntime,
  tx: Transaction,
  releases: readonly Release[],
  providerEventId: string,
): Promise<string | undefined> {
  const { reconciliation } = runtime;
  for (const { intent } of releases) {
    const open = await reconciliation.findOpenItemOfOperation(
      tx,
      intent.operationId,
      'PROVIDER_ANSWER_CONFLICT',
    );
    if (open !== undefined && (await reconciliation.reportJoinedItem(tx, open, providerEventId))) {
      return open;
    }
  }
  return undefined;
}

/**
 * G-COM-002-20 part 3: the company whose provider account sent this payout report, when Fixora holds the
 * account. A report that joins no call may turn out to be about any payout of that company, so its company
 * is locked until the report is saved: a send that is being claimed waits, and then sees it.
 */
export async function lockCompanyOfHeldReport(
  runtime: PayoutRuntime,
  tx: Transaction,
  provider: string,
  fact: PaymentProviderFact,
  account: string | null,
): Promise<string | null> {
  if (account === null || !isPayoutFactSubject(fact.subject)) return null;
  const payee = await runtime.payeeReferences.loadPayeeByReference(tx, provider, account);
  if (payee === undefined) return null;
  if (fact.ask.kind === 'HELD') await runtime.payeeReferences.lockPayoutReports(tx, payee.id);
  return payee.id;
}

const settled = (
  disposition: ProviderEventDisposition,
  itemId: string | null = null,
): PayoutFactSettled => Object.freeze({ disposition, itemId });

/** An item of its own for an intent already resolved; it names the payout, the event and the ask. */
async function openUnlinked(
  runtime: PayoutRuntime,
  tx: Transaction,
  release: { readonly intent: PayoutReleaseIntent; readonly payout: Payout },
  kind: ReconciliationKind,
  fact: PaymentProviderFact,
  context: PayoutFactContext,
): Promise<PayoutFactSettled> {
  const itemId = await openItemForRelease(runtime, tx, release, kind, {
    actor: context.actor,
    fact,
    providerEventId: context.providerEventId,
  });
  return settled('RECONCILIATION', itemId);
}

export async function applyPayoutFact(
  runtime: PayoutRuntime,
  tx: Transaction,
  release: { readonly intent: PayoutReleaseIntent; readonly payout: Payout },
  fact: PaymentProviderFact,
  context: PayoutFactContext,
): Promise<PayoutFactSettled> {
  const { intent, payout } = release;
  if (!isPayoutFactSubject(fact.subject)) {
    throw new TypeError('applyPayoutFact: not a fact about a payout');
  }
  const unlinked = (kind: ReconciliationKind) =>
    openUnlinked(runtime, tx, release, kind, fact, context);
  const linked = async (kind: ReconciliationKind, resolve: boolean) => {
    const opened = await openItem(runtime, tx, intent, payout, kind, {
      resolve,
      actor: context.actor,
      fact,
      providerEventId: context.providerEventId,
    });
    return settled(
      'RECONCILIATION',
      opened.kind === 'RECONCILIATION' ? opened.reconciliationItemId : null,
    );
  };
  const conflictsWithKept = async (): Promise<boolean> =>
    (await disagreesWithUnconfirmedRead(tx, payout, intent, fact)) ||
    (await failureAwaits(runtime, tx, payout, intent, fact));
  const unsettledKind: ReconciliationKind =
    fact.outcome === 'UNKNOWN' ? 'PROVIDER_OUTCOME_UNKNOWN' : 'PROVIDER_ANSWER_CONFLICT';

  const attempts = await runtime.releaseIntents.listReleaseIntents(tx, payout.id);
  const last = attempts.at(-1)?.operationId === intent.operationId;
  // G-COM-005-9: a person's confirmed read moved the payout of this request, so a later report is
  // compared with what was applied, as for any applied request
  const confirmed =
    intent.resolution === 'RECONCILIATION' &&
    (last ? payout.state !== 'RELEASE_PENDING' : await payoutFailureConfirmed(runtime, tx, intent));
  if (intent.resolution === 'RECONCILIATION' && !confirmed) {
    // already with a person: kept with an open item of this release, also one the sweep opened again
    // or an earlier report opened (G-COM-005-9); with none open, an item of its own
    const held = await openItemOfRelease(runtime, tx, intent.operationId);
    // whoever loaded the page before this report has not seen it (G-COM-005-15). The payment is not locked here:
    // the event's own row holds a shared lock on it, and two reports would each wait for the other
    if (
      held !== undefined &&
      (await runtime.reconciliation.reportJoinedItem(tx, held, context.providerEventId))
    ) {
      return settled('KEPT', held);
    }
    return unlinked(unsettledKind);
  }
  const open = intent.resolution === null;
  if (fact.outcome === 'UNKNOWN' || fact.needsConfirmation) {
    // PC-5a B: a person confirms; the open intent stays open with its item
    if (!open) return unlinked(unsettledKind);
    return linked(
      fact.outcome === 'UNKNOWN' ? 'PROVIDER_OUTCOME_UNKNOWN' : 'CONFIRMATION_REQUIRED',
      false,
    );
  }
  const evidence = {
    fact: { evidence: fact, source: context.source },
    askedUnder: intent.operationId,
  };

  if (!open) {
    // an attempt a later retry replaced (FIX-COM-002 Part 10, P10-D5): it ended in failure, so a
    // repeated decline is already applied, and nothing else it reports may move the payout, which
    // now belongs to the later attempt
    if (!last) {
      // G-COM-005-19: two people confirmed that this earlier request paid; a failure of it is news
      const paidHere =
        payout.state === 'PAID' &&
        (await requestOfState(runtime, tx, payout)) === intent.operationId;
      if (paidHere && fact.outcome === 'DECLINED') return unlinked('PROVIDER_DECLINED');
      if (fact.subject === 'PAYOUT_RELEASE' && fact.outcome === 'DECLINED') {
        return settled('ALREADY_APPLIED');
      }
      // G-COM-002-19: the failure that let staff retry, reported once more, is no news. Only the same
      // report about the same payout counts; any other one holds the retry until a person has looked
      if (
        fact.subject === 'PAYOUT_PAID' &&
        fact.outcome === 'DECLINED' &&
        fact.providerReference !== null &&
        (await runtime.providerEvents.hasAppliedPayoutFailure(tx, {
          provider: intent.provider,
          operationId: intent.operationId,
          providerReference: fact.providerReference,
        }))
      ) {
        return settled('ALREADY_APPLIED');
      }
      return unlinked('PROVIDER_ANSWER_CONFLICT');
    }
    if (await conflictsWithKept()) {
      return unlinked('PROVIDER_ANSWER_CONFLICT');
    }
    // the release was applied: only a paid report moves the payout; anything else is compared
    const failedAfterRelease = fact.subject === 'PAYOUT_PAID' && fact.outcome === 'DECLINED';
    let result;
    try {
      result = failedAfterRelease
        ? // owner decision 2026-12-02: a released payout the provider reports failed is FAILED
          failReleasedPayout(payout, evidence)
        : fact.subject === 'PAYOUT_PAID'
          ? confirmPayoutPaid(payout, evidence)
          : fact.outcome === 'DECLINED'
            ? failPayoutRelease(payout, evidence)
            : confirmPayoutRelease(payout, evidence);
    } catch (error) {
      if (isWriteConflict(error)) throw error;
      // a failure the rules do not take (a payout already PAID) reaches a person as a decline
      if (asksReconciliation(error)) {
        return unlinked(failedAfterRelease ? 'PROVIDER_DECLINED' : 'PROVIDER_ANSWER_CONFLICT');
      }
      throw error;
    }
    if (result.outcome === 'ALREADY_APPLIED') return settled('ALREADY_APPLIED');
    // a release fact would move a payout whose release is recorded as applied: nothing picks one
    if (fact.subject !== 'PAYOUT_PAID') return unlinked('PROVIDER_ANSWER_CONFLICT');
    const saved = await runtime.payoutRecords.savePayout(tx, result.change);
    await handOver(runtime, tx, 'RecordPayoutStatus', result.transitions, context.actor);
    await audit(runtime, tx, payout, saved, intent.operationId, context);
    return settled('APPLIED');
  }

  // the open intent: a fact that contradicts the call's own recorded answer is never applied. A later
  // attempt that was turned down says nothing about an earlier one, so this may be that one's payout
  const turnedDown = await isLaterAttemptTurnedDown(
    tx,
    intent.operationId,
    await readPaymentCall(tx, intent.operationId),
  );
  if (!turnedDown && (await context.contradicts())) return linked('PROVIDER_ANSWER_CONFLICT', true);
  if (await conflictsWithKept()) {
    return unlinked('PROVIDER_ANSWER_CONFLICT');
  }
  // G-COM-005-56: the report is kept and a person looks; the payout that has it on record is told of too. An applied
  // release needs no such look: its payout has a provider payout already, and the rules refuse any other one
  if (await isRecordedElsewhere(runtime, tx, payout, intent.provider, fact.providerReference)) {
    return linked('PROVIDER_ANSWER_CONFLICT', true);
  }
  let applied;
  // a paid report before its release was applied (G-COM-002-10): the payout was released, and paid
  const paidFirst = fact.subject === 'PAYOUT_PAID' && fact.outcome === 'CONFIRMED';
  try {
    applied = paidFirst
      ? releasePaidPayout(payout, evidence)
      : fact.subject === 'PAYOUT_PAID'
        ? // the payout object failed before its release was applied: the release failed
          failPendingPayout(payout, evidence)
        : fact.outcome === 'DECLINED'
          ? failPayoutRelease(payout, evidence)
          : confirmPayoutRelease(payout, evidence);
  } catch (error) {
    if (isWriteConflict(error)) throw error;
    if (asksReconciliation(error)) return linked('PROVIDER_FACT_REFUSED', true);
    throw error;
  }
  await resolveApplied(runtime, tx, intent);
  if (applied.outcome === 'ALREADY_APPLIED') return settled('ALREADY_APPLIED');
  let saved = await runtime.payoutRecords.savePayout(tx, applied.change);
  await handOver(runtime, tx, 'ReleasePayout', applied.transitions, context.actor);
  if (paidFirst) {
    saved = await recordPaid(runtime, tx, saved, evidence, 'RecordPayoutStatus', context.actor);
  }
  await audit(runtime, tx, payout, saved, intent.operationId, context);
  // the intent's open item, if any, is named on the kept fact; a person closes it (G-COM-004-8)
  return settled('APPLIED', intent.reconciliationItemId);
}

/** An answer applied with nobody confirming it is audited under the system actor (FIX-COM-004 D-6). */
async function audit(
  runtime: PayoutRuntime,
  tx: Transaction,
  before: Payout,
  after: Payout,
  operationId: string,
  context: PayoutFactContext,
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: context.actor.type, id: context.actor.id },
    action: 'payout.provider-answer.apply',
    resource: { type: 'payout', id: before.id },
    before: { state: before.state, version: before.version },
    after: { state: after.state, version: after.version, operation_id: operationId },
  });
}
