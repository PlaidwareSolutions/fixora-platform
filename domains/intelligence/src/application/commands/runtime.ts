import type { AuditEventInput } from '@fixora/platform-audit';
import { type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type Counter, type Logger, defineCounter } from '@fixora/platform-observability';

import type {
  EvaluationRepository,
  MetricRepository,
  ProjectionRepository,
} from '../../domain/aggregates/model.js';
import { INTELLIGENCE_REQUEST_INVALID } from '../../domain/errors/intelligence-application-errors.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import {
  INTELLIGENCE_DOMAIN,
  intelligenceLogContext,
} from '../../domain/value-objects/log-context.js';
import type { OperationAggregate } from '../../domain/value-objects/vocabulary.js';

/**
 * What every Intelligence command and query shares (FIX-INT-002 plan D-11, D-13; the FIX-OPS-002
 * and FIX-ENG-002 shape). A command never opens or commits a transaction and never authorises a
 * permission (the route's `access` declaration did, before any transaction opened: ADR-0011 S5); it
 * takes its actor from the caller, never from a body, lets every refusal propagate so the caller's
 * unit of work rolls back, and writes its audit row in the same transaction. No log line, audit row
 * or error carries a user id beyond the audit actor, a case id or an event id (specification
 * sections 15, 18 and 19).
 */
export const INTELLIGENCE_COMMANDS_COUNTER = defineCounter({
  name: 'intelligence.commands',
  unit: '1',
  description: 'Intelligence command and query outcomes by operation, result and error code.',
  labels: ['operation', 'result', 'error_code'],
});

/** The authenticated staff user a route passes in; never a body field. */
export interface UserActor {
  readonly type: 'user';
  readonly userId: string;
}

/**
 * The live read of the "AI training and evaluation use" consent at evaluation time (OD-W9-14
 * placeholder; FD-14 statement 1): `GRANTED` or `NOT_GRANTED` for the person. Anything else, a
 * throw included, is unverified, and unverified is never consent. FIX-INT-004 binds it to the
 * Customer & Identity consent read; no composition binds it yet, so no evaluation can be recorded.
 */
export type EvaluationConsentReader = (subjectUserId: string) => Promise<'GRANTED' | 'NOT_GRANTED'>;

export interface IntelligenceRuntime {
  readonly projections: ProjectionRepository;
  readonly metrics: MetricRepository;
  readonly evaluations: EvaluationRepository;
  /** OD-W9-15: the owner's minimum group size; `null` on main, so every count is withheld. */
  readonly minimumGroupSize: number | null;
  /** OD-W9-14: absent on main, so every evaluation record is refused (`UNVERIFIED`). */
  readonly evaluationConsent: EvaluationConsentReader | undefined;
  readonly logger: Logger;
  readonly counter: Counter;
  readonly audit: (tx: Transaction, input: AuditEventInput) => Promise<unknown>;
  readonly clock: () => Date;
}

export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(INTELLIGENCE_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

export function userActor(value: unknown, operation: string): UserActor {
  if (isRecord(value) && value.type === 'user' && isUuid(value.userId)) {
    return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/** A stale `expected_version` (FIX-API-004): `VERSION_CONFLICT` naming the current version. */
export function requireExpectedVersion(current: number, expected: number): void {
  if (expected !== current) {
    throw new AppError(VERSION_CONFLICT, { details: { current_version: current } });
  }
}

/** The longest reason, as `platform.audit_events` keeps it (`MAX_AUDIT_REASON_LENGTH`). */
export const MAX_REASON_LENGTH = 1000;
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * A closed body: an object holding only the allowed keys (a missing or `null` body is empty). A
 * key outside the list is `INTELLIGENCE_REQUEST_INVALID` naming it.
 */
export function readBody(
  body: unknown,
  allowed: readonly string[],
): Readonly<Record<string, unknown>> {
  if (body === undefined || body === null) return Object.freeze({});
  if (!isRecord(body) || Array.isArray(body)) throw requestInvalid(['body']);
  const unknown = Object.keys(body).filter((field) => !allowed.includes(field));
  if (unknown.length > 0) throw requestInvalid(unknown);
  return body;
}

/**
 * The reason of a governed staff action (plan D-11): non-blank, at most `MAX_REASON_LENGTH`
 * characters, no control character. Kept in the audit row only, never in an `intelligence` table.
 */
export function readReason(body: Readonly<Record<string, unknown>>): string {
  const reason = body.reason;
  if (
    typeof reason !== 'string' ||
    reason.trim() === '' ||
    reason.length > MAX_REASON_LENGTH ||
    CONTROL_CHARACTER.test(reason)
  ) {
    throw requestInvalid(['reason']);
  }
  return reason;
}

/** Counts and logs the outcome of a command or query; telemetry never fails the work. */
export async function observed<T>(
  runtime: IntelligenceRuntime,
  operation: string,
  aggregate: { readonly type: OperationAggregate; readonly id: () => string | undefined },
  work: () => Promise<T>,
): Promise<T> {
  try {
    const result = await work();
    try {
      runtime.counter.add(1, { operation, result: 'ok' });
      const id = aggregate.id();
      runtime.logger.info('intelligence operation', {
        operation,
        result: 'ok',
        ...(id === undefined || !isUuid(id)
          ? { domain: INTELLIGENCE_DOMAIN, aggregate_type: aggregate.type }
          : intelligenceLogContext(aggregate.type, id)),
      });
    } catch {
      // never fails the work it observes
    }
    return result;
  } catch (error) {
    try {
      runtime.counter.add(1, {
        operation,
        result: 'refused',
        error_code: isAppError(error) ? error.code : 'INTERNAL',
      });
    } catch {
      // never fails the work it observes
    }
    throw error;
  }
}

export const iso = (value: Date): string => value.toISOString();
