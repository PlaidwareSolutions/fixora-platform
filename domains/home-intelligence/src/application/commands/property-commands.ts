import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  activateProperty as activatePropertyOperation,
  archiveProperty as archivePropertyOperation,
  createProperty as createPropertyOperation,
  updatePropertyAddress as updatePropertyAddressOperation,
} from '../../domain/state-machines/property-operations.js';
import { type AddressValue, addressViolation } from '../../domain/value-objects/address.js';
import type { PropertyResponse } from '../queries/dto.js';
import { toPropertyResponse } from '../queries/mapping.js';
import {
  type CommandResult,
  type CommandRuntime,
  type PropertyCommandInput,
  type UserActor,
  appendEvent,
  assertLockedZip,
  assertUserActor,
  audit,
  lockAddressZip,
  observe,
  propertyGeography,
  provenanceActor,
  readBody,
  readId,
  recordPropertyMarket,
  requestInvalid,
  rootSummary,
  runOnProperty,
} from './command-support.js';
import { propertyCreatedEvent, propertyUpdatedEvent } from './home-events.js';
import { declareHomePermission } from './permission.js';

/**
 * The Property lifecycle commands (FIX-HOME-002 decisions D2, D6, D8 and D9): `CreateProperty`,
 * `UpdatePropertyAddress`, `ActivateProperty` and `ArchiveProperty`, each over its FIX-HOME-003
 * operation. A property is created `DRAFT`; the address command never activates it (D8: the
 * amended section 5 moves `DRAFT -> ACTIVE` only through `ActivateProperty`). No address line
 * reaches an error, a log line, an audit summary or an event. FIX-HOME-004 D1: `CreateProperty`
 * appends `PROPERTY_CREATED`; the other three append `PROPERTY_UPDATED` naming what changed.
 */

export const PROPERTY_CREATE = declareHomePermission({
  key: 'property.create',
  resourceType: 'household',
  description: 'Create a property for a household (CreateProperty; ADR-0011 "Property creation").',
});

export const PROPERTY_UPDATE = declareHomePermission({
  key: 'property.update',
  resourceType: 'property',
  description:
    "Edit a property's details: its address, its systems and corrections of its facts (UpdatePropertyAddress, AddPropertySystem, SupersedePropertyFact).",
});

export const PROPERTY_ACTIVATE = declareHomePermission({
  key: 'property.activate',
  resourceType: 'property',
  description: 'Activate a draft property once it has an address (ActivateProperty).',
});

export const PROPERTY_ARCHIVE = declareHomePermission({
  key: 'property.archive',
  resourceType: 'property',
  description: 'Archive a property; nothing is deleted (ArchiveProperty).',
});

const ADDRESS_FIELDS = [
  'line1',
  'line2',
  'city',
  'region_code',
  'postal_code',
  'country_code',
] as const;

const ADDRESS_FIELD_OF: Readonly<Record<string, string>> = Object.freeze({
  line1: 'address.line1',
  line2: 'address.line2',
  city: 'address.city',
  regionCode: 'address.region_code',
  postalCode: 'address.postal_code',
  countryCode: 'address.country_code',
});

/**
 * The request address (snake case, closed) as the FIX-HOME-001 D3 address value, or
 * `HOME_REQUEST_INVALID` naming the field that breaks the format, never its value.
 */
export function readAddress(value: unknown): AddressValue {
  if (!isRecord(value) || Array.isArray(value)) throw requestInvalid(['address']);
  if (Object.keys(value).some((key) => !(ADDRESS_FIELDS as readonly string[]).includes(key))) {
    throw requestInvalid(['address']);
  }
  const candidate = {
    line1: value.line1,
    line2: value.line2 ?? null,
    city: value.city,
    regionCode: value.region_code,
    postalCode: value.postal_code,
    countryCode: value.country_code,
  };
  const violation = addressViolation(candidate);
  if (violation !== undefined) {
    throw requestInvalid([ADDRESS_FIELD_OF[violation] ?? 'address']);
  }
  return Object.freeze(candidate as AddressValue);
}

export interface CreatePropertyCommandInput {
  readonly actor: UserActor;
  readonly body: unknown;
}

