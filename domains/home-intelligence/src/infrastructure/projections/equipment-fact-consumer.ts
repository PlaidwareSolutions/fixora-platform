import type { EventEnvelope, PartInstalledPayloadV2 } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry, systemActorId } from '@fixora/platform-events';
import {
  type ConsumerEffect,
  type EventConsumer,
  defineEventConsumer,
} from '@fixora/platform-idempotency';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import {
  type CommandRuntime,
  appendEvent,
  audit,
  createCommandRuntime,
  propertyGeography,
} from '../../application/commands/command-support.js';
import { propertyFactConfirmedEvent } from '../../application/commands/home-events.js';
import type { PropertyAggregate } from '../../domain/aggregates/property.js';
import {
  confirmFact,
  identifyEquipment,
  recordFact,
} from '../../domain/state-machines/fact-operations.js';
import type {
  FactAssertion,
  OperationOptions,
  OperationResult,
} from '../../domain/state-machines/operation-support.js';
import {
  type AttributeAction,
  type CorrectionChain,
  type TechnicianAttribute,
  planTechnicianConfirmation,
  technicianIdentifierType,
} from '../../domain/state-machines/technician-confirmation.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type EquipmentFactPart,
  type EquipmentFactRecord,
  type EquipmentFactReason,
  type NeedsPersonReason,
  equipmentFactRecords,
  samePart,
} from '../repositories/equipment-fact-record-repository.js';
import { geographyRepository } from '../repositories/geography-repository.js';
import { propertyRepository } from '../repositories/property-repository.js';
import { PART_INSTALLED_EVENT_TYPE } from './service-history-consumers.js';
import { linkedPropertyOf } from './service-history-projection.js';

/**
 * The technician-confirmed equipment facts of a finished job (FIX-SVC-008 plan D-6 to D-10, D-13,
 * D-18; FIX-HOME-008 Part 2; OD-W7-08 option A, OD-W7-22 option A). The consumer
 * `home-intelligence.part-installed-equipment-facts` of `PART_INSTALLED` versions 1 and 2 runs under
 * `consumeOnce` in one transaction of `fixora-worker`'s runner, after the router validated the
 * envelope against the registered schema (ADR-0011 E1).
 *
 * From a version 2 part that names an equipment item, it records the part's make (`manufacturer`),
 * model (`identifier.model`) and serial (`identifier.serial`) on that item as facts with source
 * `TECHNICIAN_CONFIRMED`, the technician (the envelope's `user` actor) as actor, `installed_at` as
 * the observed time and the work order as source reference, through the `Property` aggregate's own
 * FIX-HOME-003 operations and repository: one save and one `PROPERTY_FACT_CONFIRMED` per fact. The
 * supersession rule is `planTechnicianConfirmation` (D-8). The consumer is the recording mechanism:
 * its registered actor writes the ledger row and the audit rows. Nothing is computed (OD-W7-08).
 *
 * The subject's property is Home's own (the equipment row in the loaded aggregate); the request link
 * (`home.service_request_links`, a projection) is a cross-check that can only refuse (D-6), which is
 * why this module lives beside the projections. A part that writes nothing is acknowledged with a
 * ledger row; a mismatch a person must resolve (D-10) gets one audit row and one warning line; a
 * missing link, an unseen predecessor or a malformed delivery throws, so the runner retries and,
 * once the attempts are spent, records the delivery for an operator (FIX-EVT-004). A make, model or
 * serial number never reaches a log line, an audit summary, a metric label or an error (D-14).
 */
export const PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER =
  'home-intelligence.part-installed-equipment-facts';

/** The audit actions of the consumer (D-10, D-14): ids, statuses and codes only. */
export const EQUIPMENT_FACT_AUDIT_ACTIONS = Object.freeze({
  confirm: 'home.equipment-fact.confirm',
  needsPerson: 'home.equipment-fact.needs-person',
} as const);

export interface EquipmentFactConsumerOptions {
  /** The transactional outbox the facts' `PROPERTY_FACT_CONFIRMED` events are appended through. */
  readonly outbox: Outbox;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  /** Test-only: a registry replacing `SYSTEM_ACTORS`. */
  readonly registry?: SystemActorRegistry;
  /** Test-only: fixed fact ids. */
  readonly newId?: () => string;
}

