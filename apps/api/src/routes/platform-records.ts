import type { AuditEventQuery } from '@fixora/platform-audit';
import { definePermission } from '@fixora/platform-auth';
import { AppError, defineError } from '@fixora/platform-errors';
import type { JobFailureQuery } from '@fixora/platform-outbox';
import type { JsonValue } from '@fixora/shared-types';

import type { PlatformRecordReads } from '../composition/platform-records.js';
import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The staff reads of platform records (FIX-PLAT-009, plan decisions D-2 to D-8; founder round 23,
 * OD-W8-08 A and OD-W8-06 A). Two GET routes under `/api/v1/manage`, each with its own permission,
 * bound to no resource type and held by `platform_admin` only (migration
 * `identity-platform-record-read-permissions`); `ops_agent` and every other role hold neither. Both
 * declare the staff session rules (two factor kinds, the staff session age) and are not power
 * actions. The query is closed: every parameter is exact and shaped (uuids, codes, instants), an
 * unknown or repeated parameter is refused, and nothing is read or written for a refused query.
 *
 * Since FIX-MGMT-013 (D-4, D-5; founder round 31, OD-PLAT-009-01 A) a third route, the POST
 * `revealAuditEvent`, shows one audit row's reason and summaries: its own permission
 * (`audit-event.reveal`, `platform_admin` only), a staff power action with a reason. No route here
 * edits or deletes an audit row or a job failure: each read and each reveal writes only its own
 * audit row (the composition module), and a reveal's row never copies the text it showed.
 */

const OWNER = 'FIX-PLAT-009';

export const AUDIT_EVENT_READ = definePermission({
  key: 'audit-event.read',
  owner: OWNER,
  description:
    'Read the platform audit history: identifiers, actions and times, never reasons or summaries (OD-W8-08 A).',
});

export const JOB_FAILURE_READ = definePermission({
  key: 'job-failure.read',
  owner: OWNER,
  description:
    'Read the persistent job and delivery failures: identifiers, codes, counts and times (OD-W5-02 option B).',
});

/**
 * The per-row reveal of an audit row's reason and summaries (FIX-MGMT-013 D-4; founder round 31,
 * OD-PLAT-009-01 A), held by `platform_admin` only (migration `identity-audit-event-reveal-permission`).
 */
export const AUDIT_EVENT_REVEAL = definePermission({
  key: 'audit-event.reveal',
  owner: 'FIX-MGMT-013',
  description:
    "Reveal one audit row's reason and before and after summaries; every reveal is itself audited (OD-PLAT-009-01 A).",
});

/** The permissions this module declares, in the shape the authorization matrix reads. */
export const PLATFORM_RECORD_PERMISSIONS = Object.freeze([
  Object.freeze({ permission: AUDIT_EVENT_READ, resourceType: null }),
  Object.freeze({ permission: JOB_FAILURE_READ, resourceType: null }),
  Object.freeze({ permission: AUDIT_EVENT_REVEAL, resourceType: null }),
]);

export const PLATFORM_RECORD_QUERY_INVALID = defineError({
  code: 'PLATFORM_RECORD_QUERY_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The query is not valid.',
  owner: OWNER,
  description:
    'details.fields names the query parameters that are unknown, repeated or malformed; nothing was read.',
});

export const PLATFORM_RECORD_ERRORS = Object.freeze([PLATFORM_RECORD_QUERY_INVALID]);

export const PLATFORM_RECORD_NOT_FOUND = defineError({
  code: 'PLATFORM_RECORD_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No such audit record.',
  owner: 'FIX-MGMT-013',
  description:
    'The audit id is not a uuid or names no audit row; nothing was revealed and nothing was written.',
});

export const PLATFORM_RECORD_REASON_REQUIRED = defineError({
  code: 'PLATFORM_RECORD_REASON_REQUIRED',
  category: 'VALIDATION',
  status: 422,
  retryable: false,
  message: 'A reason is required.',
  owner: 'FIX-MGMT-013',
  description:
    'The body must be exactly { reason }: not blank, at most 500 characters, no control character; details.fields names the bad fields. Nothing was revealed or written.',
});

export const AUDIT_REVEAL_ERRORS = Object.freeze([
  PLATFORM_RECORD_NOT_FOUND,
  PLATFORM_RECORD_REASON_REQUIRED,
]);

/** The reveal's reason: the bounds of every staff reason (FIX-ID-009, `IDENTITY_REASON_REQUIRED`). */
export const MAX_REVEAL_REASON_LENGTH = 500;
const CONTROL = /\p{Cc}/u;

export interface PlatformRecordRoutesOptions {
  readonly reads: PlatformRecordReads;
}

