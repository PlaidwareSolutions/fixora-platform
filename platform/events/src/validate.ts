import type { EventEnvelope } from '@fixora/event-types';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { type SystemActorRegistry, actorViolation } from './actors.js';
import { EVENT_CONTRACT_VIOLATION } from './errors.js';
import type { EventContracts } from './types.js';

/** Issue codes of a candidate event, in the order the validator applies them. */
export const EVENT_ISSUE_CODES = Object.freeze([
  /** The candidate is not an envelope: wrong shape, a missing or extra field, a format violation. */
  'EVENT_ENVELOPE_INVALID',
  /**
   * The actor breaks ADR-0012 R3 to R5: a `system` id outside the registry or equal to the
   * `anonymous` entry, `anonymous` with another id, or `user` with a registry id (FIX-ID-001).
   */
  'EVENT_ACTOR_INVALID',
  /** The event type is not in the registry at all. */
  'EVENT_TYPE_UNREGISTERED',
  /** The event type is catalogued but has no registered contract yet, at any version. */
  'EVENT_TYPE_PENDING',
  /** The type is registered but not at this version; never read as another version. */
  'EVENT_VERSION_UNSUPPORTED',
  /** metadata.producer or metadata.schema disagrees with the registry. */
  'EVENT_METADATA_MISMATCH',
  /** The payload fails its registered schema. */
  'EVENT_PAYLOAD_INVALID',
] as const);

export type EventIssueCode = (typeof EVENT_ISSUE_CODES)[number];

export interface EventIssue {
  readonly code: EventIssueCode;
  /** JSON pointer into the candidate (`""` for the whole value). Never the offending value. */
  readonly path: string;
  /** The schema keyword that failed, when a schema reported the issue. */
  readonly keyword?: string;
}

export type EventValidationResult<Payload extends object = Record<string, unknown>> =
  | { readonly ok: true; readonly event: EventEnvelope<Payload> }
  | { readonly ok: false; readonly issues: readonly EventIssue[] };

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
  }
  return value;
}

const fail = (issues: readonly EventIssue[]): EventValidationResult => ({
  ok: false,
  issues: Object.freeze(issues.map((issue) => Object.freeze({ ...issue }))),
});

/**
 * Test-only (FIX-ID-004): a system-actor registry replacing `SYSTEM_ACTORS` for the actor rule, in
 * the manner of `recordAuditEvent`'s `{ registry }`, so a suite's fixture system actor can append.
 * Production callers pass none.
 */
export interface EventValidationOptions {
  readonly registry?: SystemActorRegistry;
}

/**
 * Validates a candidate against the loaded contracts. Pure and synchronous; never throws, whatever
 * the candidate is.
 *
 * The candidate is copied first (`structuredClone`) and every stage runs on the copy, so a value is
 * read from the caller's object exactly once: an accessor that answers differently on a second read
 * cannot slip an unvalidated value into the result. A value that cannot be copied (a function, a
 * proxy, a class instance with accessors on its prototype) is not plain data and is not an
 * envelope. Stages stop at the first failure, so a result never reports payload issues for a value
 * that is not an envelope. On success the frozen copy is returned, never the caller's object.
 */
export function validateEvent(
  contracts: EventContracts,
  candidate: unknown,
  options: EventValidationOptions = {},
): EventValidationResult {
  try {
    const copy: unknown = structuredClone(candidate);
    const envelopeIssues = contracts.validateEnvelope(copy);
    if (envelopeIssues.length > 0) {
      return fail(envelopeIssues.map((issue) => ({ code: 'EVENT_ENVELOPE_INVALID', ...issue })));
    }
    if (!isRecord(copy)) return fail([{ code: 'EVENT_ENVELOPE_INVALID', path: '' }]);
    // The schema holds actor_type to ADR-0012 R2 and actor_id to a uuid; the registry rules are here.
    if (actorViolation(copy.actor_type, copy.actor_id, options.registry) !== undefined) {
      return fail([{ code: 'EVENT_ACTOR_INVALID', path: '/actor_id' }]);
    }
    const eventType = String(copy.event_type);
    const typeContracts = contracts.byType.get(eventType);
    if (typeContracts === undefined) {
      return fail([{ code: 'EVENT_TYPE_UNREGISTERED', path: '/event_type' }]);
    }
    if (typeContracts.versions.size === 0) {
      return fail([{ code: 'EVENT_TYPE_PENDING', path: '/event_type' }]);
    }
    const version = Number(copy.event_version);
    const contract = typeContracts.versions.get(version);
    if (contract === undefined) {
      return fail([{ code: 'EVENT_VERSION_UNSUPPORTED', path: '/event_version' }]);
    }
    const metadata = isRecord(copy.metadata) ? copy.metadata : {};
    const mismatches: EventIssue[] = [];
    if (metadata.producer !== contract.entry.owner) {
      mismatches.push({ code: 'EVENT_METADATA_MISMATCH', path: '/metadata/producer' });
    }
    if (metadata.schema !== `${eventType}.v${String(version)}`) {
      mismatches.push({ code: 'EVENT_METADATA_MISMATCH', path: '/metadata/schema' });
    }
    if (mismatches.length > 0) return fail(mismatches);
    const payloadIssues = contract.validatePayload(copy.payload);
    if (payloadIssues.length > 0) {
      return fail(
        payloadIssues.map((issue) => ({
          code: 'EVENT_PAYLOAD_INVALID',
          path: `/payload${issue.path}`,
          keyword: issue.keyword,
        })),
      );
    }
    return { ok: true, event: deepFreeze(copy as unknown as EventEnvelope) };
  } catch {
    return fail([{ code: 'EVENT_ENVELOPE_INVALID', path: '' }]);
  }
}

/**
 * The throwing form for producers: returns the validated event or throws `EVENT_CONTRACT_VIOLATION`
 * whose `details` list the issues (codes and pointers only).
 */
export function assertValidEvent(
  contracts: EventContracts,
  candidate: unknown,
  options: EventValidationOptions = {},
): EventEnvelope {
  const result = validateEvent(contracts, candidate, options);
  if (result.ok) return result.event;
  throw new AppError(EVENT_CONTRACT_VIOLATION, {
    details: {
      issues: result.issues.map((issue) => ({
        code: issue.code,
        path: issue.path,
        ...(issue.keyword === undefined ? {} : { keyword: issue.keyword }),
      })),
    },
  });
}