const NAME = PART_INSTALLED_EQUIPMENT_FACTS_CONSUMER;
const MAX_STATED_LENGTH = 200;

function fail(field: string): never {
  throw new TypeError(`${NAME}: payload field ${field} is missing or invalid`);
}

/** The delivered part as the consumer reads it; every field checked before use. */
interface DeliveredPart extends EquipmentFactPart {
  readonly eventId: string;
  readonly technicianUserId: string;
  readonly installedAt: Date;
  readonly manufacturer: string | null;
  readonly modelNumber: string | null;
  readonly serialNumber: string | null;
}

function readPart(event: EventEnvelope, registry: SystemActorRegistry): DeliveredPart {
  const payload: unknown = event.payload;
  if (!isRecord(payload)) throw new TypeError(`${NAME}: the payload is not an object`);
  const version = event.event_version;
  if (version !== 1 && version !== 2)
    throw new TypeError(`${NAME}: the event version is not 1 or 2`);
  const uuid = (field: string): string => {
    const value = payload[field];
    const lower = typeof value === 'string' ? value.toLowerCase() : value;
    if (!isUuid(lower)) fail(field);
    return lower;
  };
  const uuidOrNull = (field: string): string | null =>
    payload[field] === null ? null : uuid(field);
  const statedOrNull = (field: string): string | null => {
    const value = payload[field];
    if (value === null) return null;
    if (typeof value !== 'string' || value.length < 1 || value.length > MAX_STATED_LENGTH) {
      fail(field);
    }
    return value;
  };
  const eventId = typeof event.event_id === 'string' ? event.event_id.toLowerCase() : '';
  if (!isUuid(eventId)) throw new TypeError(`${NAME}: the event id is invalid`);
  // RecordInstalledPart is the work order's technician's command: its actor is a user, never a
  // registered system actor or the anonymous one (OD-W7-22 A: the fact's actor is the technician)
  const actorId = typeof event.actor_id === 'string' ? event.actor_id.toLowerCase() : '';
  if (
    event.actor_type !== 'user' ||
    !isUuid(actorId) ||
    registry.entries.some((entry) => entry.actor_id.toLowerCase() === actorId)
  ) {
    throw new TypeError(`${NAME}: the actor is not a user`);
  }
  const installedAtText = payload['installed_at' satisfies keyof PartInstalledPayloadV2];
  const installedAt =
    typeof installedAtText === 'string' ? new Date(installedAtText) : new Date(Number.NaN);
  if (!Number.isFinite(installedAt.getTime())) fail('installed_at');
  const v2 = version === 2;
  return Object.freeze({
    eventId,
    technicianUserId: actorId,
    eventVersion: version,
    installedPartId: uuid('installed_part_id' satisfies keyof PartInstalledPayloadV2),
    workOrderId: uuid('work_order_id' satisfies keyof PartInstalledPayloadV2),
    supersedesInstalledPartId: uuidOrNull(
      'supersedes_installed_part_id' satisfies keyof PartInstalledPayloadV2,
    ),
    installedAt,
    serviceRequestId: v2 ? uuid('service_request_id' satisfies keyof PartInstalledPayloadV2) : null,
    equipmentId: v2 ? uuidOrNull('equipment_id' satisfies keyof PartInstalledPayloadV2) : null,
    manufacturer: v2 ? statedOrNull('manufacturer' satisfies keyof PartInstalledPayloadV2) : null,
    modelNumber: v2 ? statedOrNull('model_number' satisfies keyof PartInstalledPayloadV2) : null,
    serialNumber: v2 ? statedOrNull('serial_number' satisfies keyof PartInstalledPayloadV2) : null,
  });
}

const part = (delivered: DeliveredPart): EquipmentFactPart => ({
  installedPartId: delivered.installedPartId,
  workOrderId: delivered.workOrderId,
  serviceRequestId: delivered.serviceRequestId,
  equipmentId: delivered.equipmentId,
  supersedesInstalledPartId: delivered.supersedesInstalledPartId,
  eventVersion: delivered.eventVersion,
});

interface Written {
  readonly attribute: TechnicianAttribute;
  readonly factId: string;
  readonly supersededFactId: string | null;
}