/** Any case, as the read functions and their presenters accept; lower-cased before binding (review item 4). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const TYPE_TOKEN = /^[a-z][a-z0-9_-]{0,63}$/;
const ACTION = /^(?=.{1,128}$)[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/;
const JOB_TYPE = /^[a-z][a-z0-9_.:-]{0,127}$/i;
const ENTITY_TYPE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

const ok = (data: unknown): ApiResponse => ({ status: 200, data: data as JsonValue });

function invalid(fields: readonly string[]): AppError {
  return new AppError(PLATFORM_RECORD_QUERY_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

function viewer(request: ApiRequest): string {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    throw new Error('a platform record route was reached without a registered actor');
  }
  return actor.id;
}

/** A rule answers the value to bind (normalised), or `undefined` when the value is refused. */
type Rule = (value: string) => string | undefined;

const pattern =
  (expression: RegExp): Rule =>
  (value) =>
    expression.test(value) ? value : undefined;

const uuid: Rule = (value) => (UUID.test(value) ? value.toLowerCase() : undefined);

/**
 * An instant with an offset that names a real moment: the calendar date, the clock time and the
 * offset must each be in range, so `2026-02-30T00:00:00Z` and `T24:00:00Z` are refused instead of
 * rolling over (review item 2). The value is checked by round-tripping its fields through UTC.
 */
export function isRealInstant(value: string): boolean {
  const match = INSTANT.exec(value);
  if (match === null) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const offsetHours = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinutes = match[9] === undefined ? 0 : Number(match[9]);
  if (offsetHours > 23 || offsetMinutes > 59) return false;
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  probe.setUTCFullYear(year); // Date.UTC maps years 0..99 to 1900..1999
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day &&
    probe.getUTCHours() === hour &&
    probe.getUTCMinutes() === minute &&
    probe.getUTCSeconds() === second &&
    Number.isFinite(new Date(value).getTime())
  );
}

const instantRule: Rule = (value) => (isRealInstant(value) ? value : undefined);

/**
 * Reads the closed query: every key must be one of the rules' OWN keys (an inherited name such as
 * `constructor` or `__proto__` is unknown, review item 1), given once, and pass its rule. All
 * refusals are collected, so one answer names every bad field.
 */
function readQuery(
  request: ApiRequest,
  rules: Readonly<Record<string, Rule>>,
): { readonly values: Readonly<Record<string, string>>; readonly bad: string[] } {
  const values = Object.create(null) as Record<string, string>;
  const bad: string[] = [];
  const seen = new Set<string>();
  for (const [key, value] of request.query.entries()) {
    const known = Object.hasOwn(rules, key);
    if (!known || seen.has(key)) {
      bad.push(known ? key : 'query');
      seen.add(key);
      continue;
    }
    seen.add(key);
    const accepted = rules[key]?.(value);
    if (accepted === undefined) bad.push(key);
    else values[key] = accepted;
  }
  return { values, bad };
}

function instant(value: string | undefined): Date | undefined {
  return value === undefined ? undefined : new Date(value);
}

/** A pair given both or neither; a window whose bounds are out of order is refused. */
function checkPairAndWindow(
  values: Readonly<Record<string, string>>,
  bad: string[],
  pair: readonly [string, string],
  window: readonly [string, string],
): void {
  const [left, right] = pair;
  if ((values[left] === undefined) !== (values[right] === undefined)) bad.push(left, right);
  checkWindow(values, bad, window);
}

/** A window whose bounds are out of order is refused. */
function checkWindow(
  values: Readonly<Record<string, string>>,
  bad: string[],
  window: readonly [string, string],
): void {
  const [from, before] = window;
  for (const key of window) {
    const value = values[key];
    if (value !== undefined && !Number.isFinite(new Date(value).getTime())) bad.push(key);
  }
  const start = values[from];
  const end = values[before];
  if (start !== undefined && end !== undefined && !(new Date(start) < new Date(end))) {
    bad.push(from, before);
  }
}

export function readAuditEventQuery(request: ApiRequest): AuditEventQuery {
  const { values, bad } = readQuery(request, {
    resource_type: pattern(TYPE_TOKEN),
    resource_id: uuid,
    actor_id: uuid,
    action: pattern(ACTION),
    occurred_from: instantRule,
    occurred_before: instantRule,
    after: uuid,
  });
  // FIX-MGMT-013 D-2: a type alone is an area; an id still needs its type
  if (values.resource_id !== undefined && values.resource_type === undefined) {
    bad.push('resource_type', 'resource_id');
  }
  checkWindow(values, bad, ['occurred_from', 'occurred_before']);
  if (bad.length > 0) throw invalid(bad);
  const query: {
    -readonly [K in keyof AuditEventQuery]: AuditEventQuery[K];
  } = {};
  if (values.resource_type !== undefined) {
    query.resource =
      values.resource_id === undefined
        ? { type: values.resource_type }
        : { type: values.resource_type, id: values.resource_id };
  }
  if (values.actor_id !== undefined) query.actorId = values.actor_id;
  if (values.action !== undefined) query.action = values.action;
  const from = instant(values.occurred_from);
  if (from !== undefined) query.occurredFrom = from;
  const before = instant(values.occurred_before);
  if (before !== undefined) query.occurredBefore = before;
  if (values.after !== undefined) query.after = values.after;
  return Object.freeze(query);
}

