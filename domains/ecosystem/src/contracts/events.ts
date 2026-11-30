/**
 * @fixora/domain-ecosystem - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. The canonical events this domain publishes are
 * declared in `manifest.yaml` and registered (pending) in the canonical event registry; their
 * schemas and TypeScript types arrive with FIX-ECO-004. FIX-ECO-001 publishes nothing.
 *
 * Consumed: since G-ECO-DEL-1 (reporting half) the held report of the ADR-0017 account-deletion run
 * consumes `ACCOUNT_ERASURE_REQUESTED`; the events exposed to entitled partners arrive with
 * FIX-ECO-004.
 */
export const CONSUMED_EVENT_TYPES = Object.freeze({
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
} as const);
