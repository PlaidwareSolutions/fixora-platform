import { defineError } from '@fixora/platform-errors';

/**
 * A publish did not answer within the configured bound (FIX-EVT-003, decision D4 as revised in
 * review): recorded on the row like any other failure, so an unreachable queue never holds a tick,
 * its row locks or the worker's shutdown hostage. The late answer, if it comes, is harmless: the job
 * id is the event id and a later republish is a no-op.
 */
export const OUTBOX_PUBLISH_TIMEOUT = defineError({
  code: 'OUTBOX_PUBLISH_TIMEOUT',
  category: 'QUEUE',
  status: 503,
  retryable: true,
  message: 'Publishing the event to its queue did not complete in time.',
  owner: 'FIX-EVT-003',
});

/*
 * G-PLAT-EVT-REDELIVER-1 (plan D-3, D-5, D-6): the refusals of an operator's re-delivery of one
 * published event to one named consumer. The API answers the first six; the worker records the
 * consumer and expiry codes as the outcome of a request it refuses.
 */
const REDELIVER_OWNER = 'G-PLAT-EVT-REDELIVER-1';

export const EVENT_REDELIVERY_REQUEST_INVALID = defineError({
  code: 'EVENT_REDELIVERY_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The redelivery request is not valid.',
  owner: REDELIVER_OWNER,
  description:
    'details.fields names the body fields that are missing, unknown or malformed (event_id a uuid, consumer a consumer name, reason non-blank text); nothing was written.',
});

export const EVENT_REDELIVERY_EVENT_NOT_FOUND = defineError({
  code: 'EVENT_REDELIVERY_EVENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No outbox event has this id.',
  owner: REDELIVER_OWNER,
  description:
    'The event id names no row of the outbox (never recorded, or a delivered row past its 30-day retention); nothing was written.',
});

export const EVENT_REDELIVERY_NOT_PUBLISHED = defineError({
  code: 'EVENT_REDELIVERY_NOT_PUBLISHED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The event has not been published yet.',
  owner: REDELIVER_OWNER,
  description:
    'An unpublished row belongs to the outbox dispatcher (a parked one to restartParkedEvent); nothing was written.',
});

export const EVENT_REDELIVERY_EXPIRED = defineError({
  code: 'EVENT_REDELIVERY_EXPIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The event is too old to be redelivered safely.',
  owner: REDELIVER_OWNER,
  description:
    'The event was recorded (or published, if earlier) at or before the consumer marker window less a one-hour margin ago: an earlier application could no longer be recognised, so the command refuses it and a person decides. Also the outcome code of a request the worker refuses for the same reason.',
});

export const EVENT_REDELIVERY_PENDING = defineError({
  code: 'EVENT_REDELIVERY_PENDING',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'A redelivery of this event to this consumer is already pending.',
  owner: REDELIVER_OWNER,
  description:
    'One REQUESTED request per event and consumer; read its outcome before asking again. Nothing was written.',
});

export const EVENT_REDELIVERY_NOT_FOUND = defineError({
  code: 'EVENT_REDELIVERY_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No redelivery request has this id.',
  owner: REDELIVER_OWNER,
});

export const EVENT_REDELIVERY_CONSUMER_UNKNOWN = defineError({
  code: 'EVENT_REDELIVERY_CONSUMER_UNKNOWN',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The worker has no such consumer for this event type.',
  owner: REDELIVER_OWNER,
  description:
    'The outcome code of a request the worker refused: the named consumer is not registered, or not for the event type. Never answered by the API, which holds no consumer registry.',
});

export const EVENT_REDELIVERY_UNREADABLE = defineError({
  code: 'EVENT_REDELIVERY_UNREADABLE',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The stored event could not be read for redelivery.',
  owner: REDELIVER_OWNER,
  description:
    'The outcome code of a request the worker refused before delivery: reading the stored outbox row or the request failed with a programming or data error (a malformed row), which would fail the same way on every run. Nothing was delivered. Never answered by the API.',
});

/** Every definition above, for the published error catalog. */
export const EVENT_REDELIVERY_ERRORS = Object.freeze([
  EVENT_REDELIVERY_REQUEST_INVALID,
  EVENT_REDELIVERY_EVENT_NOT_FOUND,
  EVENT_REDELIVERY_NOT_PUBLISHED,
  EVENT_REDELIVERY_EXPIRED,
  EVENT_REDELIVERY_PENDING,
  EVENT_REDELIVERY_NOT_FOUND,
  EVENT_REDELIVERY_CONSUMER_UNKNOWN,
  EVENT_REDELIVERY_UNREADABLE,
]);

/*
 * G-PROD-006-2: the refusals of an operator's restart of one parked event. The dispatcher also records
 * EVENT_RESTART_EXPIRED on an event that grew too old between the restart and its publication.
 */
const RESTART_OWNER = 'G-PROD-006-2';

export const EVENT_RESTART_REQUEST_INVALID = defineError({
  code: 'EVENT_RESTART_REQUEST_INVALID',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The restart request is not valid.',
  owner: RESTART_OWNER,
  description:
    'details.fields names the body fields that are missing, unknown or malformed (event_id a uuid, reason non-blank text); nothing was written.',
});

export const EVENT_RESTART_EVENT_NOT_FOUND = defineError({
  code: 'EVENT_RESTART_EVENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'No outbox event has this id.',
  owner: RESTART_OWNER,
});

export const EVENT_RESTART_NOT_PARKED = defineError({
  code: 'EVENT_RESTART_NOT_PARKED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The event is not parked.',
  owner: RESTART_OWNER,
  description:
    'The event is waiting for the dispatcher (never parked, or already started again, perhaps by someone else) or was published; nothing was written.',
});

export const EVENT_RESTART_EXPIRED = defineError({
  code: 'EVENT_RESTART_EXPIRED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The event is too old to be started again safely.',
  owner: RESTART_OWNER,
  description:
    'The event was recorded at or before the consumer marker window less a one-hour margin ago: a publish that timed out may have arrived then, and could no longer be recognised, so a person decides. Also the code the dispatcher records when a restarted event passes that age before it is published.',
});

/** Every definition above, for the published error catalog. */
export const EVENT_RESTART_ERRORS = Object.freeze([
  EVENT_RESTART_REQUEST_INVALID,
  EVENT_RESTART_EVENT_NOT_FOUND,
  EVENT_RESTART_NOT_PARKED,
  EVENT_RESTART_EXPIRED,
]);
