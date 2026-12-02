/**
 * The marketing opt-out port (FIX-ENG-007 plan D-11; manifest port `MarketingOptOut`, provider
 * customer-identity, operation `RecordMarketingOptOut`). Engagement never writes `identity`: after
 * an unsubscribe link created the `MARKETING` suppressions, the job
 * `engagement.marketing-opt-out-forward` asks Customer & Identity, on the decision pool, to switch
 * the person's `marketing` preference off on every channel. The call is idempotent on the operation
 * id (derived from the request), so a retried run records nothing twice. A rejection is the port
 * being unavailable: the request stays unforwarded and the next run tries again (ADR-0011 S6). The
 * suppression already stops every promotional send in the meantime.
 */
export interface MarketingOptOutRequestInput {
  /** The job's registered actor: Customer & Identity accepts only this one. */
  readonly actor: { readonly type: 'system'; readonly id: string };
  readonly userId: string;
  readonly operationId: string;
  /** When the person used the link: the instant the preference change is recorded at. */
  readonly requestedAt: Date;
}

export interface MarketingOptOutPort {
  recordMarketingOptOut(request: MarketingOptOutRequestInput): Promise<unknown>;
}
