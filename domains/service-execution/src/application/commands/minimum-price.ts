import { type Money, compare, isSupportedCurrency, money, toWire } from '@fixora/money';
import { AppError, isAppError } from '@fixora/platform-errors';
import { isNoActiveVersion } from '@fixora/platform-policy';

import {
  SERVICE_MINIMUM_PRICE_NOT_USABLE,
  SERVICE_PRICE_BELOW_MINIMUM,
} from '../../domain/errors/service-application-errors.js';
import { MINIMUM_JOB_PRICE_POLICY_NAME } from '../../policies/minimum-job-price.js';
import { type ServiceRuntime, portUnavailable } from './runtime.js';

/**
 * G-SVC-006-1 (OD-W6-05, owner decision of 2026-12-24: a quote below the minimum is blocked and the
 * technician sees why). Both commands that write a price, `ConfirmScope` and `RequestScopeChange`,
 * run this before they append the scope version, so a refused price leaves nothing behind. The
 * minimum is the active version of `service.minimum-job-price`, never a value of the code:
 *
 * - no active version: nobody has approved an amount, so no minimum applies and the price is accepted
 *   (the same decision). The audit row says that none was in force;
 * - a version is active but unusable: it waits for a decision, is a placeholder where the composition
 *   does not accept one (Production), is invalid or in another currency:
 *   `SERVICE_MINIMUM_PRICE_NOT_USABLE`. A placeholder never stands in for an approved amount, and a
 *   fault is never read as "no minimum";
 * - a total below the minimum: `SERVICE_PRICE_BELOW_MINIMUM` with the minimum. Exactly the minimum
 *   is accepted. Whole minor units of one currency are compared, so nothing is rounded;
 * - any other failure of the policy port: the retryable port error (ADR-0011 S6), never a pass.
 *
 * The price itself is not sent to Trust & Risk (OD-SVC-006-03 option C: staff do not read it).
 */
export interface MinimumPriceApplied {
  readonly policy_name: string;
  /** Both `null` when no minimum was in force. */
  readonly policy_version: number | null;
  readonly policy_decision_id: string | null;
}

const NO_MINIMUM: MinimumPriceApplied = Object.freeze({
  policy_name: MINIMUM_JOB_PRICE_POLICY_NAME,
  policy_version: null,
  policy_decision_id: null,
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

export async function requireMinimumPrice(
  runtime: ServiceRuntime,
  context: { readonly workOrderId: string; readonly actorUserId: string },
  total: Money,
): Promise<MinimumPriceApplied> {
  if (runtime.policy === undefined) throw notUsable();
  let decision;
  try {
    decision = await runtime.policy.evaluate({
      policyName: MINIMUM_JOB_PRICE_POLICY_NAME,
      subject: { type: 'work_order', id: context.workOrderId },
      scope: { geography: {} },
      context: {
        work_order_id: context.workOrderId,
        placeholder_accepted: runtime.acceptPlaceholderValues,
      },
      operationId: runtime.newId(),
      actor: { type: 'user', id: context.actorUserId },
    });
  } catch (error) {
    if (isNoActiveVersion(error)) return NO_MINIMUM;
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED') throw notUsable();
    throw portUnavailable();
  }
  // an answer about another policy is no answer about this one (FIX-SVC-005 F-3)
  if (decision.policyName !== MINIMUM_JOB_PRICE_POLICY_NAME) throw portUnavailable();
  if (decision.outcome !== 'allow') throw notUsable();
  const version = versionNumberOf(decision.policyVersion);
  if (version === undefined) throw portUnavailable();
  let values;
  try {
    values = await runtime.policy.valuesOf(decision);
  } catch {
    throw portUnavailable();
  }
  const minimum = minimumOf(values);
  // the decided values are judged again here, so a wrong wiring can never pass a placeholder
  const placeholder = values.placeholder;
  if (
    minimum === undefined ||
    typeof placeholder !== 'boolean' ||
    (placeholder && !runtime.acceptPlaceholderValues) ||
    minimum.currency !== total.currency
  ) {
    throw notUsable();
  }
  if (compare(total, minimum) < 0) {
    throw new AppError(SERVICE_PRICE_BELOW_MINIMUM, {
      details: { minimum: { ...toWire(minimum) }, placeholder },
    });
  }
  return Object.freeze({
    policy_name: decision.policyName,
    policy_version: version,
    policy_decision_id: decision.decisionId,
  });
}
