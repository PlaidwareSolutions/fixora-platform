import { type Money, type MoneyWire, toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';

import type {
  KeptHoldCharge,
  KeptHoldDecision,
  Payment,
  WorkRecordKind,
} from '../../domain/aggregates/model.js';
import { precondition } from '../../domain/state-machines/common.js';
import {
  latestHold,
  requestAuthorizationRelease,
  requestKeptHoldCharge,
} from '../../domain/state-machines/payment-operations.js';
import type { ApprovedScopeView, WorkRecord } from '../ports/ports.js';
import { isCaptureAttempt } from '../commands/capture-attempts.js';
import { isEverSaidCharged } from '../commands/ended-payments.js';
import { readReleaseStanding } from '../commands/hold-release.js';
import {
  chargeLimitOf,
  chargeStandingOf,
  chargeableJobOf,
  keptHoldOf,
  openDecisionOf,
  refusalOf,
  requireEvidence,
  requireFreeable,
  requireOutsider,
  workRecordsOf,
} from '../commands/kept-holds.js';
import { type KeptHoldDecisionDto, toKeptHoldDecisionDto } from './kept-hold-dto.js';
import {
  type CommerceRuntime,
  auditPayment,
  loadPayment,
  personOf,
  readId,
  requireDatabase,
  requireProviders,
  userActor,
} from '../commands/runtime.js';

/**
 * FIX-COM-005 box 4: what staff may decide about the kept hold of one payment now, and what they need to see
 * for it. It decides nothing: each command asks everything again. No amount is suggested. A staff member who
 * is the payer, or a member of the paid company, sees only that nothing is theirs to decide.
 */
export interface WorkRecordDto {
  readonly kind: WorkRecordKind;
  readonly id: string;
  readonly recorded_at: string;
  /** The name of a part, for example; `null` when there is nothing to say. */
  readonly label: string | null;
}

export interface KeptHoldOptionsDto {
  readonly payment_id: string;
  /** The version the commands expect. */
  readonly payment_version: number;
  readonly held: MoneyWire | null;
  /** The most that may be charged now; `null` while nothing may be. */
  readonly limit: MoneyWire | null;
  /** Why each outcome is refused now, in the commands' own words; `null` when it is possible. */
  readonly release_refusal: string | null;
  readonly charge_refusal: string | null;
  /** The records of the job a charge may name, newest first. */
  readonly records: readonly WorkRecordDto[];
  /** A charge that waits for its second person. */
  readonly proposal: {
    readonly decision: KeptHoldDecisionDto;
    /** The first person's own words. */
    readonly reason: string | null;
    readonly proposed_by_you: boolean;
    /** Why this person cannot confirm it now; `null` when they can. */
    readonly confirm_refusal: string | null;
  } | null;
}

/** What the other domains say, read outside any transaction of the answer. */
interface JobAnswers {
  readonly release: string | null;
  readonly charge: string | null;
  readonly scope: ApprovedScopeView | null;
  readonly price: Money | null;
  readonly records: readonly WorkRecord[];
}

async function askTheJob(runtime: CommerceRuntime, payment: Payment): Promise<JobAnswers> {
  const release = await refusalOf(() => requireFreeable(runtime, payment));
  let scope: ApprovedScopeView | null = null;
  let price: Money | null = null;
  let records: readonly WorkRecord[] = [];
  const charge = await refusalOf(async () => {
    ({ scope, price } = await chargeableJobOf(runtime, payment));
    records = await workRecordsOf(runtime, scope);
  });
  return { release, charge, scope, price, records };
}

/** Whether Commerce itself would let `amount` be charged now; `null` for the most that may be. */
async function requireChargeable(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  price: Money,
  userId: string,
  amount: Money | null,
): Promise<Money> {
  const charges = (await runtime.intents.listIntentsForPayment(tx, payment.id)).filter(
    isCaptureAttempt,
  );
  const { authorizations, held, standing } = await chargeStandingOf(
    runtime,
    tx,
    payment,
    charges,
    amount === null ? undefined : userId,
  );
  const limit = chargeLimitOf(held.amount, price);
  requestKeptHoldCharge(payment, {
    actor: personOf({ type: 'user', userId }),
    authorizations,
    limit,
    amount: amount ?? limit,
    standing,
    now: runtime.clock(),
  });
  return limit;
}

/** `GetKeptHoldOptions`, for staff. `onePersonAllowed` as in `ConfirmKeptHoldCharge`. */
export async function getKeptHoldOptions(
  runtime: CommerceRuntime,
  input: {
    readonly actor: unknown;
    readonly paymentId: unknown;
    readonly onePersonAllowed: boolean;
  },
): Promise<KeptHoldOptionsDto> {
  const actor = userActor(input.actor, 'GetKeptHoldOptions');
  const paymentId = readId(input.paymentId, 'payment_id');
  const database = requireDatabase(runtime);
  const seen = await database.transaction((tx) => loadPayment(runtime, tx, paymentId));
  const outsider = await refusalOf(async () => {
    requireProviders(runtime);
    await requireOutsider(runtime, seen, actor);
  });
  const job = await askTheJob(runtime, seen);
  return database.transaction(async (tx) => {
    const payment = await loadPayment(runtime, tx, paymentId);
    const held = latestHold(await runtime.payments.listAuthorizations(tx, paymentId));
    const release =
      outsider ??
      job.release ??
      (await refusalOf(async () => {
        await keptHoldOf(runtime, tx, payment);
        if (payment.state === 'AUTH_FAILED') {
          if (await isEverSaidCharged(runtime, tx, payment)) throw precondition('CHARGE_REPORTED');
          return;
        }
        requestAuthorizationRelease(payment, {
          authorizations: await runtime.payments.listAuthorizations(tx, paymentId),
          standing: await readReleaseStanding(runtime, tx, payment),
        });
      }));
    // set by the last question that found the charge possible: a new one, or the one that waits
    const most: { found: Money | null } = { found: null };
    const { price, scope } = job;
    const chargeable = async (amount: Money | null): Promise<string | null> =>
      outsider ??
      job.charge ??
      (await refusalOf(async () => {
        if (price === null) throw precondition('HOLD_NOT_KEPT');
        most.found = await requireChargeable(runtime, tx, payment, price, actor.userId, amount);
      }));
    const open = await openDecisionOf(runtime, tx, payment);
    const proposal =
      outsider === null && open?.decision.status === 'PROPOSED' ? open.decision : undefined;
    const asked = proposal?.charge ?? null;
    const charge =
      (await refusalOf(() => keptHoldOf(runtime, tx, payment))) ?? (await chargeable(null));
    return Object.freeze({
      payment_id: paymentId,
      payment_version: payment.version,
      held: held === undefined ? null : toWire(held.amount),
      proposal:
        proposal === undefined || asked === null
          ? null
          : Object.freeze({
              decision: toKeptHoldDecisionDto(proposal),
              reason: await reasonOf(runtime, tx, payment, actor.userId, asked),
              proposed_by_you: proposal.proposedByUserId === actor.userId,
              confirm_refusal: await confirmRefusal(proposal, asked),
            }),
      limit: most.found === null ? null : toWire(most.found),
      release_refusal: release,
      charge_refusal: charge,
      records: Object.freeze(
        [...(outsider === null ? job.records : [])]
          .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime())
          .map((record) =>
            Object.freeze({
              kind: record.kind,
              id: record.id,
              recorded_at: record.recordedAt.toISOString(),
              label: record.label,
            }),
          ),
      ),
    });

    async function confirmRefusal(
      { proposedByUserId }: KeptHoldDecision,
      wanted: KeptHoldCharge,
    ): Promise<string | null> {
      if (proposedByUserId === actor.userId && !input.onePersonAllowed) {
        return 'SECOND_PERSON_NEEDED';
      }
      return (
        (await chargeable(wanted.amount)) ??
        (await refusalOf(() => {
          if (scope === null) throw precondition('HOLD_NOT_KEPT');
          requireEvidence(job.records, wanted.evidence);
          return Promise.resolve();
        }))
      );
    }
  });
}

/** The first person's words, from their audit record; that somebody read them is audited as well. */
async function reasonOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  payment: Payment,
  userId: string,
  charge: KeptHoldCharge,
): Promise<string | null> {
  const reason = await runtime.auditedReason(tx, charge.proposedAuditId);
  await auditPayment(runtime, tx, {
    actor: { type: 'user', userId },
    action: 'payment.kept-hold.read-reason',
    before: payment,
    after: payment,
    extra: { read_audit_id: charge.proposedAuditId },
  });
  return reason;
}
