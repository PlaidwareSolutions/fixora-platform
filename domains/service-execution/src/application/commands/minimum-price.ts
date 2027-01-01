import { type Money, compare, isSupportedCurrency, money, toWire } from '@fixora/money';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { isNoActiveVersion, undecidedVersionOf } from '@fixora/platform-policy';

import {
  SERVICE_MINIMUM_PRICE_NOT_USABLE,
  SERVICE_PRICE_BELOW_MINIMUM,
} from '../../domain/errors/service-application-errors.js';
import {
  MINIMUM_JOB_PRICE_POLICY_NAME,
  PLACEHOLDER_NOT_FOR_RELEASE,
} from '../../policies/minimum-job-price.js';
import type { ActivePolicyValues, ServicePolicyPort } from '../ports/policy.js';
import { type ServiceRuntime, portUnavailable, requestParties } from './runtime.js';

/**
 * G-SVC-006-1 (OD-W6-05, owner decision of 2026-12-24: a quote below the minimum is blocked and the
 * technician sees why; without an approved amount no minimum applies). Both commands that write a
 * price, `ConfirmScope` and `RequestScopeChange`, run this before they append the scope version, so a
 * refused price leaves nothing behind. The minimum is the active version of
 * `service.minimum-job-price` for the area of the job, never a value of the code:
 *
 * - no active version for the area: nobody has approved an amount, so the price is accepted and the
 *   audit row says `NONE`;
 * - a placeholder is no approved amount: a version whose amount waits for a decision, anywhere, or one
 *   marked `placeholder` where the composition accepts none (Production). The next wider area is asked,
 *   so it hides no approved minimum; without one no minimum applies and the audit row names the version
 *   and says `PLACEHOLDER_NOT_APPLIED`. Either way staff are told, in the same transaction. Trust &
 *   Risk refuses to approve or activate either in Production; this is the second line;
 * - the trade counts as the area does (C-10, founder direction of 2026-12-28, point 6): a version for the
 *   trade and the area comes before one for the area alone. Where a placeholder leaves two approved
 *   minimums of which neither is the more specific (one narrower by area, one by trade), nobody has said
 *   which counts: `SERVICE_MINIMUM_PRICE_NOT_USABLE`;
 * - an unknown trade: the versions for every trade apply. While a minimum for a single trade is in force
 *   anywhere, nobody can say whether it is the one of this job: `SERVICE_MINIMUM_PRICE_NOT_USABLE`;
 * - an unknown area: a version for everywhere applies here too. Without one the price is accepted only
 *   when no minimum is in force anywhere; else nobody can say whether it is the one of this job:
 *   `SERVICE_MINIMUM_PRICE_NOT_USABLE`;
 * - a version that is invalid or in another currency, or a resolution fault:
 *   `SERVICE_MINIMUM_PRICE_NOT_USABLE`. A fault is never read as "no minimum";
 * - a total below the minimum: `SERVICE_PRICE_BELOW_MINIMUM` with the minimum. Exactly the minimum
 *   is accepted. Whole minor units of one currency are compared, so nothing is rounded;
 * - any other failure of a port: the retryable port error (ADR-0011 S6), never a pass.
 *
 * The price itself is not sent to Trust & Risk (OD-SVC-006-03 option C: staff do not read it).
 */
