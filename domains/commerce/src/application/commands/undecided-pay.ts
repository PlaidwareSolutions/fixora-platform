import { isZero, money } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { getContext, runWithContext } from '@fixora/platform-observability';

import type { Payment, Payout, ReconciliationItem, Refund } from '../../domain/aggregates/model.js';
import { disputeStands } from '../../domain/state-machines/dispute-result.js';
import { PAYMENT_STATES_CHARGED } from '../../domain/value-objects/vocabulary.js';
import { RECONCILE_PAYMENTS_ACTOR } from './actors.js';
import { isWriteConflict } from './advance.js';
import { CHARGED_JOB_ITEM } from './ended-job-charge.js';
import { isHoldEndItem } from './customer-items.js';
import { disputeReturnOf, isGivenBack } from './given-back.js';
import { WAITING, heldPayouts } from './held-payouts.js';
import type { PayoutRuntime } from './payout-commands.js';
import { refundsSaidFailed } from './refund-failed.js';
import { refundsThatMayTakeMoney } from './refund-unpaid.js';
import { handOver, requireDatabase } from './runtime.js';
import {
  UNDECIDED_PAY_KINDS,
  type UndecidedPayKind,
  isUndecidedPayItem,
} from './undecided-pay-item.js';

/** An open item of one of these tells already that nobody decided the pay (G-COM-002-27 for the last one). */
const TOLD_BY = Object.freeze([...UNDECIDED_PAY_KINDS, CHARGED_JOB_ITEM]);

/** Payments read at a time by the check. */
const BATCH = 100;
/** More than one payment can have. */
const PAYOUTS_READ = 50;
const OPERATION = 'EvaluatePayoutEligibility';
const ACTOR = RECONCILE_PAYMENTS_ACTOR;

/**
 * Whether nobody decided the pay of a charge that two people recorded: as the company's list has it
 * (`payWaitingOf`), and besides for a job that ended.
 */
async function isRecordedPayWaiting(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
  job: 'APPROVED_PRICE' | 'OTHER_PAYMENT' | 'ENDED',
): Promise<boolean> {
  if (job === 'APPROVED_PRICE') return true;
  if (job === 'OTHER_PAYMENT') {
    // beside another payment that was charged: the pay goes the ordinary way with that one
    const others = await runtime.payments.listPaymentsForWorkOrder(tx, payment.workOrderId);
    if (others.some((o) => !o.besideLive && PAYMENT_STATES_CHARGED.includes(o.state))) return false;
  }
  // the work of a job that ended was charged by a decision of two people before: that pay still waits, as it does
  // for a charge that Fixora made itself (G-COM-005-57)
  if (job === 'ENDED' && (await wasUnfinishedWorkDecided(runtime, tx, payment))) return true;
  // for a job that ended nobody decided what the company gets, and no other item or list says that it waits
  return !(await isGivenBack(runtime, tx, payment));
}

/** Two people decided to charge the work, whatever became of that charge; nothing later replaced the decision. */
async function wasUnfinishedWorkDecided(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  return (await runtime.keptHolds.listDecisions(tx, payment.id)).some(
    (d) => d.outcome === 'CHARGE' && d.decidedAt !== null && d.status !== 'OVERTAKEN',
  );
}

interface UndecidedPay {
  /** The causes that hold now, the one that is told first in front. */
  readonly causes: readonly UndecidedPayKind[];
  /** The payout that waits; none for a charge that two people recorded. */
  readonly payout: Payout | undefined;
}

