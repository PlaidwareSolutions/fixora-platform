import { AppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';

import type {
  EquipmentIdentifierInput,
  Fact,
  FactDisputeInput,
  FactInput,
  PropertyAggregate,
  PropertyState,
  PropertyStatus,
  ProvenanceInput,
} from '../aggregates/property.js';
import { isPropertyStatus } from '../aggregates/property.js';
import {
  HOME_ACTOR_INVALID,
  HOME_EQUIPMENT_CATEGORY_MISMATCH,
  HOME_FACT_CONFIRMATION_ACTOR_INVALID,
  HOME_FACT_NOT_FOUND,
  HOME_FACT_SOURCE_INVALID,
  HOME_FACT_TRANSITION_INVALID,
  HOME_PROPERTY_ARCHIVED,
  HOME_SUBJECT_NOT_FOUND,
} from '../errors/home-errors.js';
import { type ProvenanceActor, provenanceActorViolation } from '../value-objects/actor.js';
import {
  EQUIPMENT_CATEGORIES,
  isEquipmentCategory,
  isSystemCategory,
} from '../value-objects/categories.js';
import {
  CATEGORY_ATTRIBUTE,
  type FactSubject,
  type FactValue,
  isAttribute,
  isFactSubject,
  isFactValueFor,
  identifierTypeOf,
  isReasonCode,
} from '../value-objects/fact.js';
import { isUuid } from '../value-objects/identifiers.js';
import {
  CONFIRMING_SOURCES,
  type FactStatus,
  type SourceType,
  initialStatuses,
  isConfidence,
  isConfirmationActorType,
  isCurrentStatus,
  isFactStatus,
  isInitialStatus,
  isSourceReference,
  isSourceType,
} from '../value-objects/provenance.js';

/**
 * What the FIX-HOME-003 operations share (decision D9): the operation names, the system actors
 * each may be invoked by (D15), the transition record, the actor and archived checks, and the
 * mapping of a loaded aggregate to the next `PropertyState`. Pure and synchronous: no clock is
 * read and no id is generated; times and ids are inputs.
 */

/** The eleven operations of D9, in its order. */
export const HOME_OPERATIONS = Object.freeze([
  'createProperty',
  'updatePropertyAddress',
  'activateProperty',
  'archiveProperty',
  'addPropertySystem',
  'addEquipment',
  'identifyEquipment',
  'recordFact',
  'disputeFact',
  'supersedeFact',
  'confirmFact',
] as const);

export type HomeOperation = (typeof HOME_OPERATIONS)[number];

const NONE: readonly string[] = Object.freeze([]);

/**
 * The system-actor registry keys each operation accepts (D15; ADR-0012: "the domain operation a
 * job or consumer calls names which system actors may invoke it"). Every list is empty in Wave 1:
 * no Wave 1 caller invokes a Home Intelligence operation as a system actor. A requirement that
 * adds one appends its key here, with a test. `confirmFact` refuses every `system` actor whatever
 * its list (D7).
 */
export const OPERATION_SYSTEM_ACTORS: Readonly<Record<HomeOperation, readonly string[]>> =
  Object.freeze({
    createProperty: NONE,
    updatePropertyAddress: NONE,
    activateProperty: NONE,
    archiveProperty: NONE,
    addPropertySystem: NONE,
    addEquipment: NONE,
    identifyEquipment: NONE,
    recordFact: NONE,
    disputeFact: NONE,
    supersedeFact: NONE,
    confirmFact: NONE,
  });

/** `registry` defaults to `SYSTEM_ACTORS`; tests inject one holding a registered `system` actor. */
export interface OperationOptions {
  readonly registry?: SystemActorRegistry;
}

/** One fact a transition touched: `from` is `null` for a fact the operation creates. */
export interface FactTransition {
  readonly factId: string;
  readonly from: FactStatus | null;
  readonly to: FactStatus;
}

/**
 * What an operation did, for FIX-HOME-004's events without a reload (D9): never a value, a serial,
 * a model or an address line. `versionRead` is the aggregate version the operation read (`null` at
 * creation); `propertyStatus.from` is `null` at creation. `sourceType` is the provenance source of
 * the fact the operation created, or `null` when it created none.
 */
export interface TransitionRecord {
  readonly operation: HomeOperation;
  readonly propertyId: string;
  readonly versionRead: number | null;
  readonly propertyStatus: { readonly from: PropertyStatus | null; readonly to: PropertyStatus };
  readonly facts: readonly FactTransition[];
  readonly sourceType: SourceType | null;
  readonly actor: ProvenanceActor;
}

/** The result of an operation: the next state for `saveProperty` and the transition record. */
export interface OperationResult<S = PropertyState> {
  readonly state: S;
  readonly transition: TransitionRecord;
}

/**
 * How a source asserts a new fact (D4): the provenance fields a caller supplies. `status` defaults
 * to the source's usual initial status (`initialStatuses(sourceType)[0]`); the actor is the
 * operation's, and the supersession link is the operation's to set.
 */
export interface FactAssertion {
  readonly sourceType: SourceType;
  readonly sourceReference?: string | null;
  readonly observedAt: Date;
  readonly confidence?: number | null;
  readonly status?: FactStatus;
}

// freezing ---------------------------------------------------------------------------------------

/** Freezes plain objects and arrays, recursively; a `Date` is left as it is. */
export function freezeDeep<T>(value: T): T {
  if (typeof value !== 'object' || value === null || value instanceof Date) return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const item of Object.values(value)) freezeDeep(item);
  return value;
}

