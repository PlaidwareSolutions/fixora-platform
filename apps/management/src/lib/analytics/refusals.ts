import type { ApiFailure } from '@fixora/api-client';

import {
  BASE_REFUSAL_COPY,
  type BaseRefusalId,
  type Mapped,
  type Refusal,
  type RefusalCopy,
  refusalWith,
} from '../commands/refusals';

/**
 * The Intelligence codes the six analytics routes answer (FIX-MGMT-011 D-9; the routes'
 * `x-fixora-error-codes`, held to this table by `refusals.test.ts`). `VERSION_CONFLICT` is the base
 * mapping. No server prose and no identifier reaches the screen.
 */

export type AnalyticsRefusalId =
  | 'request_invalid'
  | 'metric_not_listed'
  | 'definition_not_found'
  | 'projection_not_found'
  | 'metric_up_to_date'
  | 'wrong_state'
  | 'not_rebuilding'
  | 'write_conflict'
  | 'write_rejected';

export type AnalyticsRefusal = Refusal<AnalyticsRefusalId>;

export const ANALYTICS_CODES: Readonly<Record<string, Mapped<AnalyticsRefusalId>>> = Object.freeze({
  INTELLIGENCE_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  INTELLIGENCE_METRIC_NOT_IN_CATALOG: { id: 'metric_not_listed', effect: 'keep' },
  // what was read has changed: read again
  INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND: { id: 'definition_not_found', effect: 'refetch' },
  INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND: { id: 'projection_not_found', effect: 'refetch' },
  INTELLIGENCE_METRIC_UP_TO_DATE: { id: 'metric_up_to_date', effect: 'refetch' },
  INTELLIGENCE_INVALID_STATE_TRANSITION: { id: 'wrong_state', effect: 'refetch' },
  INTELLIGENCE_PROJECTION_NOT_REBUILDING: { id: 'not_rebuilding', effect: 'refetch' },
  INTELLIGENCE_WRITE_CONFLICT: { id: 'write_conflict', effect: 'refetch' },
  INTELLIGENCE_WRITE_REJECTED: { id: 'write_rejected', effect: 'refetch' },
});

/** The refusal of a failure on an analytics route. */
export function analyticsRefusalOf(failure: ApiFailure): AnalyticsRefusal {
  return refusalWith(ANALYTICS_CODES, failure);
}

const OWN_COPY: Readonly<Record<AnalyticsRefusalId, RefusalCopy>> = Object.freeze({
  request_invalid: {
    title: 'The server did not accept what was sent',
    body: 'A reason is one line of at most 1000 characters. What you typed is kept. Nothing was changed.',
  },
  metric_not_listed: {
    title: 'That is not a metric on the reviewed list',
    body: 'Only the metrics on the reviewed list can be read or recorded. Nothing was changed.',
  },
  definition_not_found: {
    title: 'No version of that metric is recorded',
    body: 'A metric has figures only after its definition is recorded. What is shown was read again.',
  },
  projection_not_found: {
    title: 'Those counts do not exist yet',
    body: 'They are created when the scheduled calculation first runs. What is shown was read again.',
  },
  metric_up_to_date: {
    title: 'Every listed version of this metric is already recorded',
    body: 'The reviewed list holds no newer version. What is shown was read again. Nothing was changed.',
  },
  wrong_state: {
    title: 'The counts are not in a state that allows a rebuild',
    body: 'A rebuild starts only from counts that are up to date or out of date, and one may already be running. What is shown was read again. Nothing was changed.',
  },
  not_rebuilding: {
    title: 'The rebuild did not start',
    body: 'The counts changed while the rebuild was starting. What is shown was read again. Nothing was changed.',
  },
  write_conflict: {
    title: 'Someone else changed this first',
    body: 'Two changes cannot land at once. What is shown was read again. Nothing was changed.',
  },
  write_rejected: {
    title: 'The server did not record this',
    body: 'What is shown was read again. Nothing was changed.',
  },
});

export function analyticsCopy(id: AnalyticsRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}
