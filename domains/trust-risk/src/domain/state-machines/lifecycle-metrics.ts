import { isAppError } from '@fixora/platform-errors';
import { type Logger, type Telemetry, defineCounter } from '@fixora/platform-observability';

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

/** Every instrument the Trust & Risk domain declares. */
export const TRUST_RISK_INSTRUMENTS = Object.freeze([POLICY_TRANSITION_REFUSED]);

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
