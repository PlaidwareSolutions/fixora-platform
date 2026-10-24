/**
 * @fixora/event-types - TypeScript types for canonical event envelopes and registered events.
 *
 * FIX-EVT-001 defines the envelope v1 types. They mirror `contracts/events/envelope.v1.schema.json`,
 * the normative contract: one wire format with flat actor fields (founder decision D3, Day-4
 * Target Architecture 13.1). A test in `@fixora/platform-events` keeps these keys equal to the
 * schema's. Type-only and browser-safe: validation lives in the server-only
 * `@fixora/platform-events`.
 */

/** `metadata` of envelope v1: closed, both fields required. */
export interface EventMetadata {
  /** The owning domain directory, for example `customer-identity`; equals the registry owner. */
  readonly producer: string;
  /** `<event_type>.v<event_version>`. */
  readonly schema: string;
}

/**
 * A canonical event in envelope v1. Every key is always present. Identifiers and timestamps are
 * strings in their JSON form: UUIDs (RFC 9562 text) and RFC 3339 date-times with an offset.
 */
export interface EventEnvelope<TPayload extends object = Readonly<Record<string, unknown>>> {
  readonly event_id: string;
  /** `fixora.<owner segment>.<fact>`, as listed in the canonical event registry. */
  readonly event_type: string;
  /** Integer, at least 1; never reinterpreted as another version. */
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly occurred_at: string;
  readonly recorded_at: string;
  readonly actor_type: string;
  readonly actor_id: string;
  /** A UUID for a market-scoped event; `null` only when the event has no market context. */
  readonly market_id: string | null;
  /** The end-to-end business journey; never null. */
  readonly correlation_id: string;
  /** The command or event that directly caused this one; `null` when not known. */
  readonly causation_id: string | null;
  readonly payload: TPayload;
  readonly metadata: EventMetadata;
}
