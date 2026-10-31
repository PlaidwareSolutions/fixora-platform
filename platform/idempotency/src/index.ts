/**
 * @fixora/platform-idempotency (FIX-EVT-004).
 *
 * Consumer idempotency: `consumeOnce(tx, { consumer, event }, handle)` records a processed event in
 * `platform.idempotency_records` (migration `0004` of `@fixora/platform-database`, the Data
 * Architecture section 13 table) inside the consumer's own transaction and runs the consumer's
 * effects only on a first delivery, so duplicate delivery creates one effect (Constitution sections
 * 6 and 10; Catalog sections 6 and 8). Server-only. Nothing here dispatches, retries or publishes
 * (FIX-EVT-003), and HTTP idempotency is FIX-API-003. The statement is internal: a processed-event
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
export { CONSUMER_OPERATION_PREFIX, IDEMPOTENCY_TABLE } from './sql.js';