/** The fact ids a ledger row says hold its part's values (written or found unchanged). */
function factIdsOf(record: EquipmentFactRecord): ReadonlySet<string> {
  return new Set(
    [record.manufacturerFactId, record.modelFactId, record.serialFactId].filter(
      (id): id is string => id !== null,
    ),
  );
}

function runAction(
  aggregate: PropertyAggregate,
  action: Extract<AttributeAction, { kind: 'create' | 'confirm' }>,
  input: {
    readonly factId: string;
    readonly equipmentId: string;
    readonly assertion: FactAssertion;
    readonly actor: { readonly type: 'user'; readonly id: string };
    readonly options: OperationOptions;
  },
): OperationResult {
  const { factId, equipmentId, assertion, actor, options } = input;
  if (action.kind === 'confirm') {
    return confirmFact(
      aggregate,
      {
        factId: action.factId,
        successorId: factId,
        sourceType: 'TECHNICIAN_CONFIRMED',
        observedAt: assertion.observedAt,
        sourceReference: assertion.sourceReference ?? null,
        confidence: null,
        value: action.value,
      },
      actor,
      options,
    );
  }
  const identifierType = technicianIdentifierType(action.attribute);
  if (identifierType === undefined) {
    return recordFact(
      aggregate,
      {
        factId,
        subject: { type: 'equipment', equipmentId },
        attribute: action.attribute,
        value: action.value,
        assertion,
      },
      actor,
      options,
    );
  }
  return identifyEquipment(
    aggregate,
    { equipmentId, identifierType, value: action.value, factId, assertion },
    actor,
    options,
  );
}

interface Outcome {
  readonly written: readonly Written[];
  /**
   * Review MINOR-2: the facts that hold this part's values, the ones it wrote and the current ones
   * it found unchanged; the ledger keeps them, so a later correction down the chain finds them.
   */
  readonly held: ReadonlyMap<TechnicianAttribute, string>;
  readonly reason: EquipmentFactReason | null;
  readonly propertyId: string | null;
}

