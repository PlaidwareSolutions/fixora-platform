import { randomUUID } from 'node:crypto';

import { isRecord } from '@fixora/shared-types';

import { isReservedLogKey } from './record.js';

/** A context value is an identifier or a small scalar, never an object (approved decision S-7). */
export type LogContextValue = string | number | boolean;

/**
 * The identifiers that cross every boundary (Canonical Event Architecture sections 3 and 9;
 * Data Architecture section 12; Initial Deployment Specification section 18). `correlation_id`
 * connects the end-to-end business journey; `causation_id` names the request, command or event
 * that directly caused the current unit of work, where known.
 */
export interface CorrelationIds {
  readonly correlation_id: string;
  readonly causation_id?: string;
}

/**
 * The context of one unit of work, held by the ambient store and merged into every log line
 * written while it runs. Every unit belongs to a journey, so `correlation_id` is required. Any
 * further scalar identifier may be added by the code that knows it, for example `job_id` from
 * the queue contract or `work_order_id` from a domain command; the names of Day-4 section 38 and
 * Initial Deployment Specification section 46 are the vocabulary. Reserved structural keys of the
 * record are never context.
 */
export interface LogContext {
  readonly correlation_id: string;
  readonly causation_id?: string;
  readonly request_id?: string;
  readonly [key: string]: LogContextValue | undefined;
}

/**
 * The context of one HTTP request (API & Contract Specification sections 4 to 6 and 29).
 * Structurally an `ErrorMeta` of `@fixora/platform-errors`, so the handler passes it to
 * `toErrorResponse` unchanged. There is no causation at the edge: the specification defines no
 * inbound causation header.
 */
export interface RequestContext extends LogContext {
  readonly request_id: string;
}

/**
 * Implementation safety bound on an identifier's length, protecting the logger and header
 * boundary from unbounded input. It is not a business, security or API policy: what an inbound
 * identifier may look like is FIX-API-001's decision (finding V8). A value longer than this is
 * refused, and `createRequestContext` reports that refusal to the caller.
 */
export const MAX_IDENTIFIER_LENGTH = 256;

/** A non-blank string within the safety bound. Sources fix no grammar for identifiers. */
export function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_IDENTIFIER_LENGTH;
}

function isOptionalIdentifier(value: unknown): boolean {
  return value === undefined || isIdentifier(value);
}

function isContextValue(value: unknown): value is LogContextValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

export function isCorrelationIds(value: unknown): value is CorrelationIds {
  return (
    isRecord(value) &&
    isIdentifier(value.correlation_id) &&
    isOptionalIdentifier(value.causation_id)
  );
}

export function isRequestContext(value: unknown): value is RequestContext {
  return isRecord(value) && isCorrelationIds(value) && isIdentifier(value.request_id);
}

/**
 * Every problem with a would-be context, for the fail-fast checks at binding time. Empty when
 * the value is a valid `LogContext`.
 */
export function contextProblems(value: unknown): string[] {
  if (!isRecord(value)) return ['a context is an object'];
  const problems: string[] = [];
  if (!isIdentifier(value.correlation_id)) {
    problems.push(
      `correlation_id must be a non-blank string of at most ${String(MAX_IDENTIFIER_LENGTH)} characters`,
    );
  }
  for (const key of ['causation_id', 'request_id']) {
    if (!isOptionalIdentifier(value[key])) {
      problems.push(
        `${key} must be absent or a non-blank string of at most ${String(MAX_IDENTIFIER_LENGTH)} characters`,
      );
    }
  }
  problems.push(...bindingProblems(value));
  return problems;
}

/**
 * Every problem with a set of bindings (context keys other than the identifiers checked above):
 * reserved structural keys are refused and values must be scalars.
 */
export function bindingProblems(value: unknown): string[] {
  if (!isRecord(value)) return ['bindings are an object'];
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    if (isReservedLogKey(key)) {
      problems.push(`${key} is a reserved structural field of the log record and cannot be bound`);
    } else if (entry !== undefined && !isContextValue(entry)) {
      problems.push(`${key} must be a string, number or boolean`);
    }
  }
  return problems;
}

export function assertLogContext(value: unknown, where: string): LogContext {
  const problems = contextProblems(value);
  if (problems.length > 0) throw new TypeError(`${where}: ${problems.join('; ')}`);
  return value as LogContext;
}

