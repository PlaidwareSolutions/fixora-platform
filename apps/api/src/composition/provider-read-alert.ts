import { randomUUID } from 'node:crypto';

import { isAccessRefused } from '@fixora/platform-adapters';
import type { Database } from '@fixora/platform-database';
import {
  type Logger,
  type Telemetry,
  defineCounter,
  getContext,
} from '@fixora/platform-observability';
import { recordJobFailure, resolveJobFailure } from '@fixora/platform-outbox';
import {
  MUTATING_OPERATIONS,
  PAYMENT_GATEWAY_METHODS,
  PAYOUT_PROVIDER_METHODS,
  type RegisteredPaymentProviders,
  registerPaymentProviders,
} from '@fixora/platform-payments';
import { isAppError } from '@fixora/platform-errors';

/**
 * G-COM-002-5 (readiness checklist Z-36): a read of the payment provider that the API makes, for a
 * person's request, and that fails is counted by its stable error code, and a failure that waiting does
 * not mend opens one record on the list of failed jobs, which staff read in the Operations app (the
 * G-COM-002-31 precedent, whose record covers the worker's own reads only).
 *
 * - `PROVIDER_REJECTED` (a wrong or withdrawn key, or one record the provider refuses) and
 *   `PROVIDER_INVALID_RESPONSE` (an answer Fixora cannot read) open the record at once: no threshold is
 *   chosen (OD-W11-22 sets none). The two codes of an outage are counted only; the worker's check
 *   raises a lasting one.
 * - A wrong key, and an account the key may not use, reach the caller as `PROVIDER_OUTCOME_UNKNOWN`: Stripe refuses
 *   them without its request id, so for a money call nothing proves that it did not act (ADR-0021 SC-8). The
 *   adapter marks them (`accessRefusedFailure`), and they count here as the refusal they are.
 * - The next read the provider answers closes it. An answered read waits for that one small update of the
 *   database, also when no record is open, inside the time the caller allows for the whole read. The question whether a
 *   company is active has 3 seconds in all (`PAYEE_QUESTION_WAIT_MS` of Commerce, G-COM-002-7), and the update
 *   counts in them.
 * - Neither the counter, the log line nor the record holds a reference, a payment, an account, a person
 *   or anything of the key: the labels are the port's method names and the four codes.
 * - The record is written in a transaction of its own and never changes what the read answers.
 */
export const PROVIDER_READ_FAILURES = defineCounter({
  name: 'payment_provider.read_failures',
  unit: '1',
  description: 'Payment provider reads by the API that failed, by read and stable error code.',
  labels: ['operation', 'error_code'],
});

export const PROVIDER_READ_ALERT_JOB_TYPE = 'commerce-staff-provider-reads';
/** One record in all; the staff list shows only a uuid as a record's id. */
export const PROVIDER_READ_ALERT_JOB_ID = '00000000-0000-4000-8000-000000000036';

const LASTING: ReadonlySet<string> = new Set(['PROVIDER_REJECTED', 'PROVIDER_INVALID_RESPONSE']);
const OUTAGE: ReadonlySet<string> = new Set(['PROVIDER_UNAVAILABLE', 'PROVIDER_OUTCOME_UNKNOWN']);

/** One of the four codes; anything else counts as an unknown outcome, as the payments package has it. */
function codeOf(error: unknown): string {
  if (isAccessRefused(error)) return 'PROVIDER_REJECTED';
  const code = isAppError(error) ? error.code : '';
  return LASTING.has(code) || OUTAGE.has(code) ? code : 'PROVIDER_OUTCOME_UNKNOWN';
}

export interface ProviderReadAlertDependencies {
  readonly database: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly clock?: () => Date;
}

/** Every method that is no mutating call is a read, so a read added later is watched as well. */
const isWatchedRead = (method: string): boolean =>
  !(MUTATING_OPERATIONS as readonly string[]).includes(method);

/** The same providers, with their reads watched. */
export function watchProviderReads(
  providers: RegisteredPaymentProviders,
  deps: ProviderReadAlertDependencies,
): RegisteredPaymentProviders {
  const failures = deps.telemetry.counter(PROVIDER_READ_FAILURES);
  const clock = deps.clock ?? (() => new Date());

  async function note(operation: string, code: string | null): Promise<void> {
    if (code !== null) {
      failures.add(1, { operation, error_code: code });
      if (!LASTING.has(code)) return;
    }
    try {
      await deps.database.transaction(async (tx) => {
        if (code === null) {
          await resolveJobFailure(tx, PROVIDER_READ_ALERT_JOB_TYPE, PROVIDER_READ_ALERT_JOB_ID);
          return;
        }
        await recordJobFailure(tx, {
          jobType: PROVIDER_READ_ALERT_JOB_TYPE,
          jobId: PROVIDER_READ_ALERT_JOB_ID,
          entityType: null,
          entityId: null,
          code,
          attemptCount: 1,
          failedAt: clock(),
          correlationId: getContext()?.correlation_id ?? randomUUID(),
        });
      });
    } catch {
      deps.logger.warn('the record of failed payment provider reads was not updated', {
        operation,
      });
    }
  }

  function watched<Port extends object>(port: Port, methods: readonly string[]): Port {
    const calls = port as Readonly<Record<string, (...args: unknown[]) => Promise<unknown>>>;
    // Every field of the port stays, also one that is no method.
    const copy: Record<string, unknown> = { ...calls, provider: providers.provider };
    for (const method of methods) {
      copy[method] = !isWatchedRead(method)
        ? (...args: unknown[]) => calls[method]?.(...args)
        : async (...args: unknown[]) => {
            let answer: unknown;
            try {
              answer = await calls[method]?.(...args);
            } catch (error) {
              await note(method, codeOf(error));
              throw error;
            }
            await note(method, null);
            return answer;
          };
    }
    return Object.freeze(copy) as Port;
  }

  return registerPaymentProviders({
    gateway: watched(providers.gateway, PAYMENT_GATEWAY_METHODS),
    payouts: watched(providers.payouts, PAYOUT_PROVIDER_METHODS),
  });
}
