import { AppError } from '@fixora/platform-errors';

import type { NewProperty, PropertyAggregate } from '../aggregates/property.js';
import {
  HOME_PROPERTY_ADDRESS_REQUIRED,
  HOME_PROPERTY_TRANSITION_INVALID,
} from '../errors/home-errors.js';
import { toAddressValue } from '../value-objects/address.js';
import { isEquipmentCategory, isSystemCategory } from '../value-objects/categories.js';
import { CATEGORY_ATTRIBUTE } from '../value-objects/fact.js';
import {
  INITIAL_PROPERTY_STATUS,
  propertyTransition,
} from '../value-objects/property-lifecycle.js';
import {
  type FactAssertion,
  type OperationOptions,
  type OperationResult,
  assertAggregate,
  assertEquipmentCategoryFits,
  assertNewFactId,
  assertRecord,
  assertSubjectExists,
  assertUuid,
  assertionSource,
  checkActor,
  freezeDeep,
  newFact,
  nextState,
  provenanceOf,
  refuseArchived,
  transitionOf,
} from './operation-support.js';

/**
 * The Property lifecycle operations (FIX-HOME-003 decisions D1, D2, D9, D14, D15): pure,
 * synchronous functions over a loaded, frozen `PropertyAggregate` that return the next
 * `PropertyState` for `saveProperty` and the transition record. Check order for every operation
 * but `createProperty`: an `ARCHIVED` property (`HOME_PROPERTY_ARCHIVED`), then the actor
 * (`HOME_FACT_CONFIRMATION_ACTOR_INVALID` for a confirming source from a non-`user`, then
 * `HOME_ACTOR_INVALID`), then the input's shape (`TypeError` naming the field), then the
 * operation's own rules. On a refusal nothing is produced and the input is untouched.
 */

export interface CreatePropertyInput {
  readonly id: string;
  readonly householdId: string;
  readonly address?: unknown;
}

/**
 * A new property, always `DRAFT` (D1), with its address when given. The state is the repository's
 * `createProperty` input (no version exists yet), so the transition's `versionRead` is `null`.
 */
export function createProperty(
  input: CreatePropertyInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult<NewProperty> {
  const operation = 'createProperty';
  const checkedActor = checkActor(operation, actor, options);
  const v = assertRecord(input, operation, 'input');
  const id = assertUuid(v.id, operation, 'input.id');
  const householdId = assertUuid(v.householdId, operation, 'input.householdId');
  const address =
    v.address === undefined || v.address === null ? null : toAddressValue(v.address, operation);
  return freezeDeep({
    state: { id, householdId, status: INITIAL_PROPERTY_STATUS, address },
    transition: {
      operation,
      propertyId: id,
      versionRead: null,
      propertyStatus: { from: null, to: INITIAL_PROPERTY_STATUS },
      facts: [],
      sourceType: null,
      actor: checkedActor,
    },
  });
}

/** Sets or replaces the address of a `DRAFT` or `ACTIVE` property; the status is unchanged. */
export function updatePropertyAddress(
  aggregate: PropertyAggregate,
  input: { readonly address: unknown },
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'updatePropertyAddress';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options);
  const v = assertRecord(input, operation, 'input');
  const address = toAddressValue(v.address, operation);
  return freezeDeep({
    state: nextState(loaded, { address }),
    transition: transitionOf(operation, loaded, checkedActor),
  });
}

/**
 * `DRAFT -> ACTIVE` (D1): needs the property's address (`HOME_PROPERTY_ADDRESS_REQUIRED`); from
 * `ACTIVE` it is `HOME_PROPERTY_TRANSITION_INVALID`.
 */
export function activateProperty(
  aggregate: PropertyAggregate,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'activateProperty';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options);
  const from = loaded.property.status;
  const move = propertyTransition(from, 'ACTIVE');
  if (!move.ok || move.kind !== 'activate') {
    throw new AppError(HOME_PROPERTY_TRANSITION_INVALID, {
      details: { current_status: from, target_status: 'ACTIVE' },
    });
  }
  if (loaded.address === null) throw new AppError(HOME_PROPERTY_ADDRESS_REQUIRED);
  return freezeDeep({
    state: nextState(loaded, { status: 'ACTIVE' }),
    transition: transitionOf(operation, loaded, checkedActor, { to: 'ACTIVE' }),
  });
}