/** Why the pay of this payment waits for a rule. The caller holds the payment's lock to act on it. */
async function undecidedPayOf(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<UndecidedPay> {
  const none: UndecidedPay = { causes: [], payout: undefined };
  if (!PAYMENT_STATES_CHARGED.includes(payment.state)) return none;
  const job = await runtime.keptHolds.recordedChargeJob(tx, payment.id);
  if (job !== null) {
    // it has no payout, so a refund or a dispute of it adds no question: how much the company gets is open anyway
    return (await isRecordedPayWaiting(runtime, tx, payment, job))
      ? { causes: ['PAY_WAITS_CHARGE_DIFFERS'], payout: undefined }
      : none;
  }
  const payouts = await runtime.payoutRecords.listPayoutsOfPayment(tx, payment.id, PAYOUTS_READ);
  const payout = payouts.find((p) => WAITING.includes(p.state));
  if (payout === undefined) return none;
  const causes: UndecidedPayKind[] = [];
  if (!(await isWorkCompleted(runtime, tx, payment))) {
    if (!(await isUnfinishedWorkCharged(runtime, tx, payment))) return none;
    // the payout is refused for good without a completion, whatever is given back later
    causes.push('PAY_WAITS_UNFINISHED_JOB');
  }
  const byBank = await disputeReturnOf(runtime, tx, payment);
  if (byBank !== null && !isZero(byBank)) causes.push('PAY_WAITS_DISPUTE_LOST');
  else if (await isDisputeUnsettled(runtime, tx, payment)) {
    causes.push('PAY_WAITS_DISPUTE_UNSETTLED');
  }
  const refunds = await runtime.payments.listRefunds(tx, payment.id);
  const failed = await refundsSaidFailed(runtime, tx, payment, refunds);
  const isBack = ({ id, status, outside = [] }: Refund): boolean =>
    (status === 'COMPLETED' && !failed.has(id)) ||
    // or two people wrote down that the customer got it another way (G-COM-005-40)
    outside.some((o) => o.confirmedAt !== null);
  if (refunds.some(isBack)) {
    causes.push('PAY_WAITS_REFUND_PAID');
  } else if (await isRefundUnclear(runtime, tx, payment)) {
    causes.push('PAY_WAITS_REFUND_UNCLEAR');
  }
  return { causes, payout };
}

/** Whether a dispute refuses the payout and no item about one is open: that item would tell of it. */
async function isDisputeUnsettled(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  if (payment.state !== 'DISPUTED') return false;
  const reports = await runtime.providerEvents.listDisputeReports(tx, payment.id);
  if (reports.some((report) => report.itemOpen)) return false;
  const disputes = await runtime.payments.listDisputes(tx, payment.id);
  const check = await runtime.providerEvents.latestDisputeCheck(tx, payment.id);
  return !disputeStands(payment, disputes, reports, check);
}

/**
 * Whether a refund that may have been paid holds the payout (`refundsThatMayTakeMoney`) and no open item tells of
 * that refund. A request that is still open is under way: its item cannot be closed, or the regular check opens one.
 */
async function isRefundUnclear(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  const holding = await refundsThatMayTakeMoney(runtime, tx, payment, { butUnplaced: true });
  if (holding.length === 0) return false;
  const intents = await runtime.intents.listIntentsForPayment(tx, payment.id);
  for (const refund of holding) {
    const request = intents.find((intent) => intent.refundId === refund.id);
    if (request?.resolution === null) continue;
    const items =
      request === undefined
        ? // a refund that Fixora never asked for: its alerts name the payment only
          (await runtime.reconciliation.listReconciliationItemsForPayment(tx, payment.id)).filter(
            (item) => !isUndecidedPayItem(item) && !isHoldEndItem(item),
          )
        : await runtime.reconciliation.listItemsOfOperation(tx, request.operationId);
    if (!items.some((item) => item.status === 'OPEN')) return true;
  }
  return false;
}

async function isWorkCompleted(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  const facts = await runtime.consumedFacts.serviceFactsOf(tx, payment.workOrderId);
  return facts.some((fact) => fact.kind === 'WORK_COMPLETED');
}

/** Two people charged the work of a job that ended before it was completed. */
async function isUnfinishedWorkCharged(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
): Promise<boolean> {
  const decisions = await runtime.keptHolds.listDecisions(tx, payment.id);
  return (
    decisions.some((d) => d.outcome === 'CHARGE' && d.status === 'DECIDED') ||
    // also when that charge was first said to have taken nothing, and the decision ended as one not charged
    (await runtime.keptHolds.chargedDecision(tx, payment.id)) !== null
  );
}

/**
 * Tells a person, under the payment's lock; `undefined` when nothing was written. One open item for each payment,
 * also when two causes hold: the first of `UNDECIDED_PAY_KINDS`. The next one follows once that item is closed,
 * which only works after its own cause is gone. A payout that a dispute check holds back has its own item
 * already (G-COM-005-34), and so has a charge whose job ended before its work was completed (G-COM-002-27): a
 * completion that comes late adds no second item beside that one, and this check tells once it is closed.
 */
async function tell(
  runtime: PayoutRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<UndecidedPayKind | undefined> {
  const payment = await runtime.payments.lockPayment(tx, paymentId);
  if (payment === undefined) return undefined;
  const items = await runtime.reconciliation.listReconciliationItemsForPayment(tx, paymentId);
  if (items.some((item) => item.status === 'OPEN' && TOLD_BY.includes(item.kind))) return undefined;
  const { causes, payout } = await undecidedPayOf(runtime, tx, payment);
  const [kind] = causes;
  if (kind === undefined || (await heldPayouts(runtime, tx, payment)).length > 0) return undefined;
  const item = await runtime.reconciliation.createReconciliationItem(tx, {
    id: runtime.newId(),
    kind,
    paymentId,
    ...(payout === undefined ? {} : { payoutId: payout.id }),
    // nothing is compared: how much the company gets is what nobody decided
    difference: money(0n, payment.currency),
    detectedAt: runtime.clock(),
  });
  await handOver(runtime, tx, OPERATION, [], ACTOR, [
    { kind: 'RECONCILIATION_ITEM_OPENED', reconciliationItemId: item.id },
  ]);
  return kind;
}

/** Whether this item tells of pay that still waits for its rule: it is all that shows the case, so it stays. */
export async function isSignOfUndecidedPay(
  runtime: PayoutRuntime,
  tx: Transaction,
  payment: Payment,
  item: Pick<ReconciliationItem, 'kind'>,
): Promise<boolean> {
  if (!isUndecidedPayItem(item)) return false;
  const locked = await runtime.payments.lockPayment(tx, payment.id);
  if (locked === undefined) return false;
  const { causes } = await undecidedPayOf(runtime, tx, locked);
  return causes.some((cause) => cause === item.kind);
}

export interface UndecidedPayRun {
  /** Stops between payments (the runner's signal and bound). */
  readonly shouldStop?: () => boolean;
  readonly batch?: number;
}

export interface UndecidedPaySummary {
  readonly examined: number;
  /** Counts only; never an id. */
  readonly outcomes: Readonly<Record<string, number>>;
  readonly interrupted: boolean;
}

/**
 * The step of the regular record-only check that tells of such pay. It asks no provider. The database picks the
 * payments that can have a cause and have no open item of these kinds, so pay that only waits for its review
 * period costs nothing here, and neither does pay a person was told of. A run reads them batch by batch to the
 * end; one that is stopped goes on from there next time, as this process remembers it.
 */
export function createTellOfUndecidedPay(
  runtime: PayoutRuntime,
): (run?: UndecidedPayRun) => Promise<UndecidedPaySummary> {
  let afterPayment: string | undefined;

  async function sweep(run: UndecidedPayRun): Promise<UndecidedPaySummary> {
    const outcomes: Record<string, number> = {};
    const count = (key: string): void => {
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    };
    const codes = new Set<string>();
    const database = requireDatabase(runtime);
    const limit = run.batch ?? BATCH;
    let examined = 0;
    let interrupted = false;
    let more = true;
    while (more && !interrupted) {
      if (run.shouldStop?.() === true) {
        interrupted = true;
        break;
      }
      const from = afterPayment;
      const page = await database.transaction((tx) =>
        runtime.payoutRecords.listPaymentsWithUndecidedPay(tx, {
          waiting: WAITING,
          toldBy: TOLD_BY,
          limit,
          ...(from === undefined ? {} : { afterPaymentId: from }),
        }),
      );
      for (const paymentId of page) {
        if (run.shouldStop?.() === true) {
          interrupted = true;
          break;
        }
        examined += 1;
        afterPayment = paymentId;
        try {
          const told = await database.transaction((tx) => tell(runtime, tx, paymentId));
          if (told !== undefined) count(`undecided_pay_item_${told.toLowerCase()}`);
        } catch (error) {
          // another writer moved it meanwhile: the next run looks again
          if (isWriteConflict(error)) {
            count('undecided_pay_conflict');
            continue;
          }
          codes.add(isAppError(error) ? error.code : 'INTERNAL');
          count('undecided_pay_failed');
        }
      }
      more = page.length === limit;
    }
    if (!interrupted) afterPayment = undefined;
    if (codes.size > 0) {
      try {
        // counts and stable codes only, never an id
        runtime.logger.warn('commerce undecided pay: staff were not told of every payment', {
          operation: 'TellOfUndecidedPay',
          failed: outcomes.undecided_pay_failed ?? 0,
          error_codes: [...codes].sort().join(','),
        });
      } catch {
        // telemetry never fails the work it observes
      }
    }
    return Object.freeze({ examined, outcomes: Object.freeze(outcomes), interrupted });
  }

  return (run: UndecidedPayRun = {}) =>
    getContext() !== undefined
      ? sweep(run)
      : runWithContext({ correlation_id: runtime.newId() }, () => sweep(run));
}
