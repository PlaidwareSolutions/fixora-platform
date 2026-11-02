import { AppError } from '@fixora/platform-errors';

import type { EquipmentIdentifierInput, Fact, PropertyAggregate } from '../aggregates/property.js';
import {
  HOME_FACT_CONFIRMATION_ACTOR_INVALID,
  HOME_FACT_CURRENT_EXISTS,
  HOME_FACT_SOURCE_INVALID,
} from '../errors/home-errors.js';
import {
  type FactValue,
  type IdentifierType,
  identifierAttribute,
  identifierTypeOf,
  isIdentifierType,
  isIdentifierValue,
} from '../value-objects/fact.js';
import {
  CONFIRMING_SOURCES,
  type SourceType,
  confirmationRank,
  factStatusChange,
  isConfirmationActorType,
  supersedesWithPrecedence,
} from '../value-objects/provenance.js';
import {
  type FactAssertion,
  type OperationOptions,
  type OperationResult,
  assertAggregate,
  assertAttribute,
  assertDate,
  assertFactValue,
  assertNewFactId,
  assertRecord,
  assertSubject,
  assertSubjectExists,
  assertUuid,
  assertionSource,
  checkActor,
  checkCategoryValue,
  currentFact,
  factTransitionInvalid,
  freezeDeep,
  newFact,
  nextState,
  provenanceOf,
  reasonCodeOf,
  refuseArchived,
  refuseIdentifierAttribute,
  storedFact,
  transitionOf,
} from './operation-support.js';

/**
 * The fact lifecycle operations (FIX-HOME-003 decisions D4 to D8, D9, D15): pure, synchronous
 * functions over a loaded, frozen `PropertyAggregate`. A fact is created at the status its source
 * asserts (D4); a stored fact moves in place only to `DISPUTED` (`disputeFact`) or to `SUPERSEDED`
 * (with its successor, in `supersedeFact`, `confirmFact` and `identifyEquipment`); `SUPERSEDED` is
 * final. A confirmation is a new fact with its own provenance that supersedes the confirmed one,
 * only from a `user` actor (invariant 2). Check order as in `property-operations.ts`, except
 * `confirmFact` (D7). Values, serials, models and addresses never reach an error.
 */

export interface RecordFactInput {
  readonly factId: string;
  readonly subject: unknown;
  readonly attribute: string;
  readonly value: FactValue;
  readonly assertion: FactAssertion;
}

/**
 * A new fact for a subject and attribute that has no current fact (D5: `HOME_FACT_CURRENT_EXISTS`;
 * a correction supersedes). The subject must be the property or one of its systems or items
 * (`HOME_SUBJECT_NOT_FOUND`); the status one its source may assert (`HOME_FACT_SOURCE_INVALID`). A
 * confirming source is allowed with a `user` actor: a first reading nobody stated before (D4).
 * Identifier attributes are `identifyEquipment`'s.
 */
export function recordFact(
  aggregate: PropertyAggregate,
  input: RecordFactInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'recordFact';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options, assertionSource(input));
  const v = assertRecord(input, operation, 'input');
  const factId = assertNewFactId(loaded, v.factId, operation, 'input.factId');
  const subject = assertSubject(v.subject, operation, 'input.subject');
  const attribute = assertAttribute(v.attribute, operation, 'input.attribute');
  refuseIdentifierAttribute(attribute, operation);
  const value = assertFactValue(attribute, v.value, operation, 'input.value');
  assertSubjectExists(loaded, subject);
  const provenance = provenanceOf(v.assertion, checkedActor, null, operation, 'input.assertion');
  if (currentFact(loaded, subject, attribute) !== undefined) {
    throw new AppError(HOME_FACT_CURRENT_EXISTS);
  }
  checkCategoryValue(loaded, subject, attribute, value, operation, 'input.value');
  const fact = newFact(factId, subject, attribute, value, provenance);
  return freezeDeep({
    state: nextState(loaded, { facts: [fact] }),
    transition: transitionOf(operation, loaded, checkedActor, {
      facts: [{ factId, from: null, to: fact.status }],
      sourceType: provenance.sourceType,
    }),
  });
}

