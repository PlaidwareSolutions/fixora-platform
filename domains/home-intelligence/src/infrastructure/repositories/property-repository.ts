import {
  type QueryRow,
  type Transaction,
  MAX_VERSION,
  jsonParam,
  versionedUpdate,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import type {
  CategorisedFact,
  Equipment,
  EquipmentIdentifier,
  EquipmentIdentifierInput,
  EquipmentInput,
  Fact,
  FactInput,
  FactScope,
  NewProperty,
  Property,
  PropertyAddress,
  PropertyAggregate,
  PropertyRepository,
  PropertyState,
  PropertyStatus,
  PropertySystem,
  PropertySystemInput,
  ProvenanceInput,
} from '../../domain/aggregates/property.js';
import { isPropertyStatus } from '../../domain/aggregates/property.js';
import { HOME_PROPERTY_NOT_FOUND } from '../../domain/errors/home-errors.js';
import { type AddressValue, toAddressValue } from '../../domain/value-objects/address.js';
import {
  type ProvenanceActor,
  type ProvenanceActorType,
  provenanceActorViolation,
} from '../../domain/value-objects/actor.js';
import { isEquipmentCategory, isSystemCategory } from '../../domain/value-objects/categories.js';
import {
  CATEGORY_ATTRIBUTE,
  type FactSubject,
  type FactValue,
  type IdentifierType,
  type SubjectType,
  identifierAttribute,
  identifierTypeOf,
  isAttribute,
  isFactSubject,
  isFactValueFor,
  isIdentifierType,
  isIdentifierValue,
} from '../../domain/value-objects/fact.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type FactStatus,
  type SourceType,
  factCategory,
  isConfidence,
  isFactStatus,
  isSourceReference,
  isSourceType,
} from '../../domain/value-objects/provenance.js';
import { assertTransaction, assertUuid, translateWriteFailure, write } from './sql.js';

/**
 * The Property repository (FIX-HOME-001 decisions D9 to D11) over the `home` tables of migration
 * `0008`. See `PropertyRepository`. Server-set columns (`recorded_at`, `created_at`, `updated_at`,
 * `status_changed_at`, `seq`) are written by PostgreSQL and never compared on save.
 */

// rows ------------------------------------------------------------------------------------------

