import { money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  ItemSettlement,
  PayeeOnboardingIntentRepository,
  PayeeReferenceRepository,
  ReconciliationItem,
  SweepFact,
} from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import type { CommerceEventActor } from '../ports/ports.js';
import type { ReconciliationKind } from './advance.js';
import {
  type SettlementStep,
  evidenceOfReport,
  lockItemAsRead,
  meaningOfUnmatched,
  notApplicable,
  settledBy,
} from './alert-settlement.js';
import { mayEndUntaken } from './held-asks.js';
import { auditOnboarding, endIfSpare } from './payee-onboarding.js';
import { reasonText } from './reason-text.js';
import {
  type CommandResult,
  type CommerceRuntime,
  type UserActor,
  handOver,
  notParticipant,
  observed,
  organizationsOf,
  readId,
  requireExpectedVersion,
  userActor,
} from './runtime.js';
import { UNREADABLE_EVENT_KIND } from './unreadable-events.js';

/**
 * G-COM-004-9 and G-COM-005-7 (`docs/implementation/G-COM-004-9-plan.md`; ADR-0019 PC-7, PC-9;
 * OD-W6-25 option A): a provider report that matches no payment becomes a reconciliation item that
 * names none, and a staff member closes it with a reason. Neither changes a payment or a payout.
 */

/** The kind of a report's item: what a person checks at the provider (plan D-2). */
const KIND_OF_SUBJECT: Readonly<Partial<Record<string, ReconciliationKind>>> = Object.freeze({
  AUTHORIZATION: 'UNMATCHED_AUTHORIZATION',
  AUTHORIZATION_ADJUSTMENT: 'UNMATCHED_AUTHORIZATION',
  AUTHORIZATION_REPLACEMENT: 'UNMATCHED_AUTHORIZATION',
  // G-COM-004-1: the report of a release, by its key, for which no call is on record
  AUTHORIZATION_RELEASE: 'UNMATCHED_AUTHORIZATION',
  CAPTURE: 'UNMATCHED_CAPTURE',
  REFUND: 'UNMATCHED_REFUND',
  DISPUTE: 'UNMATCHED_DISPUTE',
  PAYOUT_RELEASE: 'UNMATCHED_PAYOUT',
  PAYOUT_PAID: 'UNMATCHED_PAYOUT',
});
/** The kinds closed here because no payment has them: also events nobody could read (G-COM-006-3). */
const UNMATCHED: ReadonlySet<string | undefined> = new Set([
  ...Object.values(KIND_OF_SUBJECT),
  UNREADABLE_EVENT_KIND,
]);

/**
 * The item that tells a person about the report, opened once (plan D-3). The caller holds the lock of
 * the report's row; the lock on the provider's object comes after it, on every path.
 */
export async function tellPersonOfUnmatched(
  runtime: CommerceRuntime,
  tx: Transaction,
  kept: SweepFact,
  actor: CommerceEventActor,
): Promise<{ readonly itemId: string; readonly opened: boolean }> {
  const kind = KIND_OF_SUBJECT[kept.fact.subject];
  if (kind === undefined) throw new Error('unmatched item: a report about an unknown subject');
  const reference = kept.event.providerObjectReference;
  if (reference !== null) {
    await runtime.reconciliation.lockProviderObject(tx, kept.event.provider, reference);
  }
  const find = () => runtime.reconciliation.findUnmatchedItemFor(tx, kept.event.id, kind);
  let covering = await find();
  // an open one: whoever loaded the list before this report has not seen it (G-COM-005-15). Closed meanwhile, it
  // may cover the report no longer
  if (
    covering !== undefined &&
    !(await runtime.reconciliation.reportJoinedItem(tx, covering, kept.event.id))
  ) {
    covering = await find();
  }
  if (covering !== undefined) return Object.freeze({ itemId: covering, opened: false });
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    providerEventId: kept.event.id,
    // nothing is compared (plan D-1); the only currency Commerce records
    difference: money(0n, 'USD'),
    detectedAt: runtime.clock(),
  });
  await handOver(runtime, tx, 'ReconcileProviderFacts', [], actor, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return Object.freeze({ itemId: item.id, opened: true });
}

export interface ResolveUnmatchedItemInput {
  readonly actor: unknown;
  readonly reconciliationItemId: unknown;
  readonly reason: unknown;
  readonly expectedVersion?: unknown;
}

export interface ResolveUnmatchedItemData {
  readonly reconciliation_item: {
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly resolved_by_user_id: string | null;
    readonly resolved_at: string | null;
    readonly version: number;
  };
}

/**
 * `ResolveUnmatchedReconciliationItem` (plan D-8): a named staff member (the route: `payment.reconcile`,
 * two factors within 15 minutes) closes one open item of an unmatched report. An item of a payment, or
 * of another kind, is refused: those keep their own close, which checks the payment first. Here no
 * payment is known, so "not the payer" cannot be checked; the audit row names the person. A payout report
 * says from whose account it came, so a member of that company is refused: closing its item lets a payout
 * to that company go (G-COM-002-20, part 3). Every other report names no company. Closing says what a person found: it never settles the report, so a
 * dispute that a later capture joins still stops its payout (plan D-4).
 *
 * It also closes the item that lists the provider's unreadable events (G-COM-006-3). Its version moves with
 * every event added, so it closes only on the list the person read.
 *
 * It also closes the item of a company's onboarding request that has ended, or that the provider never
 * took, which then ends too (G-COM-002-11 (b)), or of one beside an account that the company has already: that item
 * names no payment either, and while it is open the company cannot be onboarded again. Here the company
 * is known, so its own members are refused. The same holds for the item about a company's account at the
 * provider (G-COM-002-7): closing it changes no answer of the provider, and the next payment or payout it
 * stops opens one again.
 *
 * A reported charge, refund or payout that no payment has is money that may be in the wrong place, so one person is
 * refused (`OUTSIDE_NEEDS_TWO`): two people end it (`SettleReconciliationItemOutside`).
 */