/** The consumer's work for a version 2 part, after the dedupe check; writes the facts it may. */
async function applyPart(
  runtime: CommandRuntime,
  tx: Transaction,
  delivered: DeliveredPart,
  options: OperationOptions,
): Promise<Outcome> {
  // a correction waits for the part it corrects (D-9): every delivery order ends the same way
  let predecessor: EquipmentFactRecord | undefined;
  if (delivered.supersedesInstalledPartId !== null) {
    predecessor = await equipmentFactRecords.load(tx, delivered.supersedesInstalledPartId);
    if (predecessor === undefined) {
      throw new Error(
        `${NAME}: the part ${delivered.installedPartId} corrects ${delivered.supersedesInstalledPartId}, which is not recorded yet`,
      );
    }
  }
  // review MINOR-2 of the third pass: the whole chain up `supersedes_installed_part_id`, so a part
  // in the middle that wrote nothing (a person's) does not cut it. Review NIT-2 (defence in depth):
  // Service Execution lets a part correct only a part of its own work order; the walk stops at a
  // part of another work order, which lends its facts to no exception
  const ancestors: EquipmentFactRecord[] = [];
  const seen = new Set<string>([delivered.installedPartId]);
  let at = predecessor;
  while (at?.workOrderId === delivered.workOrderId && !seen.has(at.installedPartId)) {
    seen.add(at.installedPartId);
    ancestors.push(at);
    const next = at.supersedesInstalledPartId;
    at = next === null ? undefined : await equipmentFactRecords.load(tx, next);
  }
  const predecessorFacts = new Set<string>(ancestors.flatMap((row) => [...factIdsOf(row)]));
  // review MAJOR-A: only facts this work order's chain wrote lend the correction exception
  const chain: CorrectionChain = {
    factIds: predecessorFacts,
    sourceReference: `work_order:${delivered.workOrderId}`,
    technicianUserId: delivered.technicianUserId,
  };
  // a correction that moves away from an equipment item the chain's facts are on (D-10)
  const moved = ancestors.some(
    (row) => factIdsOf(row).size > 0 && row.equipmentId !== delivered.equipmentId,
  );
  const none = (reason: EquipmentFactReason): Outcome => ({
    written: [],
    held: new Map(),
    reason: moved ? 'CORRECTION_EQUIPMENT_CHANGED' : reason,
    propertyId: null,
  });
  if (delivered.equipmentId === null) return none('NO_EQUIPMENT');
  const statesNothing =
    delivered.manufacturer === null &&
    delivered.modelNumber === null &&
    delivered.serialNumber === null;
  // review MAJOR-A: a correction that states nothing is planned like any other, so the cleared-value
  // check sees which current facts its chain wrote
  if (statesNothing && predecessorFacts.size === 0) return none('NO_IDENTIFIERS');
  if (delivered.serviceRequestId === null) throw new TypeError(`${NAME}: version 2 has a request`);
  const propertyId = await linkedPropertyOf(tx, delivered.serviceRequestId);
  if (propertyId === undefined) {
    // SERVICE_REQUESTED may still arrive: retried, then recorded for an operator (D-10)
    throw new Error(
      `${NAME}: the request of work order ${delivered.workOrderId} is not linked to a property yet`,
    );
  }
  let aggregate = await runtime.repository.loadProperty(tx, propertyId);
  if (aggregate === undefined) {
    throw new Error(`${NAME}: the linked property ${propertyId} is not stored`);
  }
  if (aggregate.property.status === 'ARCHIVED') {
    return { written: [], held: new Map(), reason: 'PROPERTY_ARCHIVED', propertyId };
  }
  const equipmentId = delivered.equipmentId;
  if (!aggregate.equipment.some((item) => item.id === equipmentId)) {
    // an unknown item or one of another property: never a fact (requirement rule 2)
    return { written: [], held: new Map(), reason: 'EQUIPMENT_NOT_OF_PROPERTY', propertyId };
  }
  const actions = planTechnicianConfirmation(
    aggregate,
    equipmentId,
    {
      manufacturer: delivered.manufacturer,
      modelNumber: delivered.modelNumber,
      serialNumber: delivered.serialNumber,
    },
    chain,
  );
  const actor = Object.freeze({ type: 'user' as const, id: delivered.technicianUserId });
  const assertion: FactAssertion = Object.freeze({
    sourceType: 'TECHNICIAN_CONFIRMED',
    sourceReference: `work_order:${delivered.workOrderId}`,
    observedAt: delivered.installedAt,
    confidence: null,
  });
  const written: Written[] = [];
  const held = new Map<TechnicianAttribute, string>();
  let personReason: NeedsPersonReason | null = moved ? 'CORRECTION_EQUIPMENT_CHANGED' : null;
  for (const action of actions) {
    if (action.kind === 'person') {
      personReason ??= action.reason;
      continue;
    }
    if (action.kind === 'unchanged') {
      held.set(action.attribute, action.factId);
      continue;
    }
    const factId = runtime.newId();
    const result = runAction(aggregate, action, { factId, equipmentId, assertion, actor, options });
    const saved = await runtime.repository.saveProperty(tx, result.state);
    const geography = await propertyGeography(runtime, tx, propertyId);
    await appendEvent(
      runtime,
      tx,
      propertyFactConfirmedEvent({ saved, transition: result.transition, geography }),
    );
    written.push({
      attribute: action.attribute,
      factId,
      supersededFactId: action.kind === 'confirm' ? action.factId : null,
    });
    held.set(action.attribute, factId);
    aggregate = saved;
  }
  return {
    written,
    held,
    reason:
      personReason ??
      (written.length > 0 ? null : statesNothing ? 'NO_IDENTIFIERS' : 'ALREADY_CONFIRMED'),
    propertyId,
  };
}

const NEEDS_PERSON: ReadonlySet<string> = new Set<NeedsPersonReason>([
  'EQUIPMENT_NOT_OF_PROPERTY',
  'PROPERTY_ARCHIVED',
  'CONFIRMED_FACT_DIFFERS',
  'VALUE_NOT_STORABLE',
  'CORRECTION_EQUIPMENT_CHANGED',
  'CORRECTION_IDENTIFIER_CLEARED',
]);

function logLine(runtime: CommandRuntime, level: 'info' | 'warn', fields: JsonObject): void {
  try {
    runtime.logger[level]('home equipment-fact consumer', { consumer: NAME, ...fields });
  } catch {
    // telemetry never fails the work
  }
}