interface PropertyRow extends QueryRow {
  readonly id: string;
  readonly household_id: string | null;
  readonly status: PropertyStatus;
  readonly status_changed_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface AddressRow extends QueryRow {
  readonly line1: string;
  readonly line2: string | null;
  readonly city: string;
  readonly region_code: string;
  readonly postal_code: string;
  readonly country_code: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface SystemRow extends QueryRow {
  readonly id: string;
  readonly property_id: string;
  readonly category_key: string;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface EquipmentRow extends SystemRow {
  readonly system_id: string;
}

export interface FactRow extends QueryRow {
  readonly id: string;
  readonly property_id: string;
  readonly subject_type: SubjectType;
  readonly system_id: string | null;
  readonly equipment_id: string | null;
  readonly attribute: string;
  readonly value: FactValue;
  readonly status: FactStatus;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly source_type: SourceType;
  readonly source_reference: string | null;
  readonly observed_at: Date;
  readonly recorded_at: Date;
  /** `numeric` arrives as its decimal text. */
  readonly confidence: string | null;
  readonly provenance_status: FactStatus;
  readonly created_by_type: ProvenanceActorType;
  readonly created_by_id: string;
  readonly supersedes_fact_id: string | null;
}

interface IdentifierRow extends QueryRow {
  readonly fact_id: string;
  readonly property_id: string;
  readonly equipment_id: string;
  readonly identifier_type: IdentifierType;
  readonly value: string;
  readonly created_at: Date;
}

// statements ------------------------------------------------------------------------------------

const PROPERTY_COLUMNS =
  'id, household_id, status, status_changed_at, version, created_at, updated_at';
const ADDRESS_COLUMNS =
  'line1, line2, city, region_code, postal_code, country_code, created_at, updated_at';
const FACT_COLUMNS = `f.id, f.property_id, f.subject_type, f.system_id, f.equipment_id, f.attribute,
  f.value, f.status, f.created_at, f.updated_at, p.source_type, p.source_reference, p.observed_at,
  p.recorded_at, p.confidence::text AS confidence, p.status AS provenance_status,
  p.created_by_type, p.created_by_id, p.supersedes_fact_id`;
const FACTS_FROM = `FROM home.facts f JOIN home.fact_provenance p
  ON p.fact_id = f.id AND p.property_id = f.property_id WHERE f.property_id = $1`;

export const INSERT_PROPERTY_SQL =
  'INSERT INTO home.properties (id, household_id, status) VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3) RETURNING id';
export const SELECT_PROPERTY_SQL = `SELECT ${PROPERTY_COLUMNS} FROM home.properties WHERE id = $1`;
export const SELECT_ADDRESS_SQL = `SELECT ${ADDRESS_COLUMNS} FROM home.property_addresses WHERE property_id = $1`;
export const SELECT_SYSTEMS_SQL =
  'SELECT id, property_id, category_key, created_at, updated_at FROM home.property_systems WHERE property_id = $1 ORDER BY created_at, id';
export const SELECT_EQUIPMENT_SQL =
  'SELECT id, property_id, system_id, category_key, created_at, updated_at FROM home.equipment WHERE property_id = $1 ORDER BY created_at, id';
export const SELECT_FACTS_SQL = `SELECT ${FACT_COLUMNS} ${FACTS_FROM} ORDER BY p.seq`;
export const SELECT_CURRENT_FACTS_SQL = `SELECT ${FACT_COLUMNS} ${FACTS_FROM} AND f.status <> 'SUPERSEDED' ORDER BY p.seq`;
export const SELECT_IDENTIFIERS_SQL = `SELECT i.fact_id, i.property_id, i.equipment_id, i.identifier_type, i.value, i.created_at
  FROM home.equipment_identifiers i JOIN home.fact_provenance p ON p.fact_id = i.fact_id
  WHERE i.property_id = $1 ORDER BY p.seq`;
// In SET, `status` is the stored value, so status_changed_at moves only when the status changes.
export const UPDATE_PROPERTY_SQL = `UPDATE home.properties SET status = $2,
  status_changed_at = CASE WHEN status = $2 THEN status_changed_at ELSE now() END,
  updated_at = now(), version = version + 1 WHERE id = $1 AND version = $3 RETURNING version`;
export const SELECT_PROPERTY_VERSION_SQL = 'SELECT version FROM home.properties WHERE id = $1';
export const UPSERT_ADDRESS_SQL = `INSERT INTO home.property_addresses
  (property_id, line1, line2, city, region_code, postal_code, country_code)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (property_id) DO UPDATE SET line1 = EXCLUDED.line1, line2 = EXCLUDED.line2,
    city = EXCLUDED.city, region_code = EXCLUDED.region_code, postal_code = EXCLUDED.postal_code,
    country_code = EXCLUDED.country_code, updated_at = now()`;
export const INSERT_SYSTEM_SQL =
  'INSERT INTO home.property_systems (id, property_id, category_key) VALUES ($1, $2, $3)';
export const INSERT_EQUIPMENT_SQL =
  'INSERT INTO home.equipment (id, property_id, system_id, category_key) VALUES ($1, $2, $3, $4)';
export const INSERT_PROVENANCE_SQL = `INSERT INTO home.fact_provenance (fact_id, property_id,
  source_type, source_reference, observed_at, recorded_at, confidence, status, created_by_type,
  created_by_id, supersedes_fact_id) VALUES ($1, $2, $3, $4, $5, now(), $6::numeric, $7, $8, $9, $10)`;
export const INSERT_FACT_SQL = `INSERT INTO home.facts (id, property_id, subject_type, system_id,
  equipment_id, attribute, value, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`;
export const INSERT_IDENTIFIER_SQL = `INSERT INTO home.equipment_identifiers (fact_id, property_id,
  equipment_id, identifier_type, value) VALUES ($1, $2, $3, $4, $5)`;
export const UPDATE_FACT_STATUS_SQL =
  'UPDATE home.facts SET status = $3, updated_at = now() WHERE id = $1 AND property_id = $2';

// mapping ---------------------------------------------------------------------------------------

function toProperty(row: PropertyRow): Property {
  return Object.freeze({
    id: row.id,
    householdId: row.household_id,
    status: row.status,
    statusChangedAt: row.status_changed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toAddress(row: AddressRow): PropertyAddress {
  return Object.freeze({
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    regionCode: row.region_code,
    postalCode: row.postal_code,
    countryCode: row.country_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toSystem(row: SystemRow): PropertySystem {
  return Object.freeze({
    id: row.id,
    propertyId: row.property_id,
    categoryKey: row.category_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toEquipment(row: EquipmentRow): Equipment {
  return Object.freeze({
    id: row.id,
    propertyId: row.property_id,
    systemId: row.system_id,
    categoryKey: row.category_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toIdentifier(row: IdentifierRow): EquipmentIdentifier {
  return Object.freeze({
    factId: row.fact_id,
    propertyId: row.property_id,
    equipmentId: row.equipment_id,
    identifierType: row.identifier_type,
    value: row.value,
    createdAt: row.created_at,
  });
}

function toSubject(row: FactRow): FactSubject {
  switch (row.subject_type) {
    case 'property':
      return Object.freeze({ type: 'property' });
    case 'system':
      return Object.freeze({ type: 'system', systemId: row.system_id ?? '' });
    case 'equipment':
      return Object.freeze({ type: 'equipment', equipmentId: row.equipment_id ?? '' });
  }
}

/** A stored fact and its provenance row as the domain type; exported for the mapping unit test. */
export function toFact(row: FactRow): Fact {
  return Object.freeze({
    id: row.id,
    propertyId: row.property_id,
    subject: toSubject(row),
    attribute: row.attribute,
    value: row.value,
    status: row.status,
    provenance: Object.freeze({
      sourceType: row.source_type,
      sourceReference: row.source_reference,
      observedAt: row.observed_at,
      recordedAt: row.recorded_at,
      // the decimal text PostgreSQL stored, read back as the number the source supplied (D11)
      confidence: row.confidence === null ? null : Number(row.confidence),
      status: row.provenance_status,
      createdBy: Object.freeze({ type: row.created_by_type, id: row.created_by_id }),
      supersedesFactId: row.supersedes_fact_id,
    }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

/** The fact with its D5 category, read from its immutable provenance row. */
export function categorise(fact: Fact): CategorisedFact {
  return Object.freeze({
    ...fact,
    category: factCategory(fact.provenance.sourceType, fact.provenance.status),
  });
}

/** A confidence bound as the number's shortest decimal text, so `numeric` stores it unrounded. */
export function confidenceParam(confidence: number | null): string | null {
  return confidence === null ? null : String(confidence);
}

function subjectColumns(subject: FactSubject): [SubjectType, string | null, string | null] {
  switch (subject.type) {
    case 'property':
      return ['property', null, null];
    case 'system':
      return ['system', subject.systemId, null];
    case 'equipment':
      return ['equipment', null, subject.equipmentId];
  }
}

// input checks: TypeErrors naming the field and the rule, never the value ----------------------

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function assertArray(value: unknown, operation: string, field: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${operation}: ${field} must be an array`);
  return value;
}

function assertRecord(
  value: unknown,
  operation: string,
  field: string,
): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw new TypeError(`${operation}: ${field} must be an object`);
  return value;
}

function assertUnique(ids: readonly string[], operation: string, field: string): void {
  if (new Set(ids).size !== ids.length) {
    throw new TypeError(`${operation}: ${field} holds the same id twice`);
  }
}

function checkSystem(value: unknown, operation: string, field: string): PropertySystemInput {
  const v = assertRecord(value, operation, field);
  const id = assertUuid(v.id, operation, `${field}.id`);
  if (!isSystemCategory(v.categoryKey)) {
    throw new TypeError(`${operation}: ${field}.categoryKey must be a D4 system category`);
  }
  return Object.freeze({ id, categoryKey: v.categoryKey });
}

function checkEquipment(value: unknown, operation: string, field: string): EquipmentInput {
  const v = assertRecord(value, operation, field);
  const id = assertUuid(v.id, operation, `${field}.id`);
  const systemId = assertUuid(v.systemId, operation, `${field}.systemId`);
  if (!isEquipmentCategory(v.categoryKey)) {
    throw new TypeError(`${operation}: ${field}.categoryKey must be a D4 equipment category`);
  }
  return Object.freeze({ id, systemId, categoryKey: v.categoryKey });
}

function checkIdentifier(
  value: unknown,
  operation: string,
  field: string,
): EquipmentIdentifierInput {
  const v = assertRecord(value, operation, field);
  const factId = assertUuid(v.factId, operation, `${field}.factId`);
  const equipmentId = assertUuid(v.equipmentId, operation, `${field}.equipmentId`);
  if (!isIdentifierType(v.identifierType)) {
    throw new TypeError(`${operation}: ${field}.identifierType must be model or serial`);
  }
  if (!isIdentifierValue(v.value)) {
    throw new TypeError(
      `${operation}: ${field}.value must be 1 to 128 characters, not blank, well-formed, with no control character`,
    );
  }
  return Object.freeze({ factId, equipmentId, identifierType: v.identifierType, value: v.value });
}

function checkProvenance(
  value: unknown,
  operation: string,
  field: string,
  registry: SystemActorRegistry,
): ProvenanceInput {
  const v = assertRecord(value, operation, field);
  if (!isSourceType(v.sourceType)) {
    throw new TypeError(
      `${operation}: ${field}.sourceType must be a Constitution section 8 source`,
    );
  }
  if (!isSourceReference(v.sourceReference)) {
    throw new TypeError(
      `${operation}: ${field}.sourceReference must be null or document:<uuid> or template:<uuid>`,
    );
  }
  if (!isValidDate(v.observedAt)) {
    throw new TypeError(`${operation}: ${field}.observedAt must be a valid Date`);
  }
  if (!isConfidence(v.confidence)) {
    throw new TypeError(`${operation}: ${field}.confidence must be null or a number from 0 to 1`);
  }
  if (!isFactStatus(v.status)) {
    throw new TypeError(`${operation}: ${field}.status must be a section 5 fact status`);
  }
  const violation = provenanceActorViolation(v.createdBy, registry);
  if (violation !== undefined) {
    throw new TypeError(`${operation}: ${field}.createdBy is refused (${violation})`);
  }
  const actor = v.createdBy as ProvenanceActor;
  const supersedes = v.supersedesFactId;
  if (supersedes !== null && !isUuid(supersedes)) {
    throw new TypeError(`${operation}: ${field}.supersedesFactId must be null or a lowercase uuid`);
  }
  return Object.freeze({
    sourceType: v.sourceType,
    sourceReference: v.sourceReference,
    observedAt: v.observedAt,
    confidence: v.confidence,
    status: v.status,
    createdBy: Object.freeze({ type: actor.type, id: actor.id }),
    supersedesFactId: supersedes,
  });
}

function checkFact(
  value: unknown,
  operation: string,
  field: string,
  registry: SystemActorRegistry,
): FactInput {
  const v = assertRecord(value, operation, field);
  const id = assertUuid(v.id, operation, `${field}.id`);
  if (!isFactSubject(v.subject, isUuid)) {
    throw new TypeError(
      `${operation}: ${field}.subject must be the property, a system or an equipment item by uuid`,
    );
  }
  if (!isAttribute(v.attribute)) {
    throw new TypeError(`${operation}: ${field}.attribute must be a dotted snake-case key`);
  }
  if (!isFactValueFor(v.attribute, v.value)) {
    throw new TypeError(
      `${operation}: ${field}.value must be a JSON scalar (null exactly for an identifier attribute)`,
    );
  }
  if (identifierTypeOf(v.attribute) !== undefined && v.subject.type !== 'equipment') {
    throw new TypeError(`${operation}: ${field} is an identifier fact of a non-equipment subject`);
  }
  if (!isFactStatus(v.status)) {
    throw new TypeError(`${operation}: ${field}.status must be a section 5 fact status`);
  }
  const provenance = checkProvenance(v.provenance, operation, `${field}.provenance`, registry);
  if (provenance.supersedesFactId === id) {
    throw new TypeError(`${operation}: ${field} supersedes itself`);
  }
  const subject: FactSubject =
    v.subject.type === 'property'
      ? Object.freeze({ type: 'property' })
      : v.subject.type === 'system'
        ? Object.freeze({ type: 'system', systemId: v.subject.systemId })
        : Object.freeze({ type: 'equipment', equipmentId: v.subject.equipmentId });
  return Object.freeze({
    id,
    subject,
    attribute: v.attribute,
    value: v.value,
    status: v.status,
    provenance,
  });
}

interface CheckedState {
  readonly id: string;
  readonly version: number;
  readonly status: PropertyStatus;
  readonly householdId: string | null | undefined;
  readonly address: AddressValue | null;
  readonly systems: readonly PropertySystemInput[];
  readonly equipment: readonly EquipmentInput[];
  readonly identifiers: readonly EquipmentIdentifierInput[];
  readonly facts: readonly FactInput[];
}

function checkState(
  value: unknown,
  operation: string,
  registry: SystemActorRegistry,
): CheckedState {
  const v = assertRecord(value, operation, 'next');
  const root = assertRecord(v.property, operation, 'next.property');
  const id = assertUuid(root.id, operation, 'next.property.id');
  const version = root.version;
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > MAX_VERSION
  ) {
    throw new TypeError(`${operation}: next.property.version must be an integer from 1`);
  }
  if (!isPropertyStatus(root.status)) {
    throw new TypeError(`${operation}: next.property.status must be DRAFT, ACTIVE or ARCHIVED`);
  }
  const householdId = root.householdId;
  if (householdId !== undefined && householdId !== null && !isUuid(householdId)) {
    throw new TypeError(`${operation}: next.property.householdId must be a lowercase uuid`);
  }
  if (v.address === undefined) {
    throw new TypeError(`${operation}: next.address must be an address or null`);
  }
  const address = v.address === null ? null : toAddressValue(v.address, operation);
  const systems = assertArray(v.systems, operation, 'next.systems').map((item, index) =>
    checkSystem(item, operation, `next.systems[${String(index)}]`),
  );
  const equipment = assertArray(v.equipment, operation, 'next.equipment').map((item, index) =>
    checkEquipment(item, operation, `next.equipment[${String(index)}]`),
  );
  const identifiers = assertArray(v.identifiers, operation, 'next.identifiers').map((item, index) =>
    checkIdentifier(item, operation, `next.identifiers[${String(index)}]`),
  );
  const facts = assertArray(v.facts, operation, 'next.facts').map((item, index) =>
    checkFact(item, operation, `next.facts[${String(index)}]`, registry),
  );
  assertUnique(
    systems.map((item) => item.id),
    operation,
    'next.systems',
  );
  assertUnique(
    equipment.map((item) => item.id),
    operation,
    'next.equipment',
  );
  assertUnique(
    identifiers.map((item) => item.factId),
    operation,
    'next.identifiers',
  );
  assertUnique(
    facts.map((item) => item.id),
    operation,
    'next.facts',
  );
  return {
    id,
    version,
    status: root.status,
    householdId,
    address,
    systems,
    equipment,
    identifiers,
    facts,
  };
}

// comparison of a stored child with the caller's next state (caller-owned fields only) ---------

function sameAddress(a: AddressValue, b: AddressValue): boolean {
  return (
    a.line1 === b.line1 &&
    a.line2 === b.line2 &&
    a.city === b.city &&
    a.regionCode === b.regionCode &&
    a.postalCode === b.postalCode &&
    a.countryCode === b.countryCode
  );
}

function sameSubject(a: FactSubject, b: FactSubject): boolean {
  const [typeA, systemA, equipmentA] = subjectColumns(a);
  const [typeB, systemB, equipmentB] = subjectColumns(b);
  return typeA === typeB && systemA === systemB && equipmentA === equipmentB;
}

/** The first caller-owned field, other than `status`, in which `next` differs from `stored`. */
function changedFactField(stored: Fact, next: FactInput): string | undefined {
  if (!sameSubject(stored.subject, next.subject)) return 'subject';
  if (stored.attribute !== next.attribute) return 'attribute';
  if (stored.value !== next.value) return 'value';
  const a = stored.provenance;
  const b = next.provenance;
  if (a.sourceType !== b.sourceType) return 'provenance.sourceType';
  if (a.sourceReference !== b.sourceReference) return 'provenance.sourceReference';
  if (a.observedAt.getTime() !== b.observedAt.getTime()) return 'provenance.observedAt';
  if (a.confidence !== b.confidence) return 'provenance.confidence';
  if (a.status !== b.status) return 'provenance.status';
  if (a.createdBy.type !== b.createdBy.type || a.createdBy.id !== b.createdBy.id) {
    return 'provenance.createdBy';
  }
  if (a.supersedesFactId !== b.supersedesFactId) return 'provenance.supersedesFactId';
  return undefined;
}

/** New facts ordered so a fact another new fact supersedes is inserted first (the self-reference). */
function insertionOrder(facts: readonly FactInput[], operation: string): readonly FactInput[] {
  const pending = new Map(facts.map((fact) => [fact.id, fact]));
  const ordered: FactInput[] = [];
  while (pending.size > 0) {
    const ready = [...pending.values()].filter(
      (fact) =>
        fact.provenance.supersedesFactId === null || !pending.has(fact.provenance.supersedesFactId),
    );
    if (ready.length === 0) throw new TypeError(`${operation}: new facts supersede in a cycle`);
    for (const fact of ready) {
      ordered.push(fact);
      pending.delete(fact.id);
    }
  }
  return ordered;
}

interface ChildChanges {
  readonly address: AddressValue | undefined;
  readonly systems: readonly PropertySystemInput[];
  readonly equipment: readonly EquipmentInput[];
  readonly facts: readonly FactInput[];
  readonly identifiers: readonly EquipmentIdentifierInput[];
  readonly statuses: readonly { readonly id: string; readonly status: FactStatus }[];
}

/**
 * The difference between the stored aggregate and the caller's next state (D9), or a `TypeError`
 * for any change the repository does not write: a stored child removed or altered, a stored fact
 * changed in anything but its status, a new system or item without its origin `category` fact, an
 * identifier that does not match its fact, or an identifier fact without its identifier.
 */
function diff(stored: PropertyAggregate, next: CheckedState, operation: string): ChildChanges {
  if (next.householdId !== undefined && next.householdId !== stored.property.householdId) {
    throw new TypeError(`${operation}: next.property.householdId differs from the stored one`);
  }
  if (stored.address !== null && next.address === null) {
    throw new TypeError(`${operation}: next.address removes the stored address`);
  }
  const address =
    next.address !== null && (stored.address === null || !sameAddress(stored.address, next.address))
      ? next.address
      : undefined;

  const nextSystems = new Map(next.systems.map((item) => [item.id, item]));
  for (const system of stored.systems) {
    const candidate = nextSystems.get(system.id);
    if (candidate === undefined) {
      throw new TypeError(`${operation}: next.systems removes a stored system`);
    }
    if (candidate.categoryKey !== system.categoryKey) {
      throw new TypeError(
        `${operation}: next.systems changes a stored categoryKey; a correction is a superseding category fact`,
      );
    }
  }
  const storedSystemIds = new Set(stored.systems.map((item) => item.id));
  const systems = next.systems.filter((item) => !storedSystemIds.has(item.id));

  const nextEquipment = new Map(next.equipment.map((item) => [item.id, item]));
  for (const item of stored.equipment) {
    const candidate = nextEquipment.get(item.id);
    if (candidate === undefined) {
      throw new TypeError(`${operation}: next.equipment removes a stored equipment item`);
    }
    if (candidate.categoryKey !== item.categoryKey || candidate.systemId !== item.systemId) {
      throw new TypeError(`${operation}: next.equipment changes a stored categoryKey or systemId`);
    }
  }
  const storedEquipmentIds = new Set(stored.equipment.map((item) => item.id));
  const equipment = next.equipment.filter((item) => !storedEquipmentIds.has(item.id));

  const nextFacts = new Map(next.facts.map((fact) => [fact.id, fact]));
  const statuses: { id: string; status: FactStatus }[] = [];
  for (const fact of stored.facts) {
    const candidate = nextFacts.get(fact.id);
    if (candidate === undefined) {
      throw new TypeError(`${operation}: next.facts removes a stored fact`);
    }
    const changed = changedFactField(fact, candidate);
    if (changed !== undefined) {
      throw new TypeError(
        `${operation}: next.facts changes the stored ${changed} of a fact; a correction is a new fact that supersedes`,
      );
    }
    if (candidate.status !== fact.status) statuses.push({ id: fact.id, status: candidate.status });
  }
  const storedFactIds = new Set(stored.facts.map((fact) => fact.id));
  const facts = next.facts.filter((fact) => !storedFactIds.has(fact.id));

  const nextIdentifiers = new Map(next.identifiers.map((item) => [item.factId, item]));
  for (const identifier of stored.identifiers) {
    const candidate = nextIdentifiers.get(identifier.factId);
    if (
      candidate?.equipmentId !== identifier.equipmentId ||
      candidate.identifierType !== identifier.identifierType ||
      candidate.value !== identifier.value
    ) {
      throw new TypeError(
        `${operation}: next.identifiers removes or changes a stored identifier; a correction is a new fact that supersedes`,
      );
    }
  }
  const storedIdentifierIds = new Set(stored.identifiers.map((item) => item.factId));
  const identifiers = next.identifiers.filter((item) => !storedIdentifierIds.has(item.factId));

  // origin facts (D6): each new system and item arrives with a new category fact naming its key
  const hasOrigin = (matches: (subject: FactSubject) => boolean, categoryKey: string): boolean =>
    facts.some(
      (fact) =>
        matches(fact.subject) &&
        fact.attribute === CATEGORY_ATTRIBUTE &&
        fact.value === categoryKey,
    );
  for (const system of systems) {
    const ofSystem = (subject: FactSubject) =>
      subject.type === 'system' && subject.systemId === system.id;
    if (!hasOrigin(ofSystem, system.categoryKey)) {
      throw new TypeError(
        `${operation}: a new system needs its origin category fact, with the categoryKey as value`,
      );
    }
  }
  for (const item of equipment) {
    const ofItem = (subject: FactSubject) =>
      subject.type === 'equipment' && subject.equipmentId === item.id;
    if (!hasOrigin(ofItem, item.categoryKey)) {
      throw new TypeError(
        `${operation}: a new equipment item needs its origin category fact, with the categoryKey as value`,
      );
    }
  }

  // identifiers (D7): one per new identifier fact, matching the fact's attribute and item
  const newFacts = new Map(facts.map((fact) => [fact.id, fact]));
  for (const identifier of identifiers) {
    const fact = newFacts.get(identifier.factId);
    if (
      fact?.subject.type !== 'equipment' ||
      fact.subject.equipmentId !== identifier.equipmentId ||
      fact.attribute !== identifierAttribute(identifier.identifierType)
    ) {
      throw new TypeError(
        `${operation}: a new identifier must belong to a new identifier fact of the same item, its identifierType matching the fact's attribute`,
      );
    }
  }
  const identified = new Set(identifiers.map((item) => item.factId));
  for (const fact of facts) {
    if (identifierTypeOf(fact.attribute) !== undefined && !identified.has(fact.id)) {
      throw new TypeError(`${operation}: a new identifier fact needs its identifier`);
    }
  }

  return {
    address,
    systems,
    equipment,
    facts: insertionOrder(facts, operation),
    identifiers,
    statuses,
  };
}

// reads -----------------------------------------------------------------------------------------

async function readAggregate(
  tx: Transaction,
  propertyId: string,
): Promise<PropertyAggregate | undefined> {
  const property = (await tx.query<PropertyRow>(SELECT_PROPERTY_SQL, [propertyId])).rows[0];
  if (property === undefined) return undefined;
  const address = (await tx.query<AddressRow>(SELECT_ADDRESS_SQL, [propertyId])).rows[0];
  const systems = await tx.query<SystemRow>(SELECT_SYSTEMS_SQL, [propertyId]);
  const equipment = await tx.query<EquipmentRow>(SELECT_EQUIPMENT_SQL, [propertyId]);
  const identifiers = await tx.query<IdentifierRow>(SELECT_IDENTIFIERS_SQL, [propertyId]);
  const facts = await tx.query<FactRow>(SELECT_FACTS_SQL, [propertyId]);
  return Object.freeze({
    property: toProperty(property),
    address: address === undefined ? null : toAddress(address),
    systems: Object.freeze(systems.rows.map(toSystem)),
    equipment: Object.freeze(equipment.rows.map(toEquipment)),
    identifiers: Object.freeze(identifiers.rows.map(toIdentifier)),
    facts: Object.freeze(facts.rows.map(toFact)),
  });
}

async function mustRead(tx: Transaction, propertyId: string): Promise<PropertyAggregate> {
  const aggregate = await readAggregate(tx, propertyId);
  if (aggregate === undefined) throw new AppError(HOME_PROPERTY_NOT_FOUND);
  return aggregate;
}

// writes ----------------------------------------------------------------------------------------

async function writeAddress(tx: Transaction, propertyId: string, address: AddressValue) {
  await write(tx, UPSERT_ADDRESS_SQL, [
    propertyId,
    address.line1,
    address.line2,
    address.city,
    address.regionCode,
    address.postalCode,
    address.countryCode,
  ]);
}

async function writeChanges(
  tx: Transaction,
  propertyId: string,
  changes: ChildChanges,
): Promise<void> {
  if (changes.address !== undefined) await writeAddress(tx, propertyId, changes.address);
  for (const system of changes.systems) {
    await write(tx, INSERT_SYSTEM_SQL, [system.id, propertyId, system.categoryKey]);
  }
  for (const item of changes.equipment) {
    await write(tx, INSERT_EQUIPMENT_SQL, [item.id, propertyId, item.systemId, item.categoryKey]);
  }
  for (const fact of changes.facts) {
    const p = fact.provenance;
    await write(tx, INSERT_PROVENANCE_SQL, [
      fact.id,
      propertyId,
      p.sourceType,
      p.sourceReference,
      p.observedAt,
      confidenceParam(p.confidence),
      p.status,
      p.createdBy.type,
      p.createdBy.id,
      p.supersedesFactId,
    ]);
    const [subjectType, systemId, equipmentId] = subjectColumns(fact.subject);
    await write(tx, INSERT_FACT_SQL, [
      fact.id,
      propertyId,
      subjectType,
      systemId,
      equipmentId,
      fact.attribute,
      fact.value === null ? null : jsonParam(fact.value),
      fact.status,
    ]);
  }
  for (const identifier of changes.identifiers) {
    await write(tx, INSERT_IDENTIFIER_SQL, [
      identifier.factId,
      propertyId,
      identifier.equipmentId,
      identifier.identifierType,
      identifier.value,
    ]);
  }
  for (const change of changes.statuses) {
    await write(tx, UPDATE_FACT_STATUS_SQL, [change.id, propertyId, change.status]);
  }
}

// the repository --------------------------------------------------------------------------------

export interface PropertyRepositoryOptions {
  /**
   * The system-actor registry provenance actors are checked against (ADR-0012 R4). Production uses
   * the default; a test that needs a registered `system` actor passes its own.
   */
  readonly systemActors?: SystemActorRegistry;
}

export function createPropertyRepository(
  options: PropertyRepositoryOptions = {},
): PropertyRepository {
  const registry = options.systemActors ?? SYSTEM_ACTORS;
  return Object.freeze({
    async createProperty(tx: Transaction, input: NewProperty): Promise<PropertyAggregate> {
      const operation = 'createProperty';
      assertTransaction(tx, operation);
      const v = assertRecord(input, operation, 'input');
      const id = v.id === undefined ? null : assertUuid(v.id, operation, 'input.id');
      const householdId = assertUuid(v.householdId, operation, 'input.householdId');
      if (!isPropertyStatus(v.status)) {
        throw new TypeError(`${operation}: input.status must be DRAFT, ACTIVE or ARCHIVED`);
      }
      const address =
        v.address === undefined || v.address === null ? null : toAddressValue(v.address, operation);
      const inserted = await write<{ id: string }>(tx, INSERT_PROPERTY_SQL, [
        id,
        householdId,
        v.status,
      ]);
      const propertyId = inserted.rows[0]?.id;
      if (propertyId === undefined) throw new Error(`${operation}: the insert returned no id`);
      if (address !== null) await writeAddress(tx, propertyId, address);
      return mustRead(tx, propertyId);
    },

    async loadProperty(
      tx: Transaction,
      propertyId: string,
    ): Promise<PropertyAggregate | undefined> {
      const operation = 'loadProperty';
      assertTransaction(tx, operation);
      assertUuid(propertyId, operation, 'propertyId');
      return readAggregate(tx, propertyId);
    },

    async saveProperty(tx: Transaction, next: PropertyState): Promise<PropertyAggregate> {
      const operation = 'saveProperty';
      assertTransaction(tx, operation);
      const state = checkState(next, operation, registry);
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: { sql: UPDATE_PROPERTY_SQL, params: [state.id, state.status, state.version] },
          current: { sql: SELECT_PROPERTY_VERSION_SQL, params: [state.id] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found') throw new AppError(HOME_PROPERTY_NOT_FOUND);
      if (outcome.outcome === 'not-applied') {
        throw new Error(
          `${operation}: the update has no condition besides the version, yet did not apply`,
        );
      }
      // the version update holds the row lock: the children read here are the committed ones
      const stored = await mustRead(tx, state.id);
      await writeChanges(tx, state.id, diff(stored, state, operation));
      return mustRead(tx, state.id);
    },

    async listFacts(
      tx: Transaction,
      propertyId: string,
      options: { readonly scope: FactScope },
    ): Promise<readonly CategorisedFact[]> {
      const operation = 'listFacts';
      assertTransaction(tx, operation);
      assertUuid(propertyId, operation, 'propertyId');
      const scope: unknown = isRecord(options) ? options.scope : undefined;
      if (scope !== 'current' && scope !== 'all') {
        throw new TypeError(`${operation}: options.scope must be current or all`);
      }
      const sql = scope === 'current' ? SELECT_CURRENT_FACTS_SQL : SELECT_FACTS_SQL;
      const rows = await tx.query<FactRow>(sql, [propertyId]);
      return Object.freeze(rows.rows.map((row) => categorise(toFact(row))));
    },
  });
}

/** The repository over the real system-actor registry. Domain-private: not exported from contracts. */
export const propertyRepository: PropertyRepository = createPropertyRepository();
