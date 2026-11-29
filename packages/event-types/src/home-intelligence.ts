/**
 * The registered Home Intelligence payloads, version 1 (FIX-HOME-004 decisions D2 and D4). The
 * machine-readable contracts are `contracts/events/home-intelligence/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Payloads are facts, not rows (Canonical Event Catalog section 10):
 * identifiers, statuses, source types, attribute keys and the aggregate version, never a fact
 * value, a category key, an identifier value, an address part, a name, an e-mail or a phone.
 */

/** Home Intelligence specification section 5: the Property lifecycle statuses. */
export type PropertyStatusV1 = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';

/** Home Intelligence specification section 5: the fact lifecycle statuses (FIX-HOME-003). */
export type FactStatusV1 =
  | 'EXPECTED_TEMPLATE'
  | 'INFERRED'
  | 'REPORTED'
  | 'HUMAN_REVIEWED'
  | 'TECHNICIAN_CONFIRMED'
  | 'DISPUTED'
  | 'SUPERSEDED';

/** Architecture Constitution section 8: the provenance source types. */
export type FactSourceTypeV1 =
  | 'USER_PROVIDED'
  | 'DOCUMENT_EXTRACTED'
  | 'BUILDER_TEMPLATE'
  | 'MANUFACTURER_DATA'
  | 'PARTNER_DATA'
  | 'AI_INFERRED'
  | 'HUMAN_REVIEWED'
  | 'TECHNICIAN_CONFIRMED'
  | 'SYSTEM_DERIVED';

/** What a fact describes: the property itself (`id` null), one of its systems or one equipment item. */
export type FactSubjectV1 =
  | { readonly type: 'property'; readonly id: null }
  | { readonly type: 'system' | 'equipment'; readonly id: string };

/** Every Home Intelligence event names its property and the aggregate version it left behind. */
interface PropertyEventPayloadV1 {
  readonly property_id: string;
  /** The saved aggregate version (Constitution section 6.10: per-aggregate ordering). */
  readonly property_version: number;
}

/** `fixora.home_intelligence.property_created` v1 (ADR-0011 "Property creation", P-a). */
export interface PropertyCreatedPayloadV1 extends PropertyEventPayloadV1 {
  readonly household_id: string;
  readonly created_by_user_id: string;
  readonly status: 'DRAFT';
}

/** `fixora.home_intelligence.property_updated` v1: what changed, never the new address. */
export interface PropertyUpdatedPayloadV1 extends PropertyEventPayloadV1 {
  readonly changed: readonly ('address' | 'status')[];
  readonly status: { readonly from: PropertyStatusV1; readonly to: PropertyStatusV1 };
}

/** `fixora.home_intelligence.property_system_added` v1; `fact_id` is the origin category fact. */
export interface PropertySystemAddedPayloadV1 extends PropertyEventPayloadV1 {
  readonly system_id: string;
  readonly fact_id: string;
  readonly fact_status: FactStatusV1;
  readonly source_type: FactSourceTypeV1;
}

/** `fixora.home_intelligence.equipment_added` v1; `fact_id` is the origin category fact. */
export interface EquipmentAddedPayloadV1 extends PropertyEventPayloadV1 {
  readonly system_id: string;
  readonly equipment_id: string;
  readonly fact_id: string;
  readonly fact_status: FactStatusV1;
  readonly source_type: FactSourceTypeV1;
}

/** `fixora.home_intelligence.equipment_identified` v1: the identifier type, never its value. */
export interface EquipmentIdentifiedPayloadV1 extends PropertyEventPayloadV1 {
  readonly equipment_id: string;
  readonly identifier_type: 'model' | 'serial';
  readonly fact_id: string;
  readonly fact_status: FactStatusV1;
  readonly source_type: FactSourceTypeV1;
  readonly superseded_fact_id: string | null;
}

/** `fixora.home_intelligence.property_fact_disputed` v1. */
export interface PropertyFactDisputedPayloadV1 extends PropertyEventPayloadV1 {
  readonly fact_id: string;
  readonly subject: FactSubjectV1;
  /** The fact's attribute key, for example `category` or `identifier.serial`; never its value. */
  readonly attribute: string;
  readonly previous_status: FactStatusV1;
  readonly fact_status: 'DISPUTED';
}

/** `fixora.home_intelligence.property_fact_superseded` v1. */
export interface PropertyFactSupersededPayloadV1 extends PropertyEventPayloadV1 {
  readonly superseded_fact_id: string;
  readonly previous_status: FactStatusV1;
  readonly successor_fact_id: string;
  readonly successor_status: FactStatusV1;
  /** The successor's source. */
  readonly source_type: FactSourceTypeV1;
  readonly subject: FactSubjectV1;
  readonly attribute: string;
}

/**
 * `fixora.home_intelligence.property_fact_confirmed` v1 (FIX-SVC-008 D-13): a new confirmed fact
 * (`HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED`), with the current fact it superseded, if any.
 */
export interface PropertyFactConfirmedPayloadV1 extends PropertyEventPayloadV1 {
  readonly fact_id: string;
  readonly fact_status: 'HUMAN_REVIEWED' | 'TECHNICIAN_CONFIRMED';
  readonly source_type: 'HUMAN_REVIEWED' | 'TECHNICIAN_CONFIRMED';
  readonly subject: FactSubjectV1;
  readonly attribute: string;
  readonly superseded_fact_id: string | null;
  readonly previous_status: FactStatusV1 | null;
}

/** Why a user's waitlist entries are to be erased (FIX-HOME-007, ADR-0017). */
export type WaitlistDeletionReasonV1 = 'CONSENT_WITHDRAWN' | 'ACCOUNT_DELETION';

/** `HOME_WAITLIST_DELETION_REQUESTED` (FIX-HOME-007): ADR-0017 phase 1, nothing deleted yet. */
export interface HomeWaitlistDeletionRequestedPayloadV1 {
  readonly intent_id: string;
  readonly generation: number;
  readonly user_id: string;
  readonly reason: WaitlistDeletionReasonV1;
  readonly requested_at: string;
}

/**
 * `WARRANTY_RECORDED` (FIX-HOME-009 D-12; FD-13 option A): a homeowner's warranty entry or its
 * correction. Identifiers and closed values only: never the provider name, a date or a coverage state.
 */
export interface WarrantyRecordedPayloadV1 {
  readonly warranty_id: string;
  readonly property_id: string;
  readonly subject: FactSubjectV1;
  readonly source_type: 'USER_PROVIDED';
  readonly status: 'REPORTED';
  readonly supersedes_warranty_id: string | null;
}

/**
 * `MAINTENANCE_COMPLETED` (FIX-HOME-009 D-12; OD-W7-05 placeholder): a homeowner's maintenance record
 * or its correction. Identifiers and closed values only: never the description, the date or a due state.
 */
export interface MaintenanceCompletedPayloadV1 {
  readonly maintenance_record_id: string;
  readonly property_id: string;
  readonly subject: FactSubjectV1;
  readonly source_type: 'USER_PROVIDED';
  readonly status: 'REPORTED';
  readonly supersedes_maintenance_record_id: string | null;
}
