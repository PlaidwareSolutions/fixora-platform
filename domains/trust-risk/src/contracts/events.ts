/**
 * @fixora/domain-trust-risk - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The canonical events Trust & Risk publishes in Wave 1 (FIX-RISK-004, decisions D1 to D5): their
 * identities and the TypeScript shape of their registered payloads. The machine-readable contracts
 * are `contracts/events/trust-risk/*.v1.schema.json`, registered in `contracts/events/registry.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Every other event of `manifest.yaml` `publishes` stays `pending` until
 * the requirement that adds its entity registers it. Trust & Risk consumes no event in Wave 1.
 *
 * Types and constants only: no runtime dependency, no `Transaction`.
 */

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface TrustRiskEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

/** A version became `ACTIVE` for its effective window (ADR-0010 PE-16). */
export const POLICY_VERSION_ACTIVATED = Object.freeze({
  constant: 'POLICY_VERSION_ACTIVATED',
  eventType: 'fixora.trust_risk.policy_version_activated',
  version: 1,
} as const);

/** An `ACTIVE` version became `RETIRED`, by command or because its window closed (PE-12, PE-16). */
export const POLICY_VERSION_RETIRED = Object.freeze({
  constant: 'POLICY_VERSION_RETIRED',
  eventType: 'fixora.trust_risk.policy_version_retired',
  version: 1,
} as const);

/** The `producer` and registry owner of every Trust & Risk event. */
export const TRUST_RISK_PRODUCER = 'trust-risk';

/** The `aggregate_type` of both policy version events. */
export const POLICY_VERSION_AGGREGATE = 'PolicyVersion';

/**
 * The exact scope of a version: every geography level as a key, `null` when the level is absent
 * (Country ISO 3166-1 alpha-2, State ISO 3166-2, Market and Service Region identifiers).
 */
export interface PolicyVersionScopePayload {
  readonly country: string | null;
  readonly state: string | null;
  readonly market: string | null;
  readonly service_region: string | null;
}

/** The version at the same exact scope whose open window the activation closed. */
export interface ClosedPredecessorPayload {
  readonly policy_version_id: string;
  readonly policy_version: string;
  readonly effective_to: string;
}

/** The payload of `fixora.trust_risk.policy_version_activated` version 1. */
export interface PolicyVersionActivatedPayloadV1 {
  readonly policy_version_id: string;
  readonly policy_name: string;
  /** `v<n>`. */
  readonly policy_version: string;
  readonly scope: PolicyVersionScopePayload;
  /** RFC 3339; consumers read the window from here, never from the event's arrival time. */
  readonly effective_from: string;
  readonly effective_to: string | null;
  readonly closed_predecessor: ClosedPredecessorPayload | null;
}

/** How a version was retired: by `RetirePolicyVersion` from a person, or by the PE-16 job. */
export type PolicyVersionRetiredBy = 'command' | 'effective_window_closed';

/** The payload of `fixora.trust_risk.policy_version_retired` version 1. */
export interface PolicyVersionRetiredPayloadV1 {
  readonly policy_version_id: string;
  readonly policy_name: string;
  readonly policy_version: string;
  readonly scope: PolicyVersionScopePayload;
  readonly effective_from: string;
  readonly effective_to: string | null;
  readonly retired_by: PolicyVersionRetiredBy;
}
