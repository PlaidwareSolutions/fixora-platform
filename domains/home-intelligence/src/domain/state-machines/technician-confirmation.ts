import type { Fact, PropertyAggregate } from '../aggregates/property.js';
import {
  type FactSubject,
  type IdentifierType,
  identifierAttribute,
  isFactValueFor,
  isIdentifierValue,
} from '../value-objects/fact.js';
import { confirmationRank } from '../value-objects/provenance.js';
import { currentFact } from './operation-support.js';

/**
 * The supersession rule of a technician-confirmed equipment fact (FIX-SVC-008 plan D-7, D-8;
 * OD-W7-22 option A: "a technician-confirmed fact supersedes reported, template and inferred facts,
 * never another technician-confirmed fact without a person"). Pure and synchronous: it reads a
 * loaded aggregate and says, per attribute, what the consumer does; it writes nothing, computes
 * nothing from the values (OD-W7-08) and compares them exactly as stored. A value never reaches an
 * error or the returned reason.
 */

/** The fact attribute of the part's make (D-7): a plain fact; model and serial are identifiers. */
export const MANUFACTURER_ATTRIBUTE = 'manufacturer';

/** The three attributes a part can confirm, in the order the consumer writes them. */
export const TECHNICIAN_ATTRIBUTES = Object.freeze([
  MANUFACTURER_ATTRIBUTE,
  identifierAttribute('model'),
  identifierAttribute('serial'),
] as const);

export type TechnicianAttribute = (typeof TECHNICIAN_ATTRIBUTES)[number];

/** The identifier type of an identifier attribute, `undefined` for the make. */
export function technicianIdentifierType(
  attribute: TechnicianAttribute,
): IdentifierType | undefined {
  if (attribute === 'identifier.model') return 'model';
  if (attribute === 'identifier.serial') return 'serial';
  return undefined;
}

/** What a part states, as recorded by Service Execution; `null` for a field it left empty. */
export interface TechnicianStatedValues {
  readonly manufacturer: string | null;
  readonly modelNumber: string | null;
  readonly serialNumber: string | null;
}

/** A person-path reason of one attribute (D-10; review MINOR-1). */
export type AttributePersonReason =
  'CONFIRMED_FACT_DIFFERS' | 'VALUE_NOT_STORABLE' | 'CORRECTION_IDENTIFIER_CLEARED';

export type AttributeAction =
  /** No current fact: a new `TECHNICIAN_CONFIRMED` fact. */
  | { readonly kind: 'create'; readonly attribute: TechnicianAttribute; readonly value: string }
  /** A current fact the technician supersedes with a confirmation (`confirmFact`). */
  | {
      readonly kind: 'confirm';
      readonly attribute: TechnicianAttribute;
      readonly factId: string;
      readonly value: string;
    }
  /** Already confirmed with this value (`factId` holds it): nothing to write. */
  | {
      readonly kind: 'unchanged';
      readonly attribute: TechnicianAttribute;
      readonly factId: string;
    }
  /** A person must act; nothing is written for this attribute. */
  | {
      readonly kind: 'person';
      readonly attribute: TechnicianAttribute;
      readonly reason: AttributePersonReason;
    };

function stated(values: TechnicianStatedValues, attribute: TechnicianAttribute): string | null {
  if (attribute === 'identifier.model') return values.modelNumber;
  if (attribute === 'identifier.serial') return values.serialNumber;
  return values.manufacturer;
}

function storable(attribute: TechnicianAttribute, value: string): boolean {
  return technicianIdentifierType(attribute) === undefined
    ? isFactValueFor(attribute, value) && /\S/.test(value)
    : isIdentifierValue(value);
}

/**
 * The correction chain of the part (D-8; reviews MINOR-2 and MAJOR-A): the facts its predecessors
 * on the same work order hold (`factIds`, written or found unchanged), and what makes one of them
 * the chain's OWN: written for this work order (`sourceReference`, `work_order:<id>`) by this
 * technician (`technicianUserId`). Only a fact the chain wrote lends the correction exception and
 * the cleared-value check; a fact merely found unchanged (another job's technician confirmation, a
 * human review) never does. `NO_CHAIN` for a part that corrects nothing.
 */
export interface CorrectionChain {
  readonly factIds: ReadonlySet<string>;
  readonly sourceReference: string | null;
  readonly technicianUserId: string | null;
}

