/**
 * @fixora/domain-operations - domain event contract (`contracts/events.ts`).
 *
 * The "./events" entry point of the exports map. The canonical events this domain publishes are
 * declared in `manifest.yaml` and registered (pending) in the canonical event registry; their
 * schemas and TypeScript types arrive with FIX-OPS-004. FIX-OPS-001 publishes nothing.
 *
 * Consumed: since G-OPS-001-1 (reporting half, founder round 31) the held report of the ADR-0017
 * account-deletion run consumes `ACCOUNT_ERASURE_REQUESTED`; the section 10 consumers arrive with
 * FIX-OPS-004.
 */
export const CONSUMED_EVENT_TYPES = Object.freeze({
  ACCOUNT_ERASURE_REQUESTED: 'fixora.customer_identity.account_erasure_requested',
} as const);