// checks -----------------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A loaded aggregate, or a `TypeError` naming the field. */
export function assertAggregate(value: unknown, operation: HomeOperation): PropertyAggregate {
  if (!isRecord(value) || !isRecord(value.property)) {
    throw new TypeError(`${operation}: aggregate must be a loaded PropertyAggregate`);
  }
  const root = value.property;
  if (!isUuid(root.id) || typeof root.version !== 'number' || !isPropertyStatus(root.status)) {
    throw new TypeError(`${operation}: aggregate.property must hold an id, a version and a status`);
  }
  for (const field of ['systems', 'equipment', 'identifiers', 'facts', 'disputes'] as const) {
    if (!Array.isArray(value[field])) {
      throw new TypeError(`${operation}: aggregate.${field} must be an array`);
    }
  }
  return value as unknown as PropertyAggregate;
}

/** Invariant 7 (D14): every operation but `createProperty` refuses an `ARCHIVED` property first. */
export function refuseArchived(aggregate: PropertyAggregate): void {
  if (aggregate.property.status === 'ARCHIVED') throw new AppError(HOME_PROPERTY_ARCHIVED);
}

/**
 * The first rule the actor breaks for `operation`, or `undefined`: an ADR-0012 violation or
 * `anonymous` (`provenanceActorViolation` against `registry`), or a `system` actor whose registry
 * key `allowed` does not hold (D15). `allowed` defaults to the operation's own list.
 */
export function operationActorViolation(
  operation: HomeOperation,
  actor: unknown,
  registry: SystemActorRegistry = SYSTEM_ACTORS,
  allowed: readonly string[] = OPERATION_SYSTEM_ACTORS[operation],
): string | undefined {
  const violation = provenanceActorViolation(actor, registry);
  if (violation !== undefined) return violation;
  const { type, id } = actor as ProvenanceActor;
  if (type !== 'system') return undefined;
  const entry = registry.entries.find((item) => item.actor_id.toLowerCase() === id);
  return entry !== undefined && allowed.includes(entry.key) ? undefined : 'ACTOR_SYSTEM_NOT_LISTED';
}

/**
 * The actor step of D9's check order. When the operation records a fact with a confirming source,
 * a non-`user` actor is `HOME_FACT_CONFIRMATION_ACTOR_INVALID` first (D4: a confirmation is never
 * attributed to a `system` or `anonymous` actor); then any `operationActorViolation` is
 * `HOME_ACTOR_INVALID`. Returns the actor as a frozen `{ type, id }`.
 */
export function checkActor(
  operation: HomeOperation,
  actor: unknown,
  options: OperationOptions | undefined,
  sourceType?: unknown,
): ProvenanceActor {
  if (
    isSourceType(sourceType) &&
    CONFIRMING_SOURCES.includes(sourceType) &&
    !(isRecord(actor) && typeof actor.type === 'string' && isConfirmationActorType(actor.type))
  ) {
    throw new AppError(HOME_FACT_CONFIRMATION_ACTOR_INVALID);
  }
  if (operationActorViolation(operation, actor, options?.registry) !== undefined) {
    throw new AppError(HOME_ACTOR_INVALID);
  }
  const { type, id } = actor as ProvenanceActor;
  return Object.freeze({ type, id });
}

/**
 * The source type of the assertion the operation reads, as given, unchecked: `input.assertion`, or
 * `input.successor.assertion` for `supersedeFact` (`holder: 'successor'`). Fixed by the operation,
 * never by the input's shape, so a stray key cannot move the confirmation-actor check elsewhere.
 */