export function readJobFailureQuery(request: ApiRequest): JobFailureQuery {
  const { values, bad } = readQuery(request, {
    status: pattern(/^(?:open|resolved)$/),
    job_type: pattern(JOB_TYPE),
    entity_type: pattern(ENTITY_TYPE),
    entity_id: uuid,
    failed_from: instantRule,
    failed_before: instantRule,
    after: uuid,
  });
  checkPairAndWindow(values, bad, ['entity_type', 'entity_id'], ['failed_from', 'failed_before']);
  if (bad.length > 0) throw invalid(bad);
  const query: {
    -readonly [K in keyof JobFailureQuery]: JobFailureQuery[K];
  } = {};
  if (values.status === 'open' || values.status === 'resolved') query.status = values.status;
  if (values.job_type !== undefined) query.jobType = values.job_type;
  if (values.entity_type !== undefined && values.entity_id !== undefined) {
    query.entity = { type: values.entity_type, id: values.entity_id };
  }
  const from = instant(values.failed_from);
  if (from !== undefined) query.failedFrom = from;
  const before = instant(values.failed_before);
  if (before !== undefined) query.failedBefore = before;
  if (values.after !== undefined) query.after = values.after;
  return Object.freeze(query);
}

/** The reveal's path id: a uuid, lower-cased; anything else is an unknown row (nothing read). */
export function revealedAuditId(request: ApiRequest): string {
  const value = request.params.auditId;
  if (value === undefined || !UUID.test(value)) throw new AppError(PLATFORM_RECORD_NOT_FOUND);
  return value.toLowerCase();
}

/** The reveal's body: exactly `{ reason }`, held to the staff reason bounds. */
export function readRevealReason(request: ApiRequest): string {
  const body: unknown = request.body;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AppError(PLATFORM_RECORD_REASON_REQUIRED, { details: { fields: ['reason'] } });
  }
  const unknownFields = Object.keys(body).filter((key) => key !== 'reason');
  const fields = [...unknownFields];
  const reason: unknown = (body as Record<string, unknown>).reason;
  if (
    typeof reason !== 'string' ||
    reason.trim() === '' ||
    reason.length > MAX_REVEAL_REASON_LENGTH ||
    CONTROL.test(reason)
  ) {
    fields.push('reason');
  }
  if (fields.length > 0 || typeof reason !== 'string') {
    throw new AppError(PLATFORM_RECORD_REASON_REQUIRED, {
      details: { fields: [...new Set(fields)].sort() },
      unknownFields,
    });
  }
  return reason;
}

export function platformRecordRoutes(options: PlatformRecordRoutesOptions): RouteDefinition[] {
  const { reads } = options;
  return [
    defineRoute({
      method: 'GET',
      path: `${API_PREFIX}/manage/audit`,
      operationId: 'listAuditEvents',
      auth: 'authenticated',
      access: staffAccess({ permission: AUDIT_EVENT_READ }),
      errors: PLATFORM_RECORD_ERRORS,
      handle: async (request) =>
        ok(await reads.listAuditEvents(viewer(request), readAuditEventQuery(request))),
    }),
    defineRoute({
      method: 'GET',
      path: `${API_PREFIX}/manage/job-failures`,
      operationId: 'listJobFailures',
      auth: 'authenticated',
      access: staffAccess({ permission: JOB_FAILURE_READ }),
      errors: PLATFORM_RECORD_ERRORS,
      handle: async (request) =>
        ok(await reads.listJobFailures(viewer(request), readJobFailureQuery(request))),
    }),
    // FIX-MGMT-013 D-4 (founder round 31, OD-PLAT-009-01 A): one row's reason and summaries, shown
    // to a `platform_admin` only; a power action with a reason (D-5, OD-MGMT-013-01, the contact
    // reveal's rule of founder round 33); the reveal writes its own audit row, never the text shown
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/audit/:auditId/reveal`,
      operationId: 'revealAuditEvent',
      auth: 'authenticated',
      body: 'json',
      access: staffAccess({ permission: AUDIT_EVENT_REVEAL }, { powerAction: true }),
      errors: AUDIT_REVEAL_ERRORS,
      handle: async (request) =>
        ok(
          await reads.revealAuditEvent(
            viewer(request),
            revealedAuditId(request),
            readRevealReason(request),
          ),
        ),
    }),
  ];
}
