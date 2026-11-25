import type { DeliveryChannel } from '../../domain/value-objects/vocabulary.js';

/**
 * The Customer & Identity port of Engagement (FIX-ENG-002 plan D-5; ADR-0011 S2, S6, P1; invariants
 * 1 and 2; manifest port `ContactFacts`, operation `GetContactFacts`). Declared here in Engagement's
 * vocabulary and implemented by the composition root over Customer & Identity's public facade on the
 * DECISION pool, so a send reads current consent and preference at decision time and never the
 * Engagement projection. A rejection (a failed read, the pool's bounded acquire wait) is the port
 * being unavailable: nothing is written and nothing is sent.
 */
export interface ContactFactsRequest {
  readonly userId: string;
  readonly channel: DeliveryChannel;
  /** The catalogue topic of the notice (OD-W7-18 option A). */
  readonly topic: string;
}

/**
 * Customer & Identity's answer, as its query `GetContactFacts` gives it: consent `GRANTED` (a recorded
 * consent), `NOT_REQUIRED` (the in-app basis of OD-ENG-002-01: no consent record is required or
 * claimed), `NOT_GRANTED` or `UNDECIDED` (counsel has not answered for that channel, OD-W7-12); preference
 * `ENABLED`, `DISABLED` or `NOT_SET`. Any other value is read as unknown, which refuses.
 */
export interface ContactFactsAnswer {
  readonly consent: string;
  readonly preference: string;
}

export interface ContactFactsPort {
  contactFacts(request: ContactFactsRequest): Promise<ContactFactsAnswer>;
}
