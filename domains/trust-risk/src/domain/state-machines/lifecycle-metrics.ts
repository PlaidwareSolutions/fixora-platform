import { isAppError } from '@fixora/platform-errors';
import {
  type Logger,
  type Telemetry,
  defineCounter,
  defineGauge,
} from '@fixora/platform-observability';

/*
 * The Trust & Risk lifecycle instruments and the refusal record (FIX-RISK-003 decision D15). A
 * refused transition is any `AppError` that is not retryable: a stable refusal code of D3, the
 * platform `VERSION_CONFLICT`, or a database guard refusal (`RISK_WRITE_REJECTED`,
 * `POLICY_SCOPE_CONFLICT`). It is logged once at `warn` and counted. A serialization or
 * availability failure is retryable, is not a refusal and is neither logged here nor counted; a
 * `TypeError` (a programming error) is not either. The labels are closed sets; no identifier,
 * value, reason or subject is ever a label, and the log line carries only identifiers and closed
 * codes.
 */

/** Lifecycle transitions refused with a stable code; nothing of the refused transition was written. */
export const POLICY_TRANSITION_REFUSED = defineCounter({
  name: 'trust_risk.policy_transition.refused',
  unit: '1',
  description:
    'Trust & Risk policy version and retention hold transitions refused with a stable error code',
  labels: ['operation', 'error_code'],
});

/*
 * The FIX-RISK-002 instruments (decision D19), declared here beside the FIX-RISK-003 one so the
 * domain keeps a single instrument list. Closed labels only: no policy name (a name may have 128
 * characters and a label value at most 64), no subject, value, context or reason.
 */

/** Lookups of the Trust & Risk policy source, by closed result (D8). */
export const POLICY_SOURCE_LOOKUP = defineCounter({
  name: 'trust_risk.policy_source.lookup',
  unit: '1',
  description:
    'Trust & Risk PolicySource lookups by result: found, none, conflict (resolution failed closed) or error (the read failed)',
  labels: ['result'],
});

/** Trust & Risk commands and queries that ended in a refusal or a failure, by error code. */
export const COMMAND_FAILED = defineCounter({
  name: 'trust_risk.command.failed',
  unit: '1',
  description:
    'Trust & Risk lifecycle commands, hold commands and queries that were refused or failed, by operation and error code',
  labels: ['command', 'error_code'],
});

/** Decisions `EvaluatePolicy` recorded (a repeat of an operation id is not counted again). */
export const POLICY_DECISION_RECORDED = defineCounter({
  name: 'trust_risk.policy_decision.recorded',
  unit: '1',
  description: 'Policy decisions recorded by EvaluatePolicy, by outcome (allow, deny, review)',
  labels: ['outcome'],
});

/**
 * `EvaluatePolicy` calls that returned no outcome, by error code: `POLICY_UNRESOLVED`,
 * `POLICY_SOURCE_UNAVAILABLE`, a `DATABASE_*` code, a refusal before evaluation, or a programming
 * error by its name.
 */
export const POLICY_EVALUATION_FAILED = defineCounter({
  name: 'trust_risk.policy_evaluation.failed',
  unit: '1',
  description: 'EvaluatePolicy calls that returned no outcome, by error code',
  labels: ['error_code'],
});

/** Business health: policies whose applicable `ACTIVE` version holds a governed placeholder. */
export const POLICY_PLACEHOLDER_ACTIVE = defineGauge({
  name: 'trust_risk.policy.placeholder_active',
  unit: '1',
  description:
    'Policies whose ACTIVE version in force holds a governed placeholder, so every evaluation of it fails closed',
  labels: [],
});

/**
 * Business health (FIX-RISK-006 D-11): findings waiting for a person (`OPEN` or `ACKNOWLEDGED`) by
 * severity token. One value per severity of the scale is set at every sample, zero included, so a
 * cleared queue reads zero.
 */
export const RISK_FINDINGS_OPEN = defineGauge({
  name: 'trust_risk.risk_findings.open',
  unit: '1',
  description: 'Risk findings waiting for a person, by severity',
  labels: ['severity'],
});

