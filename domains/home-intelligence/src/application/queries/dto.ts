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

/**
 * A property's geography (FIX-HOME-006 D15): the market its address ZIP resolved to when the
 * address was last set, with the market's IANA time zone, and the service region and community the
 * ZIP falls in today within that market. Every part is `null` when unknown; clients read these and
 * hold no geography constant.
 */
export interface PropertyGeographyResponse {
  readonly market_id: string | null;
  readonly market_name: string | null;
  readonly time_zone: string | null;
  readonly service_region_id: string | null;
  readonly service_region_name: string | null;
  readonly community_id: string | null;
  readonly community_name: string | null;
}

export interface PropertyResponse {
  readonly property_id: string;
  /** `null` only once a deleted account's household reference was removed (FD-14 statement 2). */
  readonly household_id: string | null;
  /** `DRAFT`, `ACTIVE` or `ARCHIVED`. */
  readonly status: string;
  readonly version: number;
  readonly address: AddressResponse | null;
  readonly geography: PropertyGeographyResponse;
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

/**
 * The technician projection of the twin (FIX-TECH-006, ambiguity A-6): category, model and serial of
 * the case's equipment, the categories of the property's systems, and the current facts whose
 * attribute is on the governed allowlist (empty until OD-W4-16). No address, no household, no
 * identifier of any record, no provenance and no dispute detail.
 */
export interface TechnicianPropertyContextResponse {
  readonly equipment: {
    readonly category_key: string;
    readonly model: string | null;
    readonly serial: string | null;
  } | null;
  readonly systems: readonly { readonly category_key: string }[];
  readonly facts: readonly {
    /** `property`, `system` or `equipment`. */
    readonly subject: string;
    readonly attribute: string;
    readonly value: string | number | boolean | null;
    readonly status: string;
  }[];
}

/**
 * FIX-SVC-008 D-11 (G-SVC-008-1 decided 2026-11-29, founder round 31: option A): the equipment
 * items an assigned technician may name a part was fitted to, in recording order: every item's id
 * and category key, and the systems' category keys. No model, serial, fact, provenance or actor.
 */
export interface TechnicianEquipmentListResponse {
  readonly equipment: readonly {
    readonly equipment_id: string;
    readonly category_key: string;
  }[];
  readonly systems: readonly { readonly category_key: string }[];
}

/**
 * OD-W4-09 (recommendation A): the address of a home as one line, for the technician who works there.
 * `null`: no address is recorded. Nothing else of the home, not even its id.
 */
export interface TechnicianServiceAddressResponse {
  readonly address: string | null;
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

// geography and the waitlist (FIX-HOME-006 decision D4) -----------------------------------------

/** `CheckServiceability`: ZIP-first (FD-01 statement 6). */
export interface ServiceabilityResponse {
  readonly postal_code: string;
  /** `serviceable` or `out_of_area`. */
  readonly result: string;
  readonly serviceable: boolean;
  /** True when out of area: the homeowner may join the waitlist. */
  readonly waitlist_offered: boolean;
  /** The market of the region covering the ZIP, open or closed; `null` when no region covers it. */
  readonly market: {
    readonly market_id: string;
    readonly display_name: string;
    readonly time_zone: string;
  } | null;
  readonly service_region: {
    readonly service_region_id: string;
    readonly display_name: string;
    /** `OPEN` or `CLOSED`. */
    readonly status: string;
  } | null;
}

/** A waitlist entry: the ZIP code and the market only (FD-14 "Waitlist entries"). */
export interface WaitlistEntryResponse {
  readonly waitlist_entry_id: string;
  readonly postal_code: string;
  readonly market_id: string | null;
  readonly created_at: string;
}

/**
 * The `JoinWaitlist` response: identifiers only, never the ZIP code, because an idempotent route's
 * success body is kept in `platform.idempotency_records` for 30 days (FIX-HOME-006 review R1).
 */
export interface WaitlistJoinedResponse {
  readonly waitlist_entry_id: string;
  readonly market_id: string | null;
  readonly created_at: string;
}

export interface WaitlistEntryListResponse {
  readonly entries: readonly WaitlistEntryResponse[];
}

export interface WaitlistEntryLeftResponse {
  readonly waitlist_entry_id: string;
  readonly deleted: boolean;
}

export interface WaitlistEntriesRemovedResponse {
  readonly user_id: string;
  readonly deleted: number;
}

export interface MarketResponse {
  readonly market_id: string;
  readonly display_name: string;
  readonly country_code: string;
  /** ISO 3166-2, for example a state (ADR-0010 PE-1). */
  readonly jurisdiction_code: string;
  readonly time_zone: string;
  /** `ACTIVE` or `INACTIVE`. */
  readonly status: string;
  readonly version: number;
  readonly updated_at: string;
}

export interface ServiceRegionResponse {
  readonly service_region_id: string;
  readonly market_id: string;
  readonly display_name: string;
  /** `OPEN` or `CLOSED`. */
  readonly status: string;
  readonly coverage_version: number;
  /** The coverage, sorted. */
  readonly postal_codes: readonly string[];
  readonly version: number;
  readonly updated_at: string;
}

export interface CommunityResponse {
  readonly community_id: string;
  readonly service_region_id: string;
  readonly display_name: string;
  readonly postal_codes: readonly string[];
  readonly version: number;
  readonly updated_at: string;
}

export interface MarketListResponse {
  readonly markets: readonly (MarketResponse & {
    readonly service_regions: readonly (ServiceRegionResponse & {
      readonly communities: readonly CommunityResponse[];
    })[];
  })[];
}

/** Aggregate demand: counts only, never a user id (requirement invariant 7). */
export interface WaitlistDemandResponse {
  readonly by_postal_code: readonly {
    readonly postal_code: string;
    readonly market_id: string | null;
    readonly entries: number;
  }[];
  readonly by_market: readonly {
    readonly market_id: string | null;
    readonly entries: number;
  }[];
}

/** The facade's geography path (FIX-HOME-006 D11; ADR-0010 PE-3 shape). */
export interface GeographyPathView {
  readonly country: string;
  /** ISO 3166-2, for example a state (ADR-0010 PE-1). */
  readonly state: string;
  readonly market: string;
  /** Present for a service region only. */
  readonly serviceRegion?: string;
}

export type GeographyNodeView =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly level: 'market' | 'service_region';
      readonly path: GeographyPathView;
    };

/**
 * One service region as the facade lists it for a partner choosing its service area (FIX-CON-007):
 * the region's display name, open or closed state and its current ZIP coverage, sorted. The ZIP
 * list is data (FD-01 statement 6), never a constant. No market, community or version.
 */
export interface ServiceRegionOptionView {
  readonly id: string;
  readonly display_name: string;
  readonly status: 'OPEN' | 'CLOSED';
  readonly postal_codes: readonly string[];
}
