import { type Money, compare, isSupportedCurrency, money, toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { isNoActiveVersion } from '@fixora/platform-policy';

import {
  SERVICE_MINIMUM_PRICE_NOT_USABLE,
  SERVICE_PRICE_BELOW_MINIMUM,
} from '../../domain/errors/service-application-errors.js';
import {
  MINIMUM_JOB_PRICE_POLICY_NAME,
  PLACEHOLDER_NOT_FOR_RELEASE,
} from '../../policies/minimum-job-price.js';
import { type ServiceRuntime, portUnavailable, requestParties } from './runtime.js';

/**
 * G-SVC-006-1 (OD-W6-05, owner decision of 2026-12-24: a quote below the minimum is blocked and the
 * technician sees why; without an approved amount no minimum applies). Both commands that write a
 * price, `ConfirmScope` and `RequestScopeChange`, run this before they append the scope version, so a
 * refused price leaves nothing behind. The minimum is the active version of
 * `service.minimum-job-price` for the area of the job, never a value of the code:
 *
 * - no active version for the area: nobody has approved an amount, so the price is accepted and the
 *   audit row says `NONE`. With an unknown area that answer proves nothing (a version of the real area
 *   may exist), so the price is refused: `SERVICE_MINIMUM_PRICE_NOT_USABLE`;
 * - a placeholder where the composition accepts none (Production): it is no approved amount, so no
 *   minimum applies either. The audit row names the version and says `PLACEHOLDER_NOT_APPLIED`, and
 *   staff are told, in the same transaction. Its activation in Production is refused by Trust & Risk;
 *   this is the second line;
 * - a version that waits for a decision, is invalid or is in another currency:
 *   `SERVICE_MINIMUM_PRICE_NOT_USABLE`. A fault is never read as "no minimum";
 * - a total below the minimum: `SERVICE_PRICE_BELOW_MINIMUM` with the minimum. Exactly the minimum
 *   is accepted. Whole minor units of one currency are compared, so nothing is rounded;
 * - any other failure of a port: the retryable port error (ADR-0011 S6), never a pass.
 *
 * The price itself is not sent to Trust & Risk (OD-SVC-006-03 option C: staff do not read it).
 */
export interface MinimumPriceApplied {
  readonly policy_name: string;
  /** Both `null` when no version was active. */
  readonly policy_version: number | null;
  readonly policy_decision_id: string | null;
  /** What the version meant for the price; only `APPLIED` is a comparison with a minimum. */
  readonly minimum_price: 'APPLIED' | 'NONE' | 'PLACEHOLDER_NOT_APPLIED';
}

const NO_MINIMUM: MinimumPriceApplied = Object.freeze({
  policy_name: MINIMUM_JOB_PRICE_POLICY_NAME,
  policy_version: null,
  policy_decision_id: null,
  minimum_price: 'NONE',
});

const notUsable = (): AppError =>
  new AppError(SERVICE_MINIMUM_PRICE_NOT_USABLE, { details: { ops_review: true } });

/** The decided minimum as `Money`, or `undefined` for values no version may carry. */
function minimumOf(values: Readonly<Record<string, unknown>>): Money | undefined {
  const { minimumAmountMinor: amount, currency } = values;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) return undefined;
  if (typeof currency !== 'string' || !isSupportedCurrency(currency)) return undefined;
  return money(BigInt(amount), currency);
}

/** Trust & Risk's label `v<n>` as the number an audit row holds (as the completion's row does). */
const versionNumberOf = (label: string): number | undefined => {
  const version = Number(/^v(?<digits>\d+)$/.exec(label)?.groups?.digits);
  return version > 0 && Number.isSafeInteger(version) ? version : undefined;
};

interface PricedWork {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  readonly actorUserId: string;
}

export async function requireMinimumPrice(
  runtime: ServiceRuntime,
  tx: Transaction,
  context: PricedWork,
  total: Money,
): Promise<MinimumPriceApplied> {
  if (runtime.policy === undefined) throw notUsable();
  const request = await requestParties(runtime, context.serviceRequestId);
  if (request === null) throw portUnavailable();
  let decision;
  try {
    decision = await runtime.policy.evaluate({
      policyName: MINIMUM_JOB_PRICE_POLICY_NAME,
      subject: { type: 'work_order', id: context.workOrderId },
      scope: { geography: request.geography ?? {} },
      context: {
        work_order_id: context.workOrderId,
        placeholder_accepted: runtime.acceptPlaceholderValues,
      },
      operationId: runtime.newId(),
      actor: { type: 'user', id: context.actorUserId },
    });
  } catch (error) {
    if (isNoActiveVersion(error)) {
      if (request.geography === null) throw notUsable();
      await runtime.minimumPriceAlert?.close(tx);
      return NO_MINIMUM;
    }
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED') throw notUsable();
    throw portUnavailable();
  }
  // an answer about another policy is no answer about this one (FIX-SVC-005 F-3)
  if (decision.policyName !== MINIMUM_JOB_PRICE_POLICY_NAME) throw portUnavailable();
  const version = versionNumberOf(decision.policyVersion);
  if (version === undefined) throw portUnavailable();
  const judged = (minimum_price: MinimumPriceApplied['minimum_price']): MinimumPriceApplied =>
    Object.freeze({
      policy_name: decision.policyName,
      policy_version: version,
      policy_decision_id: decision.decisionId,
      minimum_price,
    });
  if (decision.outcome !== 'allow') {
    if (
      decision.outcome !== 'deny' ||
      !decision.reasonCodes.includes(PLACEHOLDER_NOT_FOR_RELEASE)
    ) {
      throw notUsable();
    }
    await tellStaff(runtime, tx, context.workOrderId);
    return judged('PLACEHOLDER_NOT_APPLIED');
  }
  let values;
  try {
    values = await runtime.policy.valuesOf(decision);
  } catch {
    throw portUnavailable();
  }
  const minimum = minimumOf(values);
  const placeholder = values.placeholder;
  if (minimum === undefined || typeof placeholder !== 'boolean') throw notUsable();
  // the decided values are judged again here, so a wrong wiring never makes a placeholder a minimum
  if (placeholder && !runtime.acceptPlaceholderValues) {
    await tellStaff(runtime, tx, context.workOrderId);
    return judged('PLACEHOLDER_NOT_APPLIED');
  }
  if (minimum.currency !== total.currency) throw notUsable();
  if (compare(total, minimum) < 0) {
    throw new AppError(SERVICE_PRICE_BELOW_MINIMUM, {
      details: { minimum: { ...toWire(minimum) }, placeholder },
    });
  }
  await runtime.minimumPriceAlert?.close(tx);
  return judged('APPLIED');
}

/** One record on the staff list of failed jobs, and a log line for an operator. */
async function tellStaff(
  runtime: ServiceRuntime,
  tx: Transaction,
  workOrderId: string,
): Promise<void> {
  await runtime.minimumPriceAlert?.open(tx, { workOrderId, at: runtime.clock() });
  try {
    runtime.logger.error('service minimum price is a placeholder and was not applied', {
      aggregate_type: 'WorkOrder',
      aggregate_id: workOrderId,
      ops_review: true,
    });
  } catch {
    // telemetry never fails the work
  }
}