export interface MinimumPriceApplied {
  readonly policy_name: string;
  /** `null` when no version was active. */
  readonly policy_version: number | null;
  /** `null` too when the version waits for a decision: Trust & Risk records none for it. */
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

type Geography = Readonly<Record<string, string>>;

/** The levels of a geography path, narrowest first (ADR-0010 PE-3). */
const LEVELS = ['serviceRegion', 'market', 'state', 'country'] as const;

/** The path without its narrowest level, or `undefined` when nothing is left to leave out. */
function wider(geography: Geography): Geography | undefined {
  const narrowest = LEVELS.find((level) => level in geography);
  if (narrowest === undefined) return undefined;
  return Object.fromEntries(Object.entries(geography).filter(([level]) => level !== narrowest));
}

type Answer =
  | { readonly kind: 'none' }
  | { readonly kind: 'placeholder'; readonly version: number; readonly decisionId: string | null }
  | {
      readonly kind: 'minimum';
      readonly version: number;
      readonly decisionId: string;
      readonly minimum: Money;
      readonly placeholder: boolean;
    };

/** A node of the scope of a job: its area, and its trade while that is asked for. */
interface Scope {
  readonly geography: Geography;
  readonly trade?: string;
}

/** What the version in force for `scope` says. Faults throw; only an absent amount is an answer. */
async function answerFor(
  runtime: ServiceRuntime,
  policy: ServicePolicyPort,
  context: PricedWork,
  scope: Scope,
): Promise<Answer> {
  let decision;
  try {
    decision = await policy.evaluate({
      policyName: MINIMUM_JOB_PRICE_POLICY_NAME,
      subject: { type: 'work_order', id: context.workOrderId },
      scope,
      context: {
        work_order_id: context.workOrderId,
        placeholder_accepted: runtime.acceptPlaceholderValues,
      },
      operationId: runtime.newId(),
      actor: { type: 'user', id: context.actorUserId },
    });
  } catch (error) {
    if (isNoActiveVersion(error)) return { kind: 'none' };
    const undecided = versionNumberOf(undecidedVersionOf(error) ?? '');
    if (undecided !== undefined) {
      return { kind: 'placeholder', version: undecided, decisionId: null };
    }
    if (isAppError(error) && error.code === 'POLICY_UNRESOLVED') throw notUsable();
    throw portUnavailable();
  }
  // an answer about another policy is no answer about this one (FIX-SVC-005 F-3)
  if (decision.policyName !== MINIMUM_JOB_PRICE_POLICY_NAME) throw portUnavailable();
  const version = versionNumberOf(decision.policyVersion);
  if (version === undefined) throw portUnavailable();
  const { decisionId } = decision;
  if (decision.outcome !== 'allow') {
    if (
      decision.outcome !== 'deny' ||
      !decision.reasonCodes.includes(PLACEHOLDER_NOT_FOR_RELEASE)
    ) {
      throw notUsable();
    }
    return { kind: 'placeholder', version, decisionId };
  }
  let values;
  try {
    values = await policy.valuesOf(decision);
  } catch {
    throw portUnavailable();
  }
  const minimum = minimumOf(values);
  const placeholder = values.placeholder;
  if (minimum === undefined || typeof placeholder !== 'boolean') throw notUsable();
  // the decided values are judged again here, so a wrong wiring never makes a placeholder a minimum
  if (placeholder && !runtime.acceptPlaceholderValues) {
    return { kind: 'placeholder', version, decisionId };
  }
  return { kind: 'minimum', version, decisionId, minimum, placeholder };
}

type Minimum = Extract<Answer, { kind: 'minimum' }>;

/** Every version in force; without an answer the caller cannot know, so it fails closed. */
async function activeVersions(policy: ServicePolicyPort): Promise<readonly ActivePolicyValues[]> {
  if (policy.activeValues === undefined) throw notUsable();
  try {
    return await policy.activeValues(MINIMUM_JOB_PRICE_POLICY_NAME);
  } catch {
    throw portUnavailable();
  }
}

/**
 * The minimum of the job. The version Trust & Risk names counts; when it is a placeholder, the versions
 * it stood before are asked for: the same area for every trade, and the next wider area for the trade.
 */
async function minimumFor(
  runtime: ServiceRuntime,
  policy: ServicePolicyPort,
  context: PricedWork,
  own: Scope,
  placeholders: Map<number, string | null>,
): Promise<Minimum | undefined> {
  const found = new Map<number, Minimum>();
  const asked = new Set<string>();
  const waiting: Scope[] = [own];
  for (let scope = waiting.shift(); scope !== undefined; scope = waiting.shift()) {
    const { geography } = scope;
    const key = JSON.stringify([LEVELS.map((level) => geography[level]), scope.trade]);
    if (asked.has(key)) continue;
    asked.add(key);
    const answer = await answerFor(runtime, policy, context, scope);
    if (answer.kind === 'minimum') found.set(answer.version, answer);
    if (answer.kind !== 'placeholder') continue;
    if (!placeholders.has(answer.version)) placeholders.set(answer.version, answer.decisionId);
    if (scope.trade !== undefined) waiting.push({ geography: scope.geography });
    const next = wider(scope.geography);
    if (next !== undefined) waiting.push({ ...scope, geography: next });
  }
  const minimums = [...found.values()];
  const [first, ...others] = minimums;
  if (others.length === 0) return first;
  // ADR-0010 PE-5: the version at least as specific as every other, by area and by trade
  const scopes = new Map(
    (await activeVersions(policy)).map((version) => [
      versionNumberOf(version.policyVersion),
      version.scope,
    ]),
  );
  const winner = minimums.find((one) =>
    minimums.every((other) => {
      const [a, b] = [scopes.get(one.version), scopes.get(other.version)];
      return a !== undefined && b !== undefined && a.levels >= b.levels && (a.trade || !b.trade);
    }),
  );
  if (winner === undefined) throw notUsable();
  return winner;
}

/**
 * Refuses while a minimum is in force that may be the one of this job: anywhere for a job of unknown
 * area, for a single trade for a job of unknown trade.
 */
async function requireNoneInForce(
  runtime: ServiceRuntime,
  policy: ServicePolicyPort,
  only: 'every-version' | 'trade-versions',
): Promise<void> {
  const versions = await activeVersions(policy);
  const sets = versions.some(
    ({ values, scope }) =>
      (only === 'every-version' || scope.trade) &&
      values !== null &&
      (values.placeholder !== true || runtime.acceptPlaceholderValues),
  );
  if (sets) throw notUsable();
}

/** Supply's id of the trade of the job; `null` while nobody can name it. */
async function tradeOf(runtime: ServiceRuntime, tradeCode: string): Promise<string | null> {
  if (runtime.trades === undefined) return null;
  try {
    return await runtime.trades.tradeId(tradeCode);
  } catch {
    throw portUnavailable();
  }
}

export async function requireMinimumPrice(
  runtime: ServiceRuntime,
  tx: Transaction,
  context: PricedWork,
  total: Money,
): Promise<MinimumPriceApplied> {
  const { policy } = runtime;
  if (policy === undefined) throw notUsable();
  const request = await requestParties(runtime, context.serviceRequestId);
  if (request === null) throw portUnavailable();
  const placeholders = new Map<number, string | null>();
  const trade = await tradeOf(runtime, request.tradeCode);
  const answer = await minimumFor(
    runtime,
    policy,
    context,
    { geography: request.geography ?? {}, ...(trade === null ? {} : { trade }) },
    placeholders,
  );
  if (trade === null) await requireNoneInForce(runtime, policy, 'trade-versions');
  const judged = (
    version: number,
    decisionId: string | null,
    minimum_price: MinimumPriceApplied['minimum_price'],
  ): MinimumPriceApplied =>
    Object.freeze({
      policy_name: MINIMUM_JOB_PRICE_POLICY_NAME,
      policy_version: version,
      policy_decision_id: decisionId,
      minimum_price,
    });
  let result: MinimumPriceApplied;
  if (answer !== undefined) {
    const { minimum, placeholder } = answer;
    if (minimum.currency !== total.currency) throw notUsable();
    if (compare(total, minimum) < 0) {
      throw new AppError(SERVICE_PRICE_BELOW_MINIMUM, {
        details: { minimum: { ...toWire(minimum) }, placeholder },
      });
    }
    result = judged(answer.version, answer.decisionId, 'APPLIED');
  } else {
    if (request.geography === null) await requireNoneInForce(runtime, policy, 'every-version');
    // the version of the job's own area is the one the audit names
    const [first] = placeholders;
    result = first === undefined ? NO_MINIMUM : judged(...first, 'PLACEHOLDER_NOT_APPLIED');
  }
  await closeSettled(runtime, policy, tx);
  for (const version of placeholders.keys()) {
    await tellStaff(runtime, tx, context.workOrderId, version);
  }
  return result;
}

/** Closes the records of placeholders that are no longer in force; an unread list closes nothing. */
async function closeSettled(
  runtime: ServiceRuntime,
  policy: ServicePolicyPort,
  tx: Transaction,
): Promise<void> {
  const alert = runtime.minimumPriceAlert;
  const open = (await alert?.openVersions(tx)) ?? [];
  if (alert === undefined || policy.activeValues === undefined || open.length === 0) return;
  let versions;
  try {
    versions = await policy.activeValues(MINIMUM_JOB_PRICE_POLICY_NAME);
  } catch {
    return;
  }
  const active = new Set(versions.map(({ policyVersion }) => versionNumberOf(policyVersion)));
  for (const version of open) if (!active.has(version)) await alert.close(tx, version);
}

/** One record per version on the staff list of failed jobs, and a log line for an operator. */
async function tellStaff(
  runtime: ServiceRuntime,
  tx: Transaction,
  workOrderId: string,
  version: number,
): Promise<void> {
  await runtime.minimumPriceAlert?.open(tx, { version, workOrderId, at: runtime.clock() });
  try {
    runtime.logger.error('service minimum price is a placeholder and was not applied', {
      aggregate_type: 'WorkOrder',
      aggregate_id: workOrderId,
      policy_version: version,
      ops_review: true,
    });
  } catch {
    // telemetry never fails the work
  }
}
