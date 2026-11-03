import type { Transaction } from '@fixora/platform-database';

import type { PropertyAggregate } from '../../domain/aggregates/property.js';
import {
  disputeFact as disputeFactOperation,
  supersedeFact as supersedeFactOperation,
} from '../../domain/state-machines/fact-operations.js';
import { refuseArchived } from '../../domain/state-machines/operation-support.js';
import { isEquipmentCategory, isSystemCategory } from '../../domain/value-objects/categories.js';
import {
  CATEGORY_ATTRIBUTE,
  type FactValue,
  identifierTypeOf,
  isFactValueFor,
} from '../../domain/value-objects/fact.js';
import type { FactDisputedResponse, FactSupersededResponse } from '../queries/dto.js';
import { storedFactResponse } from '../queries/mapping.js';
import {
  type CommandResult,
  type CommandRuntime,
  type PropertyCommandInput,
  readId,
  requestInvalid,
  runOnProperty,
} from './command-support.js';
import { userAssertion } from './equipment-commands.js';
import { propertyFactDisputedEvent, propertyFactSupersededEvent } from './home-events.js';
import { declareHomePermission } from './permission.js';

/**
 * The fact commands (FIX-HOME-002 decisions D2, D6, D9 and D12): `DisputePropertyFact` and
 * `SupersedePropertyFact`, a homeowner correcting a fact with a new `USER_PROVIDED` value. Both act
 * on a stored fact of the property in the path. `ConfirmPropertyFact` is not exposed in Wave 1
 * (requirement invariant 4), and a correction can never produce a confirmed fact: its source is
 * fixed to `USER_PROVIDED`, and OD-HOME-003-03's safe default refuses superseding a confirmed fact
 * with it (`HOME_FACT_TRANSITION_INVALID`). A dispute carries no reason in Wave 1: no source names
 * a reason vocabulary (D12; follow-up HOME2-F1). A fact value never reaches an error or a log line.
 */

export const FACT_DISPUTE = declareHomePermission({
  key: 'fact.dispute',
  resourceType: 'property',
  description: "Dispute a fact of a property's Digital Twin (DisputePropertyFact).",
});

export interface FactCommandInput extends PropertyCommandInput {
  /** The path's fact id, validated here. */
  readonly factId: string;
}

export function disputePropertyFact(
  runtime: CommandRuntime,
  tx: Transaction,
  input: FactCommandInput,
): Promise<CommandResult<FactDisputedResponse>> {
  return runOnProperty(runtime, tx, input, {
    operation: 'DisputePropertyFact',
    action: 'home.fact.dispute',
    outcome: 'changed',
    fields: [],
    read: () => readId(input.factId, 'fact_id'),
    run: (aggregate, factId, actor) =>
      disputeFactOperation(
        aggregate,
        { factId, disputedAt: runtime.clock(), reasonCode: null },
        actor,
      ),
    summary: (transition) => ({
      facts: transition.facts.map((fact) => ({ fact_id: fact.factId, status: fact.to })),
    }),
    event: (saved, transition, geography) =>
      propertyFactDisputedEvent({ saved, transition, geography }),
    respond: (saved) => {
      const factId = readId(input.factId, 'fact_id');
      return Object.freeze({
        property_id: saved.property.id,
        version: saved.property.version,
        fact: storedFactResponse(saved, factId),
      });
    },
  });
}

/**
 * The input rules of a correction that depend on the stored fact (D6), checked on the loaded
 * aggregate before the operation, so none surfaces as the operation's `TypeError`. An `ARCHIVED`
 * property is refused first (`HOME_PROPERTY_ARCHIVED`), in the operation's own order. An identifier
 * fact is corrected through `IdentifyEquipment` (`fact_id`); a `category` correction holds a
 * category of its subject's kind (`value`). An unknown fact is left to the operation
 * (`HOME_FACT_NOT_FOUND`), and a category of the wrong system to it too
 * (`HOME_EQUIPMENT_CATEGORY_MISMATCH`).
 */
export function checkCorrection(
  aggregate: PropertyAggregate,
  factId: string,
  value: FactValue,
): void {
  // invariant 7 first, as every FIX-HOME-003 operation does: an ARCHIVED property answers
  // HOME_PROPERTY_ARCHIVED whatever the correction (review R1)
  refuseArchived(aggregate);
  const target = aggregate.facts.find((fact) => fact.id === factId);
  if (target === undefined) return;
  if (identifierTypeOf(target.attribute) !== undefined) throw requestInvalid(['fact_id']);
  if (target.attribute !== CATEGORY_ATTRIBUTE) return;
  if (target.subject.type === 'system' && !isSystemCategory(value)) {
    throw requestInvalid(['value']);
  }
  if (target.subject.type === 'equipment' && !isEquipmentCategory(value)) {
    throw requestInvalid(['value']);
  }
}

/** The corrected value: a JSON scalar of the FIX-HOME-001 D6 rules (an identifier never). */
function readValue(value: unknown): FactValue {
  if (value === null || !isFactValueFor(CATEGORY_ATTRIBUTE, value)) throw requestInvalid(['value']);
  return value;
}

export function supersedePropertyFact(
  runtime: CommandRuntime,
  tx: Transaction,
  input: FactCommandInput,
): Promise<CommandResult<FactSupersededResponse>> {
  const successorId = runtime.newId();
  return runOnProperty(runtime, tx, input, {
    operation: 'SupersedePropertyFact',
    action: 'home.fact.supersede',
    outcome: 'created',
    fields: ['value'],
    read: (body) => ({ factId: readId(input.factId, 'fact_id'), value: readValue(body.value) }),
    run: (aggregate, fields, actor) => {
      checkCorrection(aggregate, fields.factId, fields.value);
      return supersedeFactOperation(
        aggregate,
        {
          factId: fields.factId,
          successor: {
            factId: successorId,
            value: fields.value,
            assertion: userAssertion(runtime.clock()),
          },
        },
        actor,
      );
    },
    summary: (transition) => ({
      facts: transition.facts.map((fact) => ({ fact_id: fact.factId, status: fact.to })),
    }),
    event: (saved, transition, geography) =>
      propertyFactSupersededEvent({ saved, transition, geography }),
    respond: (saved) =>
      Object.freeze({
        property_id: saved.property.id,
        version: saved.property.version,
        superseded_fact_id: readId(input.factId, 'fact_id'),
        fact: storedFactResponse(saved, successorId),
      }),
  });
}