/** The household a creation names, for the route's `access` resource (`property.create`). */
export function readCreationHousehold(body: unknown): string {
  const fields = isRecord(body) && !Array.isArray(body) ? body : {};
  return readId(fields.household_id, 'household_id');
}

export function createProperty(
  runtime: CommandRuntime,
  tx: Transaction,
  input: CreatePropertyCommandInput,
): Promise<CommandResult<PropertyResponse>> {
  return observe(runtime, { operation: 'CreateProperty' }, async () => {
    if (!isRecord(input)) throw new TypeError('CreateProperty: input must be an object');
    const actor = assertUserActor(input.actor, 'CreateProperty');
    const body = readBody(input.body, ['household_id', 'address']);
    const householdId = readId(body.household_id, 'household_id');
    const address =
      body.address === undefined || body.address === null ? null : readAddress(body.address);
    // review finding 2 (plan M2): the shared ZIP lock before any write, ordered with a coverage
    // change of that ZIP
    await lockAddressZip(runtime, tx, address);
    const result = createPropertyOperation(
      { id: runtime.newId(), householdId, address },
      provenanceActor(actor),
    );
    const created = await runtime.repository.createProperty(tx, result.state);
    const { property } = created;
    // FIX-HOME-006 D2: the market the address ZIP resolves to, or null; never a refusal
    // (OD-HOME-006-01)
    assertLockedZip('CreateProperty', address, created.address);
    await recordPropertyMarket(runtime, tx, property.id, created.address);
    const geography = await propertyGeography(runtime, tx, property.id);
    await audit(tx, {
      actor: provenanceActor(actor),
      action: 'home.property.create',
      resource: { type: 'property', id: property.id },
      after: { ...rootSummary(created), household_id: householdId },
    });
    // FIX-HOME-004 D1, D5: PROPERTY_CREATED, the last write of the transaction (ADR-0011 P-a: Customer
    // & Identity grants the household access from it)
    const eventType = await appendEvent(
      runtime,
      tx,
      propertyCreatedEvent({ saved: created, transition: result.transition, geography }),
    );
    return {
      outcome: 'created',
      aggregateId: property.id,
      data: toPropertyResponse(property, created.address, geography),
      transition: result.transition,
      marketId: geography.marketId,
      eventType,
    };
  });
}

export function updatePropertyAddress(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PropertyCommandInput,
): Promise<CommandResult<PropertyResponse>> {
  return runOnProperty(runtime, tx, input, {
    operation: 'UpdatePropertyAddress',
    action: 'home.property.address.update',
    outcome: 'changed',
    fields: ['address'],
    read: (body) => readAddress(body.address),
    run: (aggregate, address, actor) =>
      updatePropertyAddressOperation(aggregate, { address }, actor),
    // FIX-HOME-006 D2: a new address re-resolves the market; never a refusal (OD-HOME-006-01)
    resolveMarket: (address) => address,
    respond: (saved, _transition, geography) =>
      toPropertyResponse(saved.property, saved.address, geography),
    event: (saved, transition, geography) => propertyUpdatedEvent({ saved, transition, geography }),
  });
}

export function activateProperty(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PropertyCommandInput,
): Promise<CommandResult<PropertyResponse>> {
  return runOnProperty(runtime, tx, input, {
    operation: 'ActivateProperty',
    action: 'home.property.activate',
    outcome: 'changed',
    fields: [],
    read: () => undefined,
    run: (aggregate, _fields, actor) => activatePropertyOperation(aggregate, actor),
    respond: (saved, _transition, geography) =>
      toPropertyResponse(saved.property, saved.address, geography),
    event: (saved, transition, geography) => propertyUpdatedEvent({ saved, transition, geography }),
  });
}

export function archiveProperty(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PropertyCommandInput,
): Promise<CommandResult<PropertyResponse>> {
  return runOnProperty(runtime, tx, input, {
    operation: 'ArchiveProperty',
    action: 'home.property.archive',
    outcome: 'changed',
    fields: [],
    read: () => undefined,
    run: (aggregate, _fields, actor) => archivePropertyOperation(aggregate, actor),
    respond: (saved, _transition, geography) =>
      toPropertyResponse(saved.property, saved.address, geography),
    event: (saved, transition, geography) => propertyUpdatedEvent({ saved, transition, geography }),
  });
}
