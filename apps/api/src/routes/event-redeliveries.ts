import { definePermission } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import {
  EVENT_REDELIVERY_EVENT_NOT_FOUND,
  EVENT_REDELIVERY_EXPIRED,
  EVENT_REDELIVERY_NOT_FOUND,
  EVENT_REDELIVERY_NOT_PUBLISHED,
  EVENT_REDELIVERY_PENDING,
  EVENT_REDELIVERY_REQUEST_INVALID,
  EVENT_RESTART_ERRORS,
  EVENT_RESTART_REQUEST_INVALID,
  isRedeliveryConsumerName,
} from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';
import type { JsonValue } from '@fixora/shared-types';

import type {
  EventRedeliveries,
  EventRedeliveryRequestBody,
  ParkedEventRestartBody,
} from '../composition/event-redeliveries.js';
import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';
import { JOB_FAILURE_READ } from './platform-records.js';

/**
 * The operator's audited re-delivery of ONE published event to ONE named consumer
 * (G-PLAT-EVT-REDELIVER-1, plan decisions D-1, D-3, D-8). Two routes under `/api/v1/manage`:
 *
 * - `POST /manage/event-redeliveries` (`requestEventRedelivery`): body `{ event_id, consumer,
 *   reason }`, answered 202 with the request. Permission `event.redeliver`, bound to no resource
 *   type and held by `platform_admin` only (migration `identity-event-redeliver-permission`); a
 *   staff power action (two factors, the staff session age, a sign-in within 15 minutes; D-1,
 *   lead-adopted under OD-W8-24 A: it changes which effects a consumer applies). Idempotent: a retry
 *   with the same key replays the answer. The reason is kept in the audit row only.
 * - `GET /manage/event-redeliveries/{redeliveryId}` (`getEventRedelivery`): the request and its
 *   outcome. Permission `job-failure.read` (FIX-PLAT-009: the same people who see the failure);
 *   staff session rules, not a power action. Each read is audited.
 * - `POST /manage/event-restarts` (`restartParkedEvent`, G-PROD-006-2; owner decision of 2026-12-25,
 *   statement 2): body `{ event_id, reason }`. An event the dispatcher parked before it reached the
 *   queue is due again, for every consumer. The same permission, power action and idempotency.
 */

const OWNER = 'G-PLAT-EVT-REDELIVER-1';

export const EVENT_REDELIVER = definePermission({
  key: 'event.redeliver',
  owner: OWNER,
  description:
    'Ask the worker to re-deliver one published event to one named consumer, or start one parked event again, audited with a reason (platform_admin only).',
});

/** The permissions this module declares, in the shape the authorization matrix reads. */
export const EVENT_REDELIVERY_PERMISSIONS = Object.freeze([
  Object.freeze({ permission: EVENT_REDELIVER, resourceType: null }),
]);

/** The errors the routes answer, for the published catalog. */
export const EVENT_REDELIVERY_ROUTE_ERRORS = Object.freeze([
  EVENT_REDELIVERY_REQUEST_INVALID,
  EVENT_REDELIVERY_EVENT_NOT_FOUND,
  EVENT_REDELIVERY_NOT_PUBLISHED,
  EVENT_REDELIVERY_EXPIRED,
  EVENT_REDELIVERY_PENDING,
  EVENT_REDELIVERY_NOT_FOUND,
  ...EVENT_RESTART_ERRORS,
]);

export interface EventRedeliveryRoutesOptions {
  readonly redeliveries: EventRedeliveries;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REASON_LENGTH = 500;
const BODY_FIELDS: readonly string[] = Object.freeze(['event_id', 'consumer', 'reason']);
const RESTART_BODY_FIELDS: readonly string[] = Object.freeze(['event_id', 'reason']);

function invalid(
  fields: readonly string[],
  unknownFields: readonly string[] = [],
  definition: ErrorDefinition = EVENT_REDELIVERY_REQUEST_INVALID,
): AppError {
  return new AppError(definition, {
    details: { fields: [...new Set(fields)].sort() },
    unknownFields,
  });
}

function operator(request: ApiRequest): string {
  const actor = request.actor;
  if (actor?.kind !== 'user') {
    throw new Error('an event redelivery route was reached without a registered actor');
  }
  return actor.id;
}

function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    // defineRoute and the pipeline make this unreachable on an idempotent route
    throw new Error('an event command route was reached without its request transaction');
  }
  return request.transaction;
}