export interface DisputeFactInput {
  readonly factId: string;
  readonly disputedAt: Date;
  /** A key of FIX-HOME-002's reason vocabulary, never free text; `null` or omitted for none. */
  readonly reasonCode?: string | null;
}

/**
 * A stored fact in a live status moves to `DISPUTED` with its dispute record (D6); any other status
 * is `HOME_FACT_TRANSITION_INVALID`. The fact stays current and is resolved only by a successor:
 * `supersedeFact`, or `confirmFact`, which may re-affirm a disputed fact at its own rank (D7).
 */
export function disputeFact(
  aggregate: PropertyAggregate,
  input: DisputeFactInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'disputeFact';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options);
  const v = assertRecord(input, operation, 'input');
  const disputedAt = assertDate(v.disputedAt, operation, 'input.disputedAt');
  const reasonCode = reasonCodeOf(v.reasonCode, operation);
  const target = storedFact(loaded, v.factId, operation, 'input.factId');
  if (factStatusChange(target.status, 'DISPUTED') !== 'dispute') {
    throw factTransitionInvalid(target.status, operation);
  }
  return freezeDeep({
    state: nextState(loaded, {
      statuses: new Map([[target.id, 'DISPUTED' as const]]),
      disputes: [{ factId: target.id, disputedBy: checkedActor, disputedAt, reasonCode }],
    }),
    transition: transitionOf(operation, loaded, checkedActor, {
      facts: [{ factId: target.id, from: target.status, to: 'DISPUTED' }],
    }),
  });
}

export interface SupersedeFactInput {
  readonly factId: string;
  readonly successor: {
    readonly factId: string;
    readonly value: FactValue;
    readonly assertion: FactAssertion;
  };
}

/**
 * Replaces a current stored fact by a successor of the same subject and attribute, from a
 * non-confirming source at its D4 initial status (a confirming source is `confirmFact`'s:
 * `HOME_FACT_SOURCE_INVALID`). A fact asserted as confirmed is superseded only through
 * `confirmFact` (D8 precedence, `HOME_FACT_TRANSITION_INVALID`). A `category` correction holds a
 * category of the subject's kind (D8). The old fact becomes `SUPERSEDED` and stays readable.
 */
export function supersedeFact(
  aggregate: PropertyAggregate,
  input: SupersedeFactInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'supersedeFact';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options, assertionSource(input, 'successor'));
  const v = assertRecord(input, operation, 'input');
  const successor = assertRecord(v.successor, operation, 'input.successor');
  const successorId = assertNewFactId(
    loaded,
    successor.factId,
    operation,
    'input.successor.factId',
  );
  const target = storedFact(loaded, v.factId, operation, 'input.factId');
  refuseIdentifierAttribute(target.attribute, operation);
  const value = assertFactValue(
    target.attribute,
    successor.value,
    operation,
    'input.successor.value',
  );
  if (factStatusChange(target.status, 'SUPERSEDED') !== 'supersede') {
    throw factTransitionInvalid(target.status, operation);
  }
  const provenance = provenanceOf(
    successor.assertion,
    checkedActor,
    target.id,
    operation,
    'input.successor.assertion',
  );
  if (CONFIRMING_SOURCES.includes(provenance.sourceType)) {
    throw new AppError(HOME_FACT_SOURCE_INVALID);
  }
  if (!supersedesWithPrecedence(target.provenance.status, provenance.status)) {
    throw factTransitionInvalid(target.status, operation);
  }
  checkCategoryValue(
    loaded,
    target.subject,
    target.attribute,
    value,
    operation,
    'input.successor.value',
  );
  const fact = newFact(successorId, target.subject, target.attribute, value, provenance);
  return freezeDeep({
    state: nextState(loaded, {
      statuses: new Map([[target.id, 'SUPERSEDED' as const]]),
      facts: [fact],
    }),
    transition: transitionOf(operation, loaded, checkedActor, {
      facts: [
        { factId: target.id, from: target.status, to: 'SUPERSEDED' },
        { factId: successorId, from: null, to: fact.status },
      ],
      sourceType: provenance.sourceType,
    }),
  });
}