/** The consumer (D-16: composed by `fixora-worker` beside the service-history consumers). */
export function createEquipmentFactConsumer(options: EquipmentFactConsumerOptions): EventConsumer {
  if (!isRecord(options))
    throw new TypeError('createEquipmentFactConsumer: options must be an object');
  const registry = options.registry ?? SYSTEM_ACTORS;
  const recordedBy = systemActorId(NAME, registry);
  const runtime = createCommandRuntime({
    repository: propertyRepository,
    outbox: options.outbox,
    geography: geographyRepository,
    logger: options.logger,
    telemetry: options.telemetry,
    ...(options.newId === undefined ? {} : { newId: options.newId }),
  });
  const operationOptions: OperationOptions =
    options.registry === undefined ? {} : { registry: options.registry };
  const auditRegistry = options.registry;
  const consumerActor = Object.freeze({ type: 'system' as const, id: recordedBy });

  return defineEventConsumer({
    name: NAME,
    eventType: PART_INSTALLED_EVENT_TYPE,
    versions: [1, 2],
    async handle(tx, event: EventEnvelope): Promise<ConsumerEffect> {
      const delivered = readPart(event, registry);
      const stored = await equipmentFactRecords.load(tx, delivered.installedPartId);
      if (stored !== undefined) {
        if (!samePart(stored, part(delivered))) {
          throw new TypeError(
            `${NAME}: a delivered part differs from the stored record of part ${delivered.installedPartId}`,
          );
        }
        return 'skipped';
      }
      const outcome: Outcome =
        delivered.eventVersion === 1
          ? { written: [], held: new Map(), reason: 'VERSION_1', propertyId: null }
          : await applyPart(runtime, tx, delivered, operationOptions);
      // the facts holding this part's values (written or found unchanged; review MINOR-2)
      const factOf = (attribute: TechnicianAttribute): string | null =>
        outcome.held.get(attribute) ?? null;
      const needsPerson = outcome.reason !== null && NEEDS_PERSON.has(outcome.reason);
      await equipmentFactRecords.insert(tx, {
        ...part(delivered),
        outcome: needsPerson ? 'NEEDS_PERSON' : outcome.written.length > 0 ? 'APPLIED' : 'NO_FACT',
        reasonCode: outcome.reason,
        manufacturerFactId: factOf('manufacturer'),
        modelFactId: factOf('identifier.model'),
        serialFactId: factOf('identifier.serial'),
        sourceEventId: delivered.eventId,
        recordedBy,
      });
      const ids = {
        installed_part_id: delivered.installedPartId,
        work_order_id: delivered.workOrderId,
        equipment_id: delivered.equipmentId,
      };
      if (outcome.written.length > 0 && outcome.propertyId !== null) {
        await audit(
          tx,
          {
            actor: consumerActor,
            action: EQUIPMENT_FACT_AUDIT_ACTIONS.confirm,
            resource: { type: 'property', id: outcome.propertyId },
            after: {
              ...ids,
              source_type: 'TECHNICIAN_CONFIRMED',
              facts: outcome.written.map((item) => ({
                fact_id: item.factId,
                attribute: item.attribute,
                status: 'TECHNICIAN_CONFIRMED',
                superseded_fact_id: item.supersededFactId,
              })),
            },
          },
          auditRegistry,
        );
      }
      if (needsPerson) {
        await audit(
          tx,
          {
            actor: consumerActor,
            action: EQUIPMENT_FACT_AUDIT_ACTIONS.needsPerson,
            resource: { type: 'installed_part', id: delivered.installedPartId },
            reason: outcome.reason,
            after: { ...ids, property_id: outcome.propertyId, reason_code: outcome.reason },
          },
          auditRegistry,
        );
        logLine(runtime, 'warn', { ...ids, reason_code: outcome.reason });
      } else {
        logLine(runtime, 'info', {
          installed_part_id: delivered.installedPartId,
          facts: outcome.written.length,
          ...(outcome.reason === null ? {} : { reason_code: outcome.reason }),
        });
      }
      return outcome.written.length > 0 ? 'applied' : 'skipped';
    },
  });
}
