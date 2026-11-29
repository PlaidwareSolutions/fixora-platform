/**
 * @fixora/domain-home-intelligence - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The canonical events Home Intelligence publishes in Wave 1 (FIX-HOME-004, decisions D1 to D4):
 * their identities, producer and aggregate type, and the TypeScript shapes of their registered
 * payloads, which live in `@fixora/event-types` (the requirement's step 3) and are re-exported here
 * so both paths agree. The machine-readable contracts are
 * `contracts/events/home-intelligence/*.v1.schema.json`, registered in
 * `contracts/events/registry.json`; `@fixora/platform-events` validates a value against them, and
 * these types never make a value trustworthy by themselves. The seven other events of
 * `manifest.yaml` `publishes` stay `pending` until the requirement that adds their entity or job
 * registers them. Home Intelligence consumes no event in Wave 1 (specification section 10 lists
 * later waves' events; FIX-HOME-005 adds the consent and deletion consumers).
 *
 * Types and constants only: no runtime dependency, no `Transaction`.
 */

export type {
  HomeWaitlistDeletionRequestedPayloadV1,
  WaitlistDeletionReasonV1,
  EquipmentAddedPayloadV1,
  MaintenanceCompletedPayloadV1,
  WarrantyRecordedPayloadV1,
  EquipmentIdentifiedPayloadV1,
  FactSourceTypeV1,
  FactStatusV1,
  FactSubjectV1,
  PropertyCreatedPayloadV1,
  PropertyFactDisputedPayloadV1,
  PropertyFactSupersededPayloadV1,
  PropertyFactConfirmedPayloadV1,
  PropertyStatusV1,
  PropertySystemAddedPayloadV1,
  PropertyUpdatedPayloadV1,
} from '@fixora/event-types';

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface HomeIntelligenceEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

const identity = (constant: string): HomeIntelligenceEventIdentity =>
  Object.freeze({
    constant,
    eventType: `fixora.home_intelligence.${constant.toLowerCase()}`,
    version: 1,
  });

/** `CreateProperty`: a property record exists, `DRAFT`, for a household (ADR-0011 P-a). */
export const PROPERTY_CREATED = identity('PROPERTY_CREATED');
/** `UpdatePropertyAddress`, `ActivateProperty`, `ArchiveProperty`: the root changed. */
export const PROPERTY_UPDATED = identity('PROPERTY_UPDATED');
/** `AddPropertySystem`. */
export const PROPERTY_SYSTEM_ADDED = identity('PROPERTY_SYSTEM_ADDED');
/** `AddEquipment`. */
export const EQUIPMENT_ADDED = identity('EQUIPMENT_ADDED');
/** `IdentifyEquipment`: a model or serial identifier fact, never its value. */
export const EQUIPMENT_IDENTIFIED = identity('EQUIPMENT_IDENTIFIED');
/** `DisputePropertyFact`. */
export const PROPERTY_FACT_DISPUTED = identity('PROPERTY_FACT_DISPUTED');
/** `SupersedePropertyFact`. */
export const PROPERTY_FACT_SUPERSEDED = identity('PROPERTY_FACT_SUPERSEDED');

/**
 * FIX-SVC-008 (D-13; FIX-HOME-008 Part 2): a confirmed fact was recorded, today the
 * technician-confirmed equipment facts of `PART_INSTALLED` version 2. Not in
 * `HOME_INTELLIGENCE_EVENTS` (the seven Wave 1 events of FIX-HOME-004).
 */
export const PROPERTY_FACT_CONFIRMED = identity('PROPERTY_FACT_CONFIRMED');

/** FIX-HOME-007 (ADR-0017): the waitlist deletion intent (phase 1; nothing is deleted yet). */
export const HOME_WAITLIST_DELETION_REQUESTED = identity('HOME_WAITLIST_DELETION_REQUESTED');

/** FIX-HOME-009 (D-12; FD-13 option A): a homeowner's warranty entry or its correction. */
export const WARRANTY_RECORDED = identity('WARRANTY_RECORDED');
/** FIX-HOME-009 (D-12; OD-W7-05 placeholder): a homeowner's maintenance record or its correction. */
export const MAINTENANCE_COMPLETED = identity('MAINTENANCE_COMPLETED');

/** The `aggregate_type` of `WARRANTY_RECORDED`: the Warranty record (FIX-HOME-009 D-1). */
export const WARRANTY_AGGREGATE = 'Warranty';
/** The `aggregate_type` of `MAINTENANCE_COMPLETED`: the MaintenanceRecord (FIX-HOME-009 D-1). */
export const MAINTENANCE_RECORD_AGGREGATE = 'MaintenanceRecord';

/** The seven Wave 1 events, in the requirement's order (rule 1). */
export const HOME_INTELLIGENCE_EVENTS: readonly HomeIntelligenceEventIdentity[] = Object.freeze([
  PROPERTY_CREATED,
  PROPERTY_UPDATED,
  PROPERTY_SYSTEM_ADDED,
  EQUIPMENT_ADDED,
  EQUIPMENT_IDENTIFIED,
  PROPERTY_FACT_DISPUTED,
  PROPERTY_FACT_SUPERSEDED,
]);

/** The `producer` and registry owner of every Home Intelligence event. */
export const HOME_INTELLIGENCE_PRODUCER = 'home-intelligence';

/** The `aggregate_type` of every Wave 1 Home Intelligence event: the Property aggregate root. */
export const PROPERTY_AGGREGATE = 'Property';
