/**
 * The response DTOs of the Home Intelligence application layer (FIX-HOME-002 decision D7; API &
 * Contract Specification sections 25 and 26): purpose-built shapes, never persistence rows, in
 * snake case, times as ISO-8601 UTC strings. Types only and no import, so the facade
 * (`contracts/public.ts`) can re-export them without reaching anything that names a `Transaction`
 * (ADR-0011 T2). `contracts/api/openapi.yaml` publishes the same shapes.
 *
 * Provenance is visible on every fact (requirement invariant 6): the source type, the status the
 * source asserted and the FIX-HOME-001 D5 `category` (`USER_PROVIDED`, `CONFIRMED`,
 * `TEMPLATE_DERIVED`, `INFERRED`), so FIX-HO-003 can show a homeowner's statement as
 * user-provided and never as confirmed. Actors are internal ids (FD-14 statement 3). An identifier
 * fact's `value` is `null` as stored; the model or serial appears only in an equipment item's
 * `identifiers` on a read, never in a command response (D7).
 */

export interface AddressResponse {
  readonly line1: string;
  readonly line2: string | null;
  readonly city: string;
  readonly region_code: string;
  readonly postal_code: string;
  readonly country_code: string;
}

export interface PropertyResponse {
  readonly property_id: string;
  /** `null` only once a deleted account's household reference was removed (FD-14 statement 2). */
  readonly household_id: string | null;
  /** `DRAFT`, `ACTIVE` or `ARCHIVED`. */
  readonly status: string;
  readonly version: number;
  readonly address: AddressResponse | null;
  readonly status_changed_at: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PropertyListResponse {
  readonly properties: readonly PropertyResponse[];
}

export interface FactSubjectResponse {
  /** `property`, `system` or `equipment`. */
  readonly type: string;
  readonly system_id: string | null;
  readonly equipment_id: string | null;
}

/** An ADR-0012 actor: `user` with an internal user id, or `system` with a registry actor id. */
export interface ActorResponse {
  readonly type: string;
  readonly id: string;
}

export interface FactProvenanceResponse {
  readonly source_type: string;
  /** The status the source asserted when the fact was recorded; never changes. */
  readonly asserted_status: string;
  readonly observed_at: string;
  readonly recorded_at: string;
  /** As the source supplied it, 0 to 1, or `null`; never interpreted (FD-03). */
  readonly confidence: number | null;
  readonly created_by: ActorResponse;
  readonly supersedes_fact_id: string | null;
}

export interface FactDisputeResponse {
  readonly disputed_by: ActorResponse;
  readonly disputed_at: string;
  readonly recorded_at: string;
  readonly reason_code: string | null;
}

export interface FactResponse {
  readonly fact_id: string;
  readonly subject: FactSubjectResponse;
  readonly attribute: string;
  readonly value: string | number | boolean | null;
  /** The current lifecycle status (`REPORTED`, `DISPUTED`, `SUPERSEDED`, ...). */
  readonly status: string;
  /** `USER_PROVIDED`, `CONFIRMED`, `TEMPLATE_DERIVED` or `INFERRED`. */
  readonly category: string;
  readonly provenance: FactProvenanceResponse;
  readonly dispute: FactDisputeResponse | null;
}

export interface PropertySystemResponse {
  readonly system_id: string;
  /** The category as first recorded; a correction is its current `category` fact. */
  readonly category_key: string;
  readonly created_at: string;
}

/** The current model and serial of an item: the identifiers of its current identifier facts. */
export interface EquipmentIdentifiersResponse {
  readonly model: string | null;
  readonly serial: string | null;
}

export interface EquipmentResponse {
  readonly equipment_id: string;
  readonly system_id: string;
  readonly category_key: string;
  readonly identifiers: EquipmentIdentifiersResponse;
  readonly created_at: string;
}

export interface PropertyTwinResponse {
  readonly property: PropertyResponse;
  readonly systems: readonly PropertySystemResponse[];
  readonly equipment: readonly EquipmentResponse[];
  /** The current facts (every status but `SUPERSEDED`), in recording order. */
  readonly facts: readonly FactResponse[];
}

export interface EquipmentListResponse {
  readonly property_id: string;
  readonly equipment: readonly EquipmentResponse[];
}

export interface EquipmentDetailResponse {
  readonly property_id: string;
  readonly equipment: EquipmentResponse;
  /** The item's current facts, in recording order. */
  readonly facts: readonly FactResponse[];
}

export interface ProvenanceHistoryResponse {
  readonly property_id: string;
  readonly fact_id: string;
  readonly subject: FactSubjectResponse;
  readonly attribute: string;
  /** Every fact of the subject and attribute, superseded and disputed included, in recording order. */
  readonly facts: readonly FactResponse[];
}

// command responses (D7) -------------------------------------------------------------------------

export interface PropertySystemAddedResponse {
  readonly property_id: string;
  readonly version: number;
  readonly system: PropertySystemResponse;
  /** The system's origin `category` fact. */
  readonly fact: FactResponse;
}

export interface EquipmentAddedResponse {
  readonly property_id: string;
  readonly version: number;
  readonly equipment: EquipmentResponse;
  /** The item's origin `category` fact. */
  readonly fact: FactResponse;
}

export interface EquipmentIdentifiedResponse {
  readonly property_id: string;
  readonly version: number;
  readonly equipment_id: string;
  /** The new identifier fact; its `value` is `null`, so no serial or model is echoed. */
  readonly fact: FactResponse;
  readonly superseded_fact_id: string | null;
}

export interface FactDisputedResponse {
  readonly property_id: string;
  readonly version: number;
  readonly fact: FactResponse;
}

export interface FactSupersededResponse {
  readonly property_id: string;
  readonly version: number;
  readonly superseded_fact_id: string;
  readonly fact: FactResponse;
}