export async function resolveUnmatchedItemCommand(
  runtime: CommerceRuntime & {
    readonly onboardingIntents: PayeeOnboardingIntentRepository;
    readonly payeeReferences: PayeeReferenceRepository;
  },
  tx: Transaction,
  input: ResolveUnmatchedItemInput,
): Promise<CommandResult<ResolveUnmatchedItemData>> {
  const name = 'ResolveUnmatchedReconciliationItem';
  const actor = userActor(input.actor, name);
  const itemId = readId(input.reconciliationItemId, 'reconciliation_item_id');
  return observed(runtime, name, itemId, async () => {
    const resolved = await closeUnmatchedItem(runtime, tx, {
      actor,
      itemId,
      reason: reasonText(input.reason),
      expectedVersion: input.expectedVersion,
    });
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: resolved.id,
      data: Object.freeze({
        reconciliation_item: Object.freeze({
          id: resolved.id,
          kind: resolved.kind,
          status: resolved.status,
          resolved_by_user_id: resolved.resolvedByUserId,
          resolved_at: resolved.resolvedAt?.toISOString() ?? null,
          version: resolved.version,
        }),
      }),
    });
  });
}

/** The close itself, or the step of two people that ends in it; the item is still open when it was only stated. */
export async function closeUnmatchedItem(
  runtime: CommerceRuntime & {
    readonly onboardingIntents: PayeeOnboardingIntentRepository;
    readonly payeeReferences: PayeeReferenceRepository;
  },
  tx: Transaction,
  input: {
    readonly actor: UserActor;
    readonly itemId: string;
    readonly reason: string;
    readonly expectedVersion: unknown;
    readonly step?: SettlementStep;
  },
): Promise<ReconciliationItem> {
  const { actor, itemId, reason, step } = input;
  const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
  if (item === undefined) throw new AppError(COMMERCE_RECONCILIATION_ITEM_NOT_FOUND);
  const operationId = await runtime.reconciliation.operationOfItem(tx, item.id);
  const onboarding =
    operationId === undefined
      ? undefined
      : await runtime.onboardingIntents.lockOnboardingIntent(tx, operationId);
  const unmatched = item.paymentId === null && item.payoutId === null && UNMATCHED.has(item.kind);
  const company =
    onboarding?.payeeOrganizationId ?? (await runtime.payeeStatuses.payeeOfItem(tx, item.id));
  if (!unmatched && company === undefined) throw notApplicable('NOT_UNMATCHED');
  const companies =
    company === undefined
      ? await runtime.reconciliation.companiesOfPayoutReport(tx, item.id)
      : [company];
  if (companies.length > 0) {
    const own = await organizationsOf(runtime, actor.userId);
    if (companies.some((one) => own.includes(one))) throw notParticipant();
  }
  requireExpectedVersion(item.version, input.expectedVersion);
  if (item.status !== 'OPEN') throw notApplicable('RESOLVED');
  const needsTwo = meaningOfUnmatched(item.kind) !== null;
  if (needsTwo && step === undefined) throw notApplicable('OUTSIDE_NEEDS_TWO');
  let settled: ItemSettlement | undefined;
  if (step !== undefined) {
    if (!needsTwo) throw notApplicable('ONE_PERSON_CLOSES');
    // a report about the same object takes this lock before it looks for the item, so it is known here or comes later
    const about = await runtime.settlements.reportedObjectOf(tx, item.id);
    if (about !== null) {
      await runtime.reconciliation.lockProviderObject(tx, about.provider, about.reference);
    }
    await lockItemAsRead(runtime, tx, item);
    const evidence = await evidenceOfReport(runtime, tx, item.id);
    settled = await step(tx, { item, evidence, operationId: null });
    if (settled === undefined) return item;
  }
  if (onboarding?.resolution === null) {
    const { operationId: asked } = onboarding;
    // the company has its account under another request: nothing waits for this one, and it ends with its item
    const spare = await endIfSpare(runtime, tx, actor, asked);
    if (spare === 'LEFT') throw notApplicable('ANSWER_EXPECTED');
    if (spare === 'NO') {
      // the company would stay refused with nothing showing it
      if (!(await mayEndUntaken(runtime, tx, item.id, asked))) throw notApplicable('INTENT_OPEN');
      // the provider never made the account: the request ends with its item
      const resolution = 'NOT_APPLIED';
      await runtime.onboardingIntents.resolveOnboardingIntent(
        tx,
        asked,
        resolution,
        runtime.clock(),
      );
      await auditOnboarding(runtime, tx, {
        actor,
        action: 'payee.onboarding.close',
        intent: onboarding,
        resolution,
      });
    }
  }
  const resolved = await runtime.reconciliation.resolveReconciliationItem(tx, {
    id: item.id,
    version: item.version,
    resolvedByUserId: actor.userId,
    resolvedAt: runtime.clock(),
  });
  await runtime.audit(tx, {
    actor: { type: 'user', id: actor.userId },
    action: 'payment.reconciliation-item.resolve',
    resource: { type: 'reconciliation_item', id: item.id },
    reason,
    before: { status: item.status, version: item.version },
    after: {
      status: resolved.status,
      version: resolved.version,
      reconciliation_kind: item.kind,
      provider_event_id: item.providerEventId,
      ...settledBy(settled),
      ...(onboarding === undefined ? {} : { operation_id: onboarding.operationId }),
    },
  });
  return resolved;
}
