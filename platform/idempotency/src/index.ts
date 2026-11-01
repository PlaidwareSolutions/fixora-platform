/**
 * @fixora/platform-idempotency (FIX-EVT-004).
 *
 * Consumer idempotency: `consumeOnce(tx, { consumer, event }, handle)` records a processed event in
 * `platform.idempotency_records` (migration `0004` of `@fixora/platform-database`, the Data
 * Architecture section 13 table) inside the consumer's own transaction and runs the consumer's
 * effects only on a first delivery, so duplicate delivery creates one effect (Constitution sections
 * 6 and 10; Catalog sections 6 and 8). Server-only. Nothing here dispatches, retries or publishes
 * (FIX-EVT-003). Since FIX-API-003 it also holds HTTP idempotency: `runIdempotent`, the key grammar,
 * the request fingerprint and the four `IDEMPOTENCY_*` errors. The statement is internal: a processed-event
 * marker enters the table only through `consumeOnce`.
 */
export {
  CONSUMER_NAME_PATTERN,
  MAX_CONSUMER_NAME_LENGTH,
  consumeOnce,
  consumerOperation,
  isConsumerName,
} from './consume.js';
export type {
  ConsumeOnceInput,
  ConsumeOutcome,
  ConsumerHandler,
  ProcessedEvent,
} from './consume.js';
export { CONSUMER_OPERATION_PREFIX, HTTP_OPERATION_PREFIX, IDEMPOTENCY_TABLE } from './sql.js';

/*
 * HTTP idempotency (FIX-API-003): externally retried operations run at most once per caller and key,
 * inside the transaction that carries their effects; the HTTP wiring lives in apps/api.
 */
export {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  actorScope,
  canonicalJson,
  httpOperation,
  isIdempotencyKey,
  requestFingerprint,
  requireIdempotencyKey,
  runIdempotent,
} from './http.js';
export type {
  FingerprintInput,
  IdempotencyActor,
  IdempotentOutcome,
  IdempotentResult,
  RunIdempotentInput,
} from './http.js';
export {
  IDEMPOTENCY_ERRORS,
  IDEMPOTENCY_KEY_INVALID,
  IDEMPOTENCY_KEY_REQUIRED,
  IDEMPOTENCY_KEY_REUSED,
  IDEMPOTENCY_REQUEST_IN_PROGRESS,
} from './http-errors.js';
