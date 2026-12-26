import type { CommerceEventActor } from '../ports/ports.js';

/**
 * The registered Commerce system actors (FIX-COM-004 plan D-2, D-5; ADR-0012 R4, R7). Entries of
 * `contracts/schemas/system-actors.json` (registry version 24; `commerce.provider-webhook` since 27, FIX-COM-004 Part 2, a provisional number held for this lane); `system-actors.test.ts` holds these
 * constants equal to the file, and the outbox refuses an id the registry does not name
 * (`EVENT_ACTOR_INVALID`). Commerce takes no dependency on `@fixora/platform-events` (D-2).
 */
export const COMMERCE_SYSTEM_ACTORS = Object.freeze({
  /** Applies a provider's answer to Fixora's own call after the command committed. */
  'commerce.provider-answer': 'b2a30da1-30d7-4ba0-bdf2-5978b6237203',
  /** The `ReconcilePayments` sweep of unresolved provider-call intents. */
  'commerce.reconcile-payments': '545aee46-ff7c-4c74-a099-7baae7cb717f',
  /** Places a claim's payout hold (`CLAIM_OPENED`). */
  'commerce.claim-opened': 'fcffa3f3-6dab-457f-91f8-f34c1fb5a584',
  /** Releases that claim's payout hold (`CLAIM_CLOSED`). */
  'commerce.claim-closed': '3b0d48cd-371c-4d4f-8d3e-b439a3cd6460',
  /** Part 2 (P2-D7): the recorder of verified payment webhooks (`ProcessProviderWebhook`). */
  'commerce.provider-webhook': '8df1bfeb-6803-4bd5-b804-c3dcf081067a',
  /**
   * G-COM-DEL-1 (reporting half): the held report of the account-deletion run, registry version 32
   * (a provisional number: 30 and 31 are other branches'; the lead orders the registry at stacking).
   */
  'commerce.erasure-held-report': '03482629-6d7e-42ec-89ec-45a649fae11e',
  /**
   * FIX-COM-004 Part 3 (P3-D10): the provider-calling `ReconcilePayments` sweep on the `payments`
   * queue (`ReconcileProviderFacts`), registry version 36 (a provisional number; the merge queue
   * renumbers it if another lane takes 36 first).
   */
  'commerce.reconcile-provider-facts': '47f88ef3-577f-4faf-8981-19e190267a87',
  /**
   * G-COM-004-1 step 3: frees the card hold of a job that ended (the consumer of
   * `WORK_ORDER_CANCELLED` and the regular check), registry version 49 (a provisional number).
   */
  'commerce.release-hold': '70914ce7-3608-4893-b29f-0692b604d889',
} as const);

export type CommerceSystemActorKey = keyof typeof COMMERCE_SYSTEM_ACTORS;

export function commerceSystemActor(key: CommerceSystemActorKey): CommerceEventActor {
  return Object.freeze({ type: 'system' as const, id: COMMERCE_SYSTEM_ACTORS[key] });
}

/** The actor of an applied answer nobody confirmed: the after-commit step, unless a job runs it. */
export const PROVIDER_ANSWER_ACTOR = commerceSystemActor('commerce.provider-answer');
export const RECONCILE_PAYMENTS_ACTOR = commerceSystemActor('commerce.reconcile-payments');
export const PROVIDER_WEBHOOK_ACTOR = commerceSystemActor('commerce.provider-webhook');
export const RECONCILE_PROVIDER_FACTS_ACTOR = commerceSystemActor(
  'commerce.reconcile-provider-facts',
);
export const RELEASE_HOLD_ACTOR = commerceSystemActor('commerce.release-hold');