/** Non-blank text of at most 500 characters with no control character other than a line break or tab. */
function isReason(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_REASON_LENGTH &&
    !/\p{Cc}/u.test(value.replace(/[\n\t]/g, ''))
  );
}

/** The closed body: exactly the three fields, each shaped; every bad field is named at once. */
export function readRedeliveryBody(body: unknown): EventRedeliveryRequestBody {
  if (!isRecord(body)) throw invalid(['body']);
  const unknown = Object.keys(body).filter((key) => !BODY_FIELDS.includes(key));
  const bad = [...unknown];
  const { event_id: eventId, consumer, reason } = body;
  if (typeof eventId !== 'string' || !UUID.test(eventId)) bad.push('event_id');
  if (!isRedeliveryConsumerName(consumer)) bad.push('consumer');
  if (!isReason(reason)) bad.push('reason');
  if (bad.length > 0) throw invalid(bad, unknown);
  return Object.freeze({
    eventId: (eventId as string).toLowerCase(),
    consumer: consumer as string,
    reason: reason as string,
  });
}

/** The closed body of a restart: exactly the event and the reason. */
export function readRestartBody(body: unknown): ParkedEventRestartBody {
  if (!isRecord(body)) throw invalid(['body'], [], EVENT_RESTART_REQUEST_INVALID);
  const unknown = Object.keys(body).filter((key) => !RESTART_BODY_FIELDS.includes(key));
  const bad = [...unknown];
  const { event_id: eventId, reason } = body;
  if (typeof eventId !== 'string' || !UUID.test(eventId)) bad.push('event_id');
  if (!isReason(reason)) bad.push('reason');
  if (bad.length > 0) throw invalid(bad, unknown, EVENT_RESTART_REQUEST_INVALID);
  return Object.freeze({ eventId: (eventId as string).toLowerCase(), reason: reason as string });
}

function redeliveryIdOf(request: ApiRequest): string {
  const id = request.params.redeliveryId ?? '';
  // an id that cannot name a request is answered as not found, not as a validation error
  if (!UUID.test(id)) throw new AppError(EVENT_REDELIVERY_NOT_FOUND);
  return id.toLowerCase();
}

const answer = (status: 200 | 202, data: unknown): ApiResponse => ({
  status,
  data: data as JsonValue,
});

export function eventRedeliveryRoutes(options: EventRedeliveryRoutesOptions): RouteDefinition[] {
  const { redeliveries } = options;
  return [
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/event-redeliveries`,
      operationId: 'requestEventRedelivery',
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      access: staffAccess({ permission: EVENT_REDELIVER }, { powerAction: true }),
      errors: [
        EVENT_REDELIVERY_REQUEST_INVALID,
        EVENT_REDELIVERY_EVENT_NOT_FOUND,
        EVENT_REDELIVERY_NOT_PUBLISHED,
        EVENT_REDELIVERY_EXPIRED,
        EVENT_REDELIVERY_PENDING,
      ],
      handle: async (request) =>
        answer(
          202,
          await redeliveries.request(
            transactionOf(request),
            operator(request),
            readRedeliveryBody(request.body),
          ),
        ),
    }),
    defineRoute({
      method: 'GET',
      path: `${API_PREFIX}/manage/event-redeliveries/:redeliveryId`,
      operationId: 'getEventRedelivery',
      auth: 'authenticated',
      access: staffAccess({ permission: JOB_FAILURE_READ }),
      errors: [EVENT_REDELIVERY_NOT_FOUND],
      handle: async (request) =>
        answer(200, await redeliveries.read(operator(request), redeliveryIdOf(request))),
    }),
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/event-restarts`,
      operationId: 'restartParkedEvent',
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      access: staffAccess({ permission: EVENT_REDELIVER }, { powerAction: true }),
      errors: EVENT_RESTART_ERRORS,
      handle: async (request) =>
        answer(
          200,
          await redeliveries.restartParked(
            transactionOf(request),
            operator(request),
            readRestartBody(request.body),
          ),
        ),
    }),
  ];
}