export const NO_CHAIN: CorrectionChain = Object.freeze({
  factIds: Object.freeze(new Set<string>()),
  sourceReference: null,
  technicianUserId: null,
});

/** True when `fact` is one the chain holds AND wrote: this work order's, by this technician. */
function chainWrote(chain: CorrectionChain, fact: Fact): boolean {
  const { provenance } = fact;
  return (
    chain.factIds.has(fact.id) &&
    chain.sourceReference !== null &&
    provenance.sourceReference === chain.sourceReference &&
    provenance.sourceType === 'TECHNICIAN_CONFIRMED' &&
    provenance.createdBy.type === 'user' &&
    provenance.createdBy.id === chain.technicianUserId
  );
}

/**
 * Per attribute, in `TECHNICIAN_ATTRIBUTES` order. An attribute the part left empty is not listed,
 * unless its current fact is one the chain wrote (`chainWrote`): that is a person's
 * (`CORRECTION_IDENTIFIER_CLEARED`, review MINOR-1). For a stated value:
 *
 * - a value Home cannot store (an identifier over 128 characters or not plain text) is a person's;
 * - no current fact: `create`;
 * - a current fact asserted at rank 0 (`REPORTED`, `INFERRED`, `EXPECTED_TEMPLATE`, also while
 *   `DISPUTED`): `confirm`, with the stated value (a correction when it differs);
 * - a current fact asserted `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED`: the same value is
 *   `unchanged`; another value is a person's (`CONFIRMED_FACT_DIFFERS`), except when the current
 *   fact is one this part's chain wrote (`chainWrote`: the producer's own correction, Service
 *   Execution invariant 6), which the part supersedes.
 *
 * `equipmentId` must be an item of the aggregate (the caller checked; otherwise a `TypeError`).
 */
export function planTechnicianConfirmation(
  aggregate: PropertyAggregate,
  equipmentId: string,
  values: TechnicianStatedValues,
  chain: CorrectionChain,
): readonly AttributeAction[] {
  if (!aggregate.equipment.some((item) => item.id === equipmentId)) {
    throw new TypeError('planTechnicianConfirmation: the equipment is not an item of the property');
  }
  const subject: FactSubject = { type: 'equipment', equipmentId };
  const actions: AttributeAction[] = [];
  for (const attribute of TECHNICIAN_ATTRIBUTES) {
    const value = stated(values, attribute);
    if (value === null) {
      // review MINOR-1: a correction that leaves out a value its predecessor's chain holds would
      // leave the old fact current; nothing is unrecorded without a person
      const held = currentFact(aggregate, subject, attribute);
      if (held !== undefined && chainWrote(chain, held)) {
        actions.push({ kind: 'person', attribute, reason: 'CORRECTION_IDENTIFIER_CLEARED' });
      }
      continue;
    }
    if (!storable(attribute, value)) {
      actions.push({ kind: 'person', attribute, reason: 'VALUE_NOT_STORABLE' });
      continue;
    }
    const current = currentFact(aggregate, subject, attribute);
    if (current === undefined) {
      actions.push({ kind: 'create', attribute, value });
      continue;
    }
    if (confirmationRank(current.provenance.status) === 0) {
      actions.push({ kind: 'confirm', attribute, factId: current.id, value });
      continue;
    }
    // a confirmed fact: only one this work order's chain WROTE may be corrected (reviews MINOR-2,
    // MAJOR-A); another job's confirmation or a human review found unchanged needs a person
    const currentValue =
      technicianIdentifierType(attribute) === undefined
        ? current.value
        : aggregate.identifiers.find((item) => item.factId === current.id)?.value;
    if (currentValue === value) {
      actions.push({ kind: 'unchanged', attribute, factId: current.id });
    } else if (chainWrote(chain, current) && current.status !== 'DISPUTED') {
      // lead ruling, third review pass (MINOR-1, fail closed): a fact someone disputed is never
      // corrected without a person, even the chain's own
      actions.push({ kind: 'confirm', attribute, factId: current.id, value });
    } else {
      actions.push({ kind: 'person', attribute, reason: 'CONFIRMED_FACT_DIFFERS' });
    }
  }
  return Object.freeze(actions.map((action) => Object.freeze(action)));
}