/** A frozen copy without the keys whose value is `undefined`. */
export function freezeContext(context: LogContext): LogContext {
  const copy: Record<string, LogContextValue> = {};
  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined) copy[key] = value;
  }
  return Object.freeze(copy) as LogContext;
}

export type RequestIdKey = 'request_id' | 'correlation_id';

/** The two correlation headers of an inbound request, read by `readCorrelationHeaders`. */
export interface InboundCorrelationHeaders {
  readonly request_id?: string;
  readonly correlation_id?: string;
}

export interface CreateRequestContextOptions {
  /** Produces a new identifier; `randomUUID` by default. Injected for deterministic tests. */
  readonly generateId?: () => string;
}

export interface CreatedRequestContext {
  readonly context: RequestContext;
  /** Identifiers that were absent or blank on the way in and were generated here. */
  readonly generated: readonly RequestIdKey[];
  /**
   * Identifiers that were supplied but refused solely by the implementation safety bound
   * (`MAX_IDENTIFIER_LENGTH`) and replaced by a generated one. Disjoint from `generated`, so the
   * caller can tell "nothing was sent" from "something was sent and refused".
   */
  readonly rejected: readonly RequestIdKey[];
}

const REQUEST_ID_KEYS: readonly RequestIdKey[] = Object.freeze(['request_id', 'correlation_id']);

/**
 * Builds the context of one HTTP request from the inbound identifiers. A missing identifier is
 * generated, which API & Contract Specification section 4 permits ("the server may generate
 * missing request/correlation IDs"); a supplied non-blank identifier is accepted as it is, subject
 * only to the safety bound. Whether an inbound identifier should be trusted, normalised or
 * replaced is HTTP boundary policy owned by FIX-API-001; this function is mechanical.
 */
export function createRequestContext(
  inbound: InboundCorrelationHeaders,
  options: CreateRequestContextOptions = {},
): CreatedRequestContext {
  const generateId = options.generateId ?? randomUUID;
  const generated: RequestIdKey[] = [];
  const rejected: RequestIdKey[] = [];
  const ids: Record<RequestIdKey, string> = { request_id: '', correlation_id: '' };
  const supplied: Record<RequestIdKey, unknown> = {
    request_id: inbound.request_id,
    correlation_id: inbound.correlation_id,
  };
  for (const key of REQUEST_ID_KEYS) {
    const value = supplied[key];
    if (isIdentifier(value)) {
      ids[key] = value;
      continue;
    }
    if (typeof value === 'string' && value.trim() !== '') rejected.push(key);
    else generated.push(key);
    const fresh = generateId();
    if (!isIdentifier(fresh)) {
      throw new TypeError(
        'createRequestContext: generateId must return a non-blank string within the identifier bound',
      );
    }
    ids[key] = fresh;
  }
  const context: RequestContext = Object.freeze({
    request_id: ids.request_id,
    correlation_id: ids.correlation_id,
  });
  return Object.freeze({
    context,
    generated: Object.freeze(generated),
    rejected: Object.freeze(rejected),
  });
}

/**
 * The identifiers a unit of asynchronous work inherits from its parent (Canonical Event
 * Architecture section 9): the same `correlation_id`, and as `causation_id` the identifier of
 * what directly caused it, which the caller names because only it knows whether that is the
 * request, a command or an event. The result is a context ready for `runWithContext` and is
 * exactly the pair an outbox row, an event envelope or a job payload stores (Data Architecture
 * section 12; Initial Deployment Specification section 18). Nothing is generated here.
 */
export function continueCorrelation(
  parent: CorrelationIds,
  next: { readonly causation_id: string },
): LogContext {
  if (!isCorrelationIds(parent)) {
    throw new TypeError(
      `continueCorrelation: parent.correlation_id must be a non-blank string of at most ${String(MAX_IDENTIFIER_LENGTH)} characters`,
    );
  }
  if (!isRecord(next) || !isIdentifier(next.causation_id)) {
    throw new TypeError(
      `continueCorrelation: causation_id must be a non-blank string of at most ${String(MAX_IDENTIFIER_LENGTH)} characters`,
    );
  }
  return Object.freeze({ correlation_id: parent.correlation_id, causation_id: next.causation_id });
}