export interface ConfirmFactInput {
  readonly factId: string;
  readonly successorId: string;
  readonly sourceType: SourceType;
  readonly observedAt: Date;
  readonly sourceReference?: string | null;
  readonly confidence?: number | null;
  /**
   * A corrected value, when the reviewer or technician finds the stored one wrong (D7); for an
   * identifier fact, the corrected identifier. Omitted: the confirmed fact's value is copied.
   */
  readonly value?: FactValue;
}

/** The identifier row of a stored identifier fact. */
function identifierOf(aggregate: PropertyAggregate, fact: Fact) {
  return aggregate.identifiers.find((item) => item.factId === fact.id);
}

/**
 * Confirms a current stored fact (D7): a successor with the same subject and attribute, the
 * confirming `sourceType` (`HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED`, else
 * `HOME_FACT_SOURCE_INVALID`) as source and status, the caller as actor, superseding the confirmed
 * fact. The value (an identifier fact's identifier) is copied unless a corrected one is given.
 * **Check order, fixed:** (1) the actor is a `user`, else `HOME_FACT_CONFIRMATION_ACTOR_INVALID`,
 * for `anonymous` and every `system` actor, registered or not, with no registry read; (2) the
 * property is not `ARCHIVED`; (3) the user actor's shape (`HOME_ACTOR_INVALID`); (4) the source, the
 * target and the rank rule: the successor ranks above the target's asserted status, or equals it
 * with a corrected value or when the target is `DISPUTED` (a re-affirmation that resolves the
 * dispute, D5), else `HOME_FACT_TRANSITION_INVALID`. No confidence is read (FD-03).
 */
export function confirmFact(
  aggregate: PropertyAggregate,
  input: ConfirmFactInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'confirmFact';
  const actorType =
    typeof actor === 'object' && actor !== null ? (actor as { type?: unknown }).type : undefined;
  if (typeof actorType !== 'string' || !isConfirmationActorType(actorType)) {
    throw new AppError(HOME_FACT_CONFIRMATION_ACTOR_INVALID);
  }
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options);
  const v = assertRecord(input, operation, 'input');
  const successorId = assertNewFactId(loaded, v.successorId, operation, 'input.successorId');
  const target = storedFact(loaded, v.factId, operation, 'input.factId');
  const provenance = provenanceOf(
    {
      sourceType: v.sourceType,
      sourceReference: v.sourceReference,
      observedAt: v.observedAt,
      confidence: v.confidence,
    },
    checkedActor,
    target.id,
    operation,
    'input',
  );
  if (!CONFIRMING_SOURCES.includes(provenance.sourceType)) {
    throw new AppError(HOME_FACT_SOURCE_INVALID);
  }
  if (factStatusChange(target.status, 'SUPERSEDED') !== 'supersede') {
    throw factTransitionInvalid(target.status, operation);
  }

  const identifierType = identifierTypeOf(target.attribute);
  const stored = identifierType === undefined ? undefined : identifierOf(loaded, target);
  let value: FactValue = target.value;
  let identifier: EquipmentIdentifierInput | undefined;
  let corrected = false;
  if (identifierType !== undefined) {
    if (stored === undefined) {
      throw new TypeError(`${operation}: the identifier fact has no identifier in the aggregate`);
    }
    if (v.value !== undefined && !isIdentifierValue(v.value)) {
      throw new TypeError(`${operation}: input.value must be an identifier of 1 to 128 characters`);
    }
    const identifierValue = v.value ?? stored.value;
    corrected = identifierValue !== stored.value;
    identifier = {
      factId: successorId,
      equipmentId: stored.equipmentId,
      identifierType,
      value: identifierValue,
    };
  } else if (v.value !== undefined) {
    value = assertFactValue(target.attribute, v.value, operation, 'input.value');
    corrected = value !== target.value;
  }

  const targetRank = confirmationRank(target.provenance.status);
  const successorRank = confirmationRank(provenance.status);
  // At equal rank a confirmation adds something only as a correction, or as a re-affirmation that
  // resolves a dispute: without it a disputed fact asserted at the top rank could never leave
  // DISPUTED when its value is right (D5).
  const reaffirmsDisputed = target.status === 'DISPUTED';
  if (
    successorRank < targetRank ||
    (successorRank === targetRank && !corrected && !reaffirmsDisputed)
  ) {
    throw factTransitionInvalid(target.status, operation);
  }
  if (corrected) {
    checkCategoryValue(loaded, target.subject, target.attribute, value, operation, 'input.value');
  }
  const fact = newFact(successorId, target.subject, target.attribute, value, provenance);
  return freezeDeep({
    state: nextState(loaded, {
      statuses: new Map([[target.id, 'SUPERSEDED' as const]]),
      facts: [fact],
      identifiers: identifier === undefined ? [] : [identifier],
    }),
    transition: transitionOf(operation, loaded, checkedActor, {
      facts: [
        { factId: target.id, from: target.status, to: 'SUPERSEDED' },
        { factId: successorId, from: null, to: fact.status },
      ],
      sourceType: provenance.sourceType,
    }),
  });
}

