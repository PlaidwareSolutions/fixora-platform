/**
 * @fixora/platform-idempotency (FIX-EVT-004).
 *
 * Consumer idempotency: `consumeOnce(tx, { consumer, event }, handle)` records a processed event in
 * `platform.idempotency_records` (migration `0004` of `@fixora/platform-database`, the Data
 * Architecture section 13 table) inside the consumer's own transaction and runs the consumer's
 * effects only on a first delivery, so duplicate delivery creates one effect (Constitution sections
 * 6 and 10; Catalog sections 6 and 8). Server-only. Nothing here dispatches, retries or publishes
 * (FIX-EVT-003). Since FIX-API-003 it also holds HTTP idempotency: `runIdempotent`, the key grammar,
 * the request fingerprint and the four `IDEMPOTENCY_*` errors; since FIX-API-005 webhook receipts:
 * `receiveOnce` keyed by the provider's event id. The statement is internal: a processed-event
 * marker enters the table only through `consumeOnce`.
 */
export {
  EVENT_CONSUMER_FOLLOW_UP_FAILED,
  CONSUMER_NAME_PATTERN,
  MAX_CONSUMER_NAME_LENGTH,
  type ConsumerAround,
  type ConsumerSteps,
  type FileStep,
  type RunTransaction,
  consumeOnce,
  deliverEvent,
  fileAround,
  consumerOperation,
  defineEventConsumer,
  isConsumerName,
  isEventProcessed,
  readProcessedEvents,
} from './consume.js';
export type {
  ConsumeOnceInput,
  EventConsumer,
  ConsumeOutcome,
  ConsumerEffect,
  ConsumerHandler,
  ProcessedEvent,
} from './consume.js';
export {
  CONSUMER_OPERATION_PREFIX,
  HTTP_OPERATION_PREFIX,
  IDEMPOTENCY_TABLE,
  WEBHOOK_OPERATION_PREFIX,
} from './sql.js';

/*
 * HTTP idempotency (FIX-API-003): externally retried operations run at most once per caller and key,
 * inside the transaction that carries their effects; the HTTP wiring lives in apps/api.
 */
export {
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  actorScope,
  canonicalJson,
  forgetHttpRecordsOf,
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
/*
 * One request per key at a time, nothing replayed (FIX-DIAG-013): for an operation whose answer may
 * not be stored.
 */
export { MAX_LEASE_MS, runExclusive } from './exclusive.js';
export type { RunExclusiveInput } from './exclusive.js';
export {
  IDEMPOTENCY_ERRORS,
  IDEMPOTENCY_KEY_INVALID,
  IDEMPOTENCY_KEY_REQUIRED,
  IDEMPOTENCY_KEY_REUSED,
  IDEMPOTENCY_REQUEST_IN_PROGRESS,
} from './http-errors.js';

/*
 * Webhook receipts (FIX-API-005): a verified delivery applies once per source and provider event id,
 * inside the transaction that carries the owning domain's effects; the HTTP wiring lives in apps/api.
 */
export {
  MAX_WEBHOOK_SOURCE_LENGTH,
  isWebhookSource,
  readLastWebhookReceipt,
  receiveOnce,
  webhookOperation,
} from './webhook.js';
export type { ReceiveOnceInput, ReceiveOutcome } from './webhook.js';

/*
 * Retention (FIX-DATA-007): an HTTP record expires 30 days after creation, the window of the class
 * `http-idempotency-key` in @fixora/platform-retention; the worker's expiry job deletes expired HTTP
 * records through this operation as the system actor retention-expiry. Consumer and payment-receipt
 * markers have their own operations beside it.
 */
export {
  CONSUMER_MARKER_RETENTION,
  HTTP_IDEMPOTENCY_RETENTION,
  WEBHOOK_RECEIPT_RETENTION,
} from './retention.js';
// G-PLAT-EVT-REDELIVER-1 (plan D-6): the consumer-marker window `consumeOnce` stamps, read once from
// the registry (`null` while the class is deferred), so an operator's redelivery stays inside it
export { CONSUMER_MARKER_WINDOW } from './retention.js';
// G-PROD-006-5: how long a payment receipt is kept, for whoever asks when the last one came
export { WEBHOOK_RECEIPT_WINDOW } from './retention.js';