export function assertionSource(input: unknown, holder: 'input' | 'successor' = 'input'): unknown {
  if (!isRecord(input)) return undefined;
  const source = holder === 'successor' ? input.successor : input;
  return isRecord(source) && isRecord(source.assertion) ? source.assertion.sourceType : undefined;
}

/** A fact lifecycle refusal: `HOME_FACT_TRANSITION_INVALID` naming the fact status and operation. */
export function factTransitionInvalid(
  currentStatus: FactStatus,
  operation: HomeOperation,
): AppError {
  return new AppError(HOME_FACT_TRANSITION_INVALID, {
    details: { current_status: currentStatus, operation },
  });
}

export function assertUuid(value: unknown, operation: HomeOperation, field: string): string {
  if (!isUuid(value)) throw new TypeError(`${operation}: ${field} must be a lowercase uuid`);
  return value;
}

export function assertRecord(
  value: unknown,
  operation: HomeOperation,
  field: string,
): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${operation}: ${field} must be an object`);
  return value;
}

export function assertDate(value: unknown, operation: HomeOperation, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError(`${operation}: ${field} must be a valid Date`);
  }
  return value;
}

/** A fact id not yet used by any fact of the aggregate, or a `TypeError`. */
export function assertNewFactId(
  aggregate: PropertyAggregate,
  value: unknown,
  operation: HomeOperation,
  field: string,
): string {
  const id = assertUuid(value, operation, field);
  if (aggregate.facts.some((fact) => fact.id === id)) {
    throw new TypeError(`${operation}: ${field} is already a fact of the property`);
  }
  return id;
}

/** A well-formed subject, or a `TypeError`; whether it exists is `assertSubjectExists`. */
export function assertSubject(
  value: unknown,
  operation: HomeOperation,
  field: string,
): FactSubject {
  if (!isFactSubject(value, isUuid)) {
    throw new TypeError(`${operation}: ${field} must be a property, system or equipment subject`);
  }
  if (value.type === 'property') return Object.freeze({ type: 'property' });
  if (value.type === 'system') return Object.freeze({ type: 'system', systemId: value.systemId });
  return Object.freeze({ type: 'equipment', equipmentId: value.equipmentId });
}

/** `HOME_SUBJECT_NOT_FOUND` when the system or equipment item is not part of the aggregate. */
export function assertSubjectExists(aggregate: PropertyAggregate, subject: FactSubject): void {
  if (
    subject.type === 'system' &&
    !aggregate.systems.some((item) => item.id === subject.systemId)
  ) {
    throw new AppError(HOME_SUBJECT_NOT_FOUND);
  }
  if (
    subject.type === 'equipment' &&
    !aggregate.equipment.some((item) => item.id === subject.equipmentId)
  ) {
    throw new AppError(HOME_SUBJECT_NOT_FOUND);
  }
}

export function assertAttribute(value: unknown, operation: HomeOperation, field: string): string {
  if (!isAttribute(value))
    throw new TypeError(`${operation}: ${field} must be a dotted snake-case key`);
  return value;
}

export function assertFactValue(
  attribute: string,
  value: unknown,
  operation: HomeOperation,
  field: string,
): FactValue {
  if (!isFactValueFor(attribute, value)) {
    throw new TypeError(`${operation}: ${field} must be a JSON scalar fact value (D6)`);
  }
  return value;
}

/** True when two subjects name the same property, system or equipment item. */
export function sameSubject(a: FactSubject, b: FactSubject): boolean {
  if (a.type === 'property' || b.type === 'property') return a.type === b.type;
  if (a.type === 'system') return b.type === 'system' && a.systemId === b.systemId;
  return b.type === 'equipment' && a.equipmentId === b.equipmentId;
}

/** The current fact (D5: not `SUPERSEDED`, so `DISPUTED` counts) for a subject and attribute. */
export function currentFact(
  aggregate: PropertyAggregate,
  subject: FactSubject,
  attribute: string,
): Fact | undefined {
  return aggregate.facts.find(
    (fact) =>
      isCurrentStatus(fact.status) &&
      fact.attribute === attribute &&
      sameSubject(fact.subject, subject),
  );
}

/** The stored fact, or `HOME_FACT_NOT_FOUND`. */
export function storedFact(
  aggregate: PropertyAggregate,
  factId: unknown,
  operation: HomeOperation,
  field: string,
): Fact {
  const id = assertUuid(factId, operation, field);
  const fact = aggregate.facts.find((item) => item.id === id);
  if (fact === undefined) throw new AppError(HOME_FACT_NOT_FOUND);
  return fact;
}

/** A dispute reason key or `null` (D6), or a `TypeError`; never free text. */
export function reasonCodeOf(value: unknown, operation: HomeOperation): string | null {
  const reasonCode = value ?? null;
  if (!isReasonCode(reasonCode)) {
    throw new TypeError(`${operation}: input.reasonCode must be null or a snake-case key`);
  }
  return reasonCode;
}

/** A `TypeError` for an identifier attribute: identification is `identifyEquipment`'s (D8). */
export function refuseIdentifierAttribute(attribute: string, operation: HomeOperation): void {
  if (identifierTypeOf(attribute) !== undefined) {
    throw new TypeError(
      `${operation}: an identifier fact is recorded or superseded through identifyEquipment`,
    );
  }
}

/**
 * The provenance of a new fact (D4): the assertion's shape (a `TypeError` naming the field), a
 * confirming source only from a `user` actor (`HOME_FACT_CONFIRMATION_ACTOR_INVALID`; `checkActor`
 * applies it first, this is its second check on the provenance actually built), then a status the
 * source may assert at creation, else `HOME_FACT_SOURCE_INVALID`.
 */
export function provenanceOf(
  assertion: unknown,
  actor: ProvenanceActor,
  supersedesFactId: string | null,
  operation: HomeOperation,
  field: string,
): ProvenanceInput {
  const v = assertRecord(assertion, operation, field);
  if (!isSourceType(v.sourceType)) {
    throw new TypeError(
      `${operation}: ${field}.sourceType must be a Constitution section 8 source`,
    );
  }
  if (CONFIRMING_SOURCES.includes(v.sourceType) && !isConfirmationActorType(actor.type)) {
    throw new AppError(HOME_FACT_CONFIRMATION_ACTOR_INVALID);
  }
  const sourceReference = v.sourceReference ?? null;
  if (!isSourceReference(sourceReference)) {
    throw new TypeError(`${operation}: ${field}.sourceReference must be null or <kind>:<uuid>`);
  }
  const observedAt = assertDate(v.observedAt, operation, `${field}.observedAt`);
  const confidence = v.confidence ?? null;
  if (!isConfidence(confidence)) {
    throw new TypeError(`${operation}: ${field}.confidence must be null or a number from 0 to 1`);
  }
  if (v.status !== undefined && !isFactStatus(v.status)) {
    throw new TypeError(`${operation}: ${field}.status must be a section 5 fact status`);
  }
  const status = v.status ?? initialStatuses(v.sourceType)[0];
  if (status === undefined || !isInitialStatus(v.sourceType, status)) {
    throw new AppError(HOME_FACT_SOURCE_INVALID);
  }
  return Object.freeze({
    sourceType: v.sourceType,
    sourceReference,
    observedAt,
    confidence,
    status,
    createdBy: actor,
    supersedesFactId,
  });
}

/** A new fact at the status its provenance asserts (D4). */
export function newFact(
  id: string,
  subject: FactSubject,
  attribute: string,
  value: FactValue,
  provenance: ProvenanceInput,
): FactInput {
  return Object.freeze({ id, subject, attribute, value, status: provenance.status, provenance });
}

// categories (D8) --------------------------------------------------------------------------------

/**
 * The system's category as a reader shows it: the value of its current `category` fact, or the
 * category as first recorded when no current fact holds a string (D8).
 */
export function systemCategoryOf(aggregate: PropertyAggregate, systemId: string): string {
  const system = aggregate.systems.find((item) => item.id === systemId);
  if (system === undefined) throw new AppError(HOME_SUBJECT_NOT_FOUND);
  const fact = currentFact(aggregate, { type: 'system', systemId }, CATEGORY_ATTRIBUTE);
  return typeof fact?.value === 'string' ? fact.value : system.categoryKey;
}

/**
 * D8: an equipment category belongs to its system's category, except the catch-all `other`,
 * allowed under every system; else `HOME_EQUIPMENT_CATEGORY_MISMATCH`.
 */
export function assertEquipmentCategoryFits(
  aggregate: PropertyAggregate,
  systemId: string,
  equipmentCategory: string,
): void {
  if (equipmentCategory === 'other') return;
  const entry = EQUIPMENT_CATEGORIES.find((item) => item.key === equipmentCategory);
  if (entry?.systemCategory !== systemCategoryOf(aggregate, systemId)) {
    throw new AppError(HOME_EQUIPMENT_CATEGORY_MISMATCH);
  }
}

/**
 * A `category` fact of a system holds a D4 system category and one of an item an equipment category
 * that fits the item's system (D8); a malformed key is a `TypeError`. Other subjects and attributes
 * pass.
 */
export function checkCategoryValue(
  aggregate: PropertyAggregate,
  subject: FactSubject,
  attribute: string,
  value: FactValue,
  operation: HomeOperation,
  field: string,
): void {
  if (attribute !== CATEGORY_ATTRIBUTE) return;
  if (subject.type === 'system' && !isSystemCategory(value)) {
    throw new TypeError(`${operation}: ${field} must be a D4 system category`);
  }
  if (subject.type === 'equipment') {
    if (!isEquipmentCategory(value)) {
      throw new TypeError(`${operation}: ${field} must be a D4 equipment category`);
    }
    const item = aggregate.equipment.find((candidate) => candidate.id === subject.equipmentId);
    if (item === undefined) throw new AppError(HOME_SUBJECT_NOT_FOUND);
    assertEquipmentCategoryFits(aggregate, item.systemId, value);
  }
}

// state ------------------------------------------------------------------------------------------

/** A stored fact as a `FactInput` of the next state, with `status` replaced when given. */
function factInputOf(fact: Fact, status: FactStatus = fact.status): FactInput {
  const p = fact.provenance;
  return {
    id: fact.id,
    subject: fact.subject,
    attribute: fact.attribute,
    value: fact.value,
    status,
    provenance: {
      sourceType: p.sourceType,
      sourceReference: p.sourceReference,
      observedAt: p.observedAt,
      confidence: p.confidence,
      status: p.status,
      createdBy: p.createdBy,
      supersedesFactId: p.supersedesFactId,
    },
  };
}

/** What an operation changes in the loaded aggregate; everything else is carried over unchanged. */
export interface StateChange {
  readonly status?: PropertyStatus;
  readonly address?: PropertyState['address'];
  readonly systems?: PropertyState['systems'];
  readonly equipment?: PropertyState['equipment'];
  readonly identifiers?: readonly EquipmentIdentifierInput[];
  /** Stored facts whose lifecycle status changes, by id. */
  readonly statuses?: ReadonlyMap<string, FactStatus>;
  readonly facts?: readonly FactInput[];
  readonly disputes?: readonly FactDisputeInput[];
}

/**
 * The next state: the loaded aggregate as caller-owned inputs (server-set fields dropped), at the
 * version read, with `change` applied (new children appended). Deeply frozen.
 */
export function nextState(aggregate: PropertyAggregate, change: StateChange): PropertyState {
  const { property, address } = aggregate;
  return freezeDeep({
    property: {
      id: property.id,
      version: property.version,
      status: change.status ?? property.status,
      householdId: property.householdId,
    },
    address:
      change.address !== undefined
        ? change.address
        : address === null
          ? null
          : {
              line1: address.line1,
              line2: address.line2,
              city: address.city,
              regionCode: address.regionCode,
              postalCode: address.postalCode,
              countryCode: address.countryCode,
            },
    systems: [
      ...aggregate.systems.map((item) => ({ id: item.id, categoryKey: item.categoryKey })),
      ...(change.systems ?? []),
    ],
    equipment: [
      ...aggregate.equipment.map((item) => ({
        id: item.id,
        systemId: item.systemId,
        categoryKey: item.categoryKey,
      })),
      ...(change.equipment ?? []),
    ],
    identifiers: [
      ...aggregate.identifiers.map((item) => ({
        factId: item.factId,
        equipmentId: item.equipmentId,
        identifierType: item.identifierType,
        value: item.value,
      })),
      ...(change.identifiers ?? []),
    ],
    facts: [
      ...aggregate.facts.map((fact) => factInputOf(fact, change.statuses?.get(fact.id))),
      ...(change.facts ?? []),
    ],
    disputes: [
      ...aggregate.disputes.map((item) => ({
        factId: item.factId,
        disputedBy: item.disputedBy,
        disputedAt: item.disputedAt,
        reasonCode: item.reasonCode,
      })),
      ...(change.disputes ?? []),
    ],
  });
}

/** The transition record of an operation on a loaded aggregate (D9). */
export function transitionOf(
  operation: HomeOperation,
  aggregate: PropertyAggregate,
  actor: ProvenanceActor,
  fields: {
    readonly to?: PropertyStatus;
    readonly facts?: readonly FactTransition[];
    readonly sourceType?: SourceType | null;
  } = {},
): TransitionRecord {
  return freezeDeep({
    operation,
    propertyId: aggregate.property.id,
    versionRead: aggregate.property.version,
    propertyStatus: { from: aggregate.property.status, to: fields.to ?? aggregate.property.status },
    facts: [...(fields.facts ?? [])],
    sourceType: fields.sourceType ?? null,
    actor,
  });
}