export interface IdentifyEquipmentInput {
  readonly equipmentId: string;
  readonly identifierType: IdentifierType;
  /** The model or serial number. Sensitive: never in an error, a log or a transition record. */
  readonly value: string;
  readonly factId: string;
  readonly assertion: FactAssertion;
}

/**
 * Records an `identifier.<type>` fact with its identifier row (D8, AC-09). With no current
 * identifier of that type it follows `recordFact`'s rules (a `user` may use a confirming source);
 * with one it supersedes it under `supersedeFact`'s rules, precedence included, and the old
 * identifier row stays. A confirmed correction of an identifier is `confirmFact` with a value.
 */
export function identifyEquipment(
  aggregate: PropertyAggregate,
  input: IdentifyEquipmentInput,
  actor: unknown,
  options?: OperationOptions,
): OperationResult {
  const operation = 'identifyEquipment';
  const loaded = assertAggregate(aggregate, operation);
  refuseArchived(loaded);
  const checkedActor = checkActor(operation, actor, options, assertionSource(input));
  const v = assertRecord(input, operation, 'input');
  const equipmentId = assertUuid(v.equipmentId, operation, 'input.equipmentId');
  if (!isIdentifierType(v.identifierType)) {
    throw new TypeError(`${operation}: input.identifierType must be model or serial`);
  }
  const identifierType = v.identifierType;
  if (!isIdentifierValue(v.value)) {
    throw new TypeError(`${operation}: input.value must be an identifier of 1 to 128 characters`);
  }
  const factId = assertNewFactId(loaded, v.factId, operation, 'input.factId');
  const subject = { type: 'equipment', equipmentId } as const;
  assertSubjectExists(loaded, subject);
  const attribute = identifierAttribute(identifierType);
  const previous = currentFact(loaded, subject, attribute);
  const provenance = provenanceOf(
    v.assertion,
    checkedActor,
    previous?.id ?? null,
    operation,
    'input.assertion',
  );
  if (previous !== undefined) {
    if (CONFIRMING_SOURCES.includes(provenance.sourceType)) {
      throw new AppError(HOME_FACT_SOURCE_INVALID);
    }
    if (!supersedesWithPrecedence(previous.provenance.status, provenance.status)) {
      throw factTransitionInvalid(previous.status, operation);
    }
  }
  const fact = newFact(factId, subject, attribute, null, provenance);
  return freezeDeep({
    state: nextState(loaded, {
      statuses: new Map(previous === undefined ? [] : [[previous.id, 'SUPERSEDED' as const]]),
      facts: [fact],
      identifiers: [{ factId, equipmentId, identifierType, value: v.value }],
    }),
    transition: transitionOf(operation, loaded, checkedActor, {
      facts: [
        ...(previous === undefined
          ? []
          : [{ factId: previous.id, from: previous.status, to: 'SUPERSEDED' as const }]),
        { factId, from: null, to: fact.status },
      ],
      sourceType: provenance.sourceType,
    }),
  });
}
