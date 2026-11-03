import type { Transaction } from '@fixora/platform-database';

import type { AddressValue } from '../value-objects/address.js';
import type { ProvenanceActor } from '../value-objects/actor.js';
import type { FactSubject, FactValue, IdentifierType } from '../value-objects/fact.js';
import type { FactCategory, FactStatus, SourceType } from '../value-objects/provenance.js';

/**
 * The Property aggregate (FIX-HOME-001 decision D9; Home Intelligence specification sections 3 and
 * 4): the property root with its version, its current address, its systems, their equipment, the
 * equipment identifiers and the facts with their provenance, in the `home` tables of migration
 * `0008`, and the dispute records of `0014`. One aggregate, one repository. Objects are frozen. The
 * Property and fact lifecycles are FIX-HOME-003's (`value-objects/property-lifecycle.ts`,
 * `value-objects/provenance.ts`): no repository method sets a status by name, and `saveProperty`
 * refuses any status change those tables refuse.
 */

/** Specification section 5; `properties_status_check`. */
export const PROPERTY_STATUSES = Object.freeze(['DRAFT', 'ACTIVE', 'ARCHIVED'] as const);

export type PropertyStatus = (typeof PROPERTY_STATUSES)[number];

export function isPropertyStatus(value: unknown): value is PropertyStatus {
  return typeof value === 'string' && (PROPERTY_STATUSES as readonly string[]).includes(value);
}