/** Every instrument the Trust & Risk domain declares. */
export const TRUST_RISK_INSTRUMENTS = Object.freeze([
  POLICY_TRANSITION_REFUSED,
  POLICY_SOURCE_LOOKUP,
  COMMAND_FAILED,
  POLICY_DECISION_RECORDED,
  POLICY_EVALUATION_FAILED,
  POLICY_PLACEHOLDER_ACTIVE,
  RISK_FINDINGS_OPEN,
]);

/** The log message of a refusal; fixed, so a search finds every one. */
export const REFUSAL_MESSAGE = 'trust-risk lifecycle transition refused';

/**
 * What a refusal line may carry besides `error_code` and `operation`: the policy name (only once it
 * is a declared or stored name, never caller text), the version id, the hold id and the hold kind.
 * The lifecycle fills it as it learns them.
 */
export interface RefusalContext {
  policy_name?: string;
  policy_version_id?: string;
  hold_id?: string;
  hold_kind?: string;
}

/** Runs one lifecycle operation and records its refusal, if any, before rethrowing it unchanged. */
export interface RefusalRecorder {
  observe<T>(operation: string, context: RefusalContext, work: () => Promise<T>): Promise<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Checks the injected logger and telemetry; a wrong one is a `TypeError` at construction. */
export function refusalRecorder(
  owner: string,
  logger: Logger,
  telemetry: Telemetry,
): RefusalRecorder {
  if (!isRecord(logger) || typeof logger.warn !== 'function') {
    throw new TypeError(`${owner}: logger must be a Logger`);
  }
  if (!isRecord(telemetry) || typeof telemetry.counter !== 'function') {
    throw new TypeError(`${owner}: telemetry must be a Telemetry`);
  }
  const refused = telemetry.counter(POLICY_TRANSITION_REFUSED);

  function record(operation: string, code: string, context: RefusalContext): void {
    try {
      logger.warn(REFUSAL_MESSAGE, {
        error_code: code,
        operation,
        ...(context.policy_name === undefined ? {} : { policy_name: context.policy_name }),
        ...(context.policy_version_id === undefined
          ? {}
          : { policy_version_id: context.policy_version_id }),
        ...(context.hold_id === undefined ? {} : { hold_id: context.hold_id }),
        ...(context.hold_kind === undefined ? {} : { hold_kind: context.hold_kind }),
      });
    } catch {
      // the log never fails the work it observes, and never masks the refusal
    }
    try {
      refused.add(1, { operation, error_code: code });
    } catch {
      // telemetry never fails the work it observes
    }
  }

  return Object.freeze({
    async observe<T>(
      operation: string,
      context: RefusalContext,
      work: () => Promise<T>,
    ): Promise<T> {
      try {
        return await work();
      } catch (error) {
        if (isAppError(error) && !error.retryable) record(operation, error.code, context);
        throw error;
      }
    },
  });
}

/*
 * The FIX-RISK-004 instruments (decision D11). Closed labels only. The job's run duration and run
 * outcome are the scheduler's `scheduler.run.duration` (labels `job`, `outcome`).
 */

/** Policy versions retired from `ACTIVE`, by path: `command` (RetirePolicyVersion) or `window` (the PE-16 job). */
export const POLICY_VERSION_RETIRED_COUNT = defineCounter({
  name: 'trust_risk.policy_version.retired',
  unit: '1',
  description:
    'Policy versions retired from ACTIVE, by path: command (an administrator) or window (the effective-date job)',
  labels: ['path'],
});

/** Versions the effective-date job could not retire in a run, by error code (the run went on). */
export const POLICY_EFFECTIVE_DATE_FAILED = defineCounter({
  name: 'trust_risk.policy_effective_date.failed',
  unit: '1',
  description:
    'Policy versions whose retirement by the effective-date job failed and rolled back, by error code',
  labels: ['error_code'],
});

/** Business health: `ACTIVE` versions whose `effective_to` has passed; zero after a healthy run. */
export const POLICY_WINDOW_CLOSED_ACTIVE = defineGauge({
  name: 'trust_risk.policy_version.window_closed_active',
  unit: '1',
  description:
    'ACTIVE policy versions whose effective window has closed and that the effective-date job has not yet retired',
  labels: [],
});