/** `DRAFT` or `ACTIVE` `-> ARCHIVED` (D2); no address needed, nothing deleted. */
export function archiveProperty(
  aggregate: PropertyAggregate,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'archiveProperty';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options);
  return freezeDeep({
    state: nextState(loaded, { status: 'ARCHIVED' }),
    transition: transitionOf(operation, loaded, checkedActor, { to: 'ARCHIVED' }),
  });
}

export interface AddPropertySystemInput {
  readonly systemId: string;
  readonly categoryKey: string;
  /** The id of the origin `category` fact (FIX-HOME-001 D6). */
  readonly categoryFactId: string;
  readonly assertion: FactAssertion;
}

/** A new system with its origin `category` fact, valued its category key (FIX-HOME-001 D6). */
export function addPropertySystem(
  aggregate: PropertyAggregate,
  input: AddPropertySystemInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'addPropertySystem';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options, assertionSource(input));
  const v = assertRecord(input, operation, 'input');
  const systemId = assertUuid(v.systemId, operation, 'input.systemId');
  if (loaded.systems.some((item) => item.id === systemId)) {
    throw new TypeError(`${operation}: input.systemId is already a system of the property`);
  }
  if (!isSystemCategory(v.categoryKey)) {
    throw new TypeError(`${operation}: input.categoryKey must be a D4 system category`);
  }
  const factId = assertNewFactId(loaded, v.categoryFactId, operation, 'input.categoryFactId');
  const provenance = provenanceOf(v.assertion, checkedActor, null, operation, 'input.assertion');
  const fact = newFact(
    factId,
    { type: 'system', systemId },
    CATEGORY_ATTRIBUTE,
    v.categoryKey,
    provenance,
  );
  return freezeDeep({
    state: nextState(loaded, {
      systems: [{ id: systemId, categoryKey: v.categoryKey }],
      facts: [fact],
    }),
    transition: transitionOf(operation, loaded, checkedActor, {
      facts: [{ factId, from: null, to: fact.status }],
      sourceType: provenance.sourceType,
    }),
  });
}

export interface AddEquipmentInput {
  readonly equipmentId: string;
  readonly systemId: string;
  readonly categoryKey: string;
  /** The id of the origin `category` fact (FIX-HOME-001 D6). */
  readonly categoryFactId: string;
  readonly assertion: FactAssertion;
}

/**
 * A new equipment item of a system of the property, with its origin `category` fact. The system
 * must exist (`HOME_SUBJECT_NOT_FOUND`) and the item's category belong to the system's category,
 * except `other` (`HOME_EQUIPMENT_CATEGORY_MISMATCH`, D8).
 */
export function addEquipment(
  aggregate: PropertyAggregate,
  input: AddEquipmentInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'addEquipment';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options, assertionSource(input));
  const v = assertRecord(input, operation, 'input');
  const equipmentId = assertUuid(v.equipmentId, operation, 'input.equipmentId');
  if (loaded.equipment.some((item) => item.id === equipmentId)) {
    throw new TypeError(`${operation}: input.equipmentId is already an item of the property`);
  }
  const systemId = assertUuid(v.systemId, operation, 'input.systemId');
  if (!isEquipmentCategory(v.categoryKey)) {
    throw new TypeError(`${operation}: input.categoryKey must be a D4 equipment category`);
  }
  const categoryKey = v.categoryKey;
  const factId = assertNewFactId(loaded, v.categoryFactId, operation, 'input.categoryFactId');
  const provenance = provenanceOf(v.assertion, checkedActor, null, operation, 'input.assertion');
  // the system exists for every category, `other` included (assertEquipmentCategoryFits skips it)
  assertSubjectExists(loaded, { type: 'system', systemId });
  assertEquipmentCategoryFits(loaded, systemId, categoryKey);
  const fact = newFact(
    factId,
    { type: 'equipment', equipmentId },
    CATEGORY_ATTRIBUTE,
    categoryKey,
    provenance,
  );
  return freezeDeep({
    state: nextState(loaded, {
      equipment: [{ id: equipmentId, systemId, categoryKey }],
      facts: [fact],
    }),
    transition: transitionOf(operation, loaded, checkedActor, {
      facts: [{ factId, from: null, to: fact.status }],
      sourceType: provenance.sourceType,
    }),
  });
}