/** The aggregate root. Saving it increments `version`, which guards every change to its children. */
export interface Property {
  readonly id: string;
  /**
   * The Customer & Identity household id, held without a foreign key (Data Architecture section
   * 10). Required at creation; `null` once FIX-HOME-005 clears it on account deletion.
   */
  readonly householdId: string | null;
  readonly status: PropertyStatus;
  /** Server-set: when `status` last changed. */
  readonly statusChangedAt: Date;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** The current address (D3); a `DRAFT` property may have none. */
export interface PropertyAddress extends AddressValue {
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** A system of the house; `categoryKey` is the category as first recorded (D6). */
export interface PropertySystem {
  readonly id: string;
  readonly propertyId: string;
  readonly categoryKey: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** An equipment item of a system of the same property (D6). */
export interface Equipment {
  readonly id: string;
  readonly propertyId: string;
  readonly systemId: string;
  readonly categoryKey: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** A model or serial number: the typed value of one `identifier.<type>` fact (D7). Sensitive. */
export interface EquipmentIdentifier {
  readonly factId: string;
  readonly propertyId: string;
  readonly equipmentId: string;
  readonly identifierType: IdentifierType;
  readonly value: string;
  readonly createdAt: Date;
}

/** The immutable provenance of one fact (Data Architecture section 8; D1). Never updated. */
export interface ProvenanceRecord {
  readonly sourceType: SourceType;
  readonly sourceReference: string | null;
  readonly observedAt: Date;
  /** Server-set: the recording transaction's time. */
  readonly recordedAt: Date;
  /** As the source supplied it, 0..1, or `null` (D11; never interpreted, FD-03). */
  readonly confidence: number | null;
  /** The status the source asserted; the fact's current status is `Fact.status`. */
  readonly status: FactStatus;
  readonly createdBy: ProvenanceActor;
  /** The fact of the same property this one supersedes (AC-06). */
  readonly supersedesFactId: string | null;
}

/** One fact of the house: its subject, attribute, value, current status and provenance. */
export interface Fact {
  readonly id: string;
  readonly propertyId: string;
  readonly subject: FactSubject;
  readonly attribute: string;
  /** `null` exactly for `identifier.model` and `identifier.serial`, whose value is the identifier. */
  readonly value: FactValue;
  /** The current lifecycle status, the only field of a stored fact a save may change. */
  readonly status: FactStatus;
  readonly provenance: ProvenanceRecord;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** A fact with its Phase C category (D5), as `listFacts` returns it. */
export interface CategorisedFact extends Fact {
  readonly category: FactCategory;
}

/**
 * Who disputed a stored fact and when (FIX-HOME-003 D6), one per fact, never updated or deleted.
 * The fact's status is `DISPUTED` from the save that recorded it until a successor supersedes it.
 */
export interface FactDispute {
  readonly factId: string;
  readonly propertyId: string;
  readonly disputedBy: ProvenanceActor;
  readonly disputedAt: Date;
  /** A key of FIX-HOME-002's reason vocabulary, never free text, or `null`. */
  readonly reasonCode: string | null;
  /** Server-set: the recording transaction's time. */
  readonly recordedAt: Date;
}

export interface PropertyAggregate {
  readonly property: Property;
  readonly address: PropertyAddress | null;
  /** By creation time, then id. */
  readonly systems: readonly PropertySystem[];
  /** By creation time, then id. */
  readonly equipment: readonly Equipment[];
  /** In the recording order of their facts. */
  readonly identifiers: readonly EquipmentIdentifier[];
  /** In recording order (the provenance sequence). */
  readonly facts: readonly Fact[];
  /** In the recording order of their facts. */
  readonly disputes: readonly FactDispute[];
}

// What a caller supplies. Server-set fields (recordedAt, createdAt, updatedAt, statusChangedAt,
// version increments) are never part of an input, so a loaded aggregate, spread and extended, is
// a valid next state.

export interface NewProperty {
  /** Server-generated when omitted (Data Architecture section 5). */
  readonly id?: string;
  readonly householdId: string;
  /**
   * Every property is created `DRAFT` (FIX-HOME-003 D1); activation is its own transition. Any
   * other status is refused with `HOME_PROPERTY_TRANSITION_INVALID`.
   */
  readonly status?: 'DRAFT';
  readonly address?: AddressValue | null;
}

export interface ProvenanceInput {
  readonly sourceType: SourceType;
  readonly sourceReference: string | null;
  readonly observedAt: Date;
  readonly confidence: number | null;
  readonly status: FactStatus;
  readonly createdBy: ProvenanceActor;
  readonly supersedesFactId: string | null;
}

export interface FactInput {
  /** Caller-supplied: the fact's id is also its provenance row's key (D1). */
  readonly id: string;
  readonly subject: FactSubject;
  readonly attribute: string;
  readonly value: FactValue;
  readonly status: FactStatus;
  readonly provenance: ProvenanceInput;
}

export interface PropertySystemInput {
  readonly id: string;
  readonly categoryKey: string;
}

export interface EquipmentInput {
  readonly id: string;
  readonly systemId: string;
  readonly categoryKey: string;
}

export interface EquipmentIdentifierInput {
  readonly factId: string;
  readonly equipmentId: string;
  readonly identifierType: IdentifierType;
  readonly value: string;
}

/** A new dispute of a stored fact (FIX-HOME-003 D6). */
export interface FactDisputeInput {
  readonly factId: string;
  readonly disputedBy: ProvenanceActor;
  readonly disputedAt: Date;
  readonly reasonCode: string | null;
}

/** The whole next state of an aggregate, at the version the caller read. */
export interface PropertyState {
  readonly property: {
    readonly id: string;
    readonly version: number;
    readonly status: PropertyStatus;
    /** When given, must equal the stored value: a save never moves a property between households. */
    readonly householdId?: string | null;
  };
  readonly address: AddressValue | null;
  readonly systems: readonly PropertySystemInput[];
  readonly equipment: readonly EquipmentInput[];
  readonly identifiers: readonly EquipmentIdentifierInput[];
  readonly facts: readonly FactInput[];
  /**
   * The stored disputes, unchanged, and a new one for each fact this save moves to `DISPUTED`.
   * Omitted: the stored disputes and no new one (a loaded aggregate carries them).
   */
  readonly disputes?: readonly FactDisputeInput[];
}

export type FactScope = 'current' | 'all';

/** How `loadProperty` reads: `share` takes the root row `FOR SHARE` first (FIX-HOME-002 R2). */
export interface LoadOptions {
  readonly lock?: 'share';
}

/** A property with its current address and nothing else: one row of the by-ids read (FIX-HOME-002). */
export interface PropertySummary {
  readonly property: Property;
  readonly address: PropertyAddress | null;
}

/**
 * The Property repository (D9, D10). Every method takes the caller's `Transaction`, binds every
 * value, names only `home` tables and logs nothing; the `database.transaction` summary line is the
 * record. Malformed input is a `TypeError` naming the field, never the value, before any statement.
 * A refused write is `HOME_WRITE_REJECTED` with the platform error on `cause`; availability and
 * serialization errors pass through unchanged, so nothing reports success on an ambiguous commit.
 * There is no update path for a provenance row, an identifier, or a fact's value (AC-05).
 */
export interface PropertyRepository {
  /**
   * A new `DRAFT` property at version 1, with its address when given; returns the stored aggregate.
   * Any other status is `HOME_PROPERTY_TRANSITION_INVALID` before any statement (FIX-HOME-003 D1).
   */
  createProperty(tx: Transaction, input: NewProperty): Promise<PropertyAggregate>;
  /**
   * The whole aggregate, or `undefined` when no property has the id. Takes no lock by default; with
   * `lock: 'share'` it reads the root row `FOR SHARE` first, so the aggregate is one committed state
   * (a writer's `saveProperty` waits for the reader's transaction; FIX-HOME-002 review R2).
   */
  loadProperty(
    tx: Transaction,
    propertyId: string,
    options?: LoadOptions,
  ): Promise<PropertyAggregate | undefined>;
  /**
   * Saves `next` at the version the caller read. The property row is read and locked first, so a
   * stale save writes nothing and raises `VERSION_CONFLICT`, and of two saves at one version
   * exactly one commits; an unknown property is `HOME_PROPERTY_NOT_FOUND`. Under that lock, before
   * any write (FIX-HOME-003 D11): a stored `ARCHIVED` property refuses every save
   * (`HOME_PROPERTY_ARCHIVED`), and the status move must be a Property transition
   * (`HOME_PROPERTY_TRANSITION_INVALID`; `DRAFT -> ACTIVE` needs an address,
   * `HOME_PROPERTY_ADDRESS_REQUIRED`). The stored children are then read and only the difference
   * is written: the address upserted, new systems and equipment, dispute rows, stored fact
   * statuses, then new provenance rows, facts and identifiers. Removing or changing anything else
   * stored, a new system or equipment item without its origin `category` fact, or an identifier
   * that does not match its fact, is a `TypeError`; a fact status move outside the D4 table, a
   * supersession without its successor or a dispute without its record, a new fact whose source
   * may not assert its status, a confirmation by a non-`user` actor, or a successor of a fact that
   * is not stored, of another subject or attribute, or weaker than a confirmed predecessor, is the
   * FIX-HOME-003 code; each before any child write. Returns the stored aggregate, re-read in the
   * same transaction.
   */
  saveProperty(tx: Transaction, next: PropertyState): Promise<PropertyAggregate>;
  /**
   * The facts of a property with their provenance and D5 category, in recording order: `current`
   * leaves out `SUPERSEDED` facts, `all` includes them (history). Empty for an unknown property.
   */
  listFacts(
    tx: Transaction,
    propertyId: string,
    options: { readonly scope: FactScope },
  ): Promise<readonly CategorisedFact[]>;
  /**
   * The by-ids read behind the composed "my properties" list (FIX-HOME-002 decision D10; ADR-0011
   * R1): each listed property with its address, by creation time then id. An id with no property is
   * left out; duplicates count once. Primary-key lookups only. The property rows are read `FOR
   * SHARE`, so each address is the one committed with its property's version (review R2).
   */
  listProperties(
    tx: Transaction,
    propertyIds: readonly string[],
  ): Promise<readonly PropertySummary[]>;
}
