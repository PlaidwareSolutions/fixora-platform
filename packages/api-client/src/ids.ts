/**
 * Identifiers the client sends (FIX-HO-001 D2, D12): a fresh `x-request-id` per request, one
 * `x-correlation-id` per user action, one `Idempotency-Key` per submission. All are random version 4
 * UUIDs from the platform's `crypto.randomUUID`, so the API honours them (it accepts client values
 * only when they are UUIDs).
 */

export type IdGenerator = () => string;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** The default generator: `crypto.randomUUID` of the browser or the runtime. */
export const randomId: IdGenerator = () => globalThis.crypto.randomUUID();

/** One correlation identifier for one user action (a screen load or a submission). */
export interface Correlation {
  readonly correlationId: string;
}

export function createCorrelation(generateId: IdGenerator = randomId): Correlation {
  return Object.freeze({ correlationId: generateId() });
}

/**
 * One submission's identity: the `Idempotency-Key` reused unchanged on every retry of that
 * submission, and the correlation identifier of the action. Held in memory only; a new submission
 * creates a new intent.
 */
export interface Intent {
  readonly idempotencyKey: string;
  readonly correlationId: string;
}

export function createIntent(generateId: IdGenerator = randomId): Intent {
  return Object.freeze({ idempotencyKey: generateId(), correlationId: generateId() });
}
