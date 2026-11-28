import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import { isRecord } from '@fixora/shared-types';

import {
  HOME_INTELLIGENCE_PRODUCER,
  MAINTENANCE_COMPLETED,
  MAINTENANCE_RECORD_AGGREGATE,
  type MaintenanceCompletedPayloadV1,
  WARRANTY_AGGREGATE,
  WARRANTY_RECORDED,
  type WarrantyRecordedPayloadV1,
} from '../../contracts/events.js';
import {
  HOME_PROPERTY_ARCHIVED,
  HOME_PROPERTY_NOT_FOUND,
  HOME_RECORD_NOT_FOUND,
  HOME_RECORD_SUPERSEDED,
  HOME_SUBJECT_NOT_FOUND,
} from '../../domain/errors/home-errors.js';
import {
  RECORD_REPORTED_STATUS,
  RECORD_SOURCE_TYPE,
  type RecordSubject,
  datesContradict,
  isCalendarDate,
  isMaintenanceDescription,
  isProviderName,
  readRecordSubject,
} from '../../domain/value-objects/records.js';
import {
  type RecordKind,
  insertMaintenanceRecord,
  insertWarranty,
  lockPropertyForRecord,
  predecessorState,
  subjectBelongsTo,
} from '../../infrastructure/repositories/record-repository.js';
import {
  type MaintenanceRecordResponse,
  type WarrantyResponse,
  toMaintenanceRecordResponse,
  toWarrantyResponse,
} from '../queries/record-queries.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  appendEvent,
  assertUserActor,
  audit,
  observe,
  propertyGeography,
  provenanceActor,
  readBody,
  readId,
  requestInvalid,
} from './command-support.js';

/**
 * `RecordWarranty` and `RecordMaintenanceCompletion` (FIX-HOME-009 plan D-1 to D-12): the
 * homeowner's own warranty entries and maintenance records, each its own insert-only aggregate
 * outside the `Property` aggregate (no property version step, no `expected_version`). Each command
 * also records a correction: a complete new entry whose predecessor is named by the route's path, so
 * a record is never overwritten (D-5). Every entry is the acting household member's statement:
 * source `USER_PROVIDED`, status `REPORTED`, the acting user as actor; no request field chooses a
 * source, a status or an actor (closed body). Nothing is computed from a date: no coverage, active,
 * expiring, expired or due state exists (FD-13 statement 2; OD-W7-05, OD-W7-10), and no insurance
 * field (FD-13 statement 3).
 *
 * Order (specification section 7): the actor, the path ids and the closed body (`HOME_REQUEST_INVALID`)
 * before any statement; then the property row under `FOR SHARE`, the command's first and only lock
 * (D-9: no ZIP lock, it records no market; `HOME_PROPERTY_NOT_FOUND`, `HOME_PROPERTY_ARCHIVED`); the
 * subject (`HOME_SUBJECT_NOT_FOUND`); a correction's predecessor (`HOME_RECORD_NOT_FOUND`,
 * `HOME_RECORD_SUPERSEDED`); the insert (a concurrent correction that won is `HOME_RECORD_SUPERSEDED`);
 * one audit row with ids and codes only (D-11) and one canonical event with no text and no date
 * (D-12), all in the request transaction. The provider name, the description and the dates never
 * reach an error, a log line, an audit row or an event.
 */

export interface RecordWarrantyCommandInput {
  readonly actor: UserActor;
  /** The path's property id, validated here. */
  readonly propertyId: string;
  /** The correction route's path id of the entry it replaces; absent for a new entry. */
  readonly supersedesWarrantyId?: string;
  readonly body: unknown;
}

export interface RecordMaintenanceCompletionCommandInput {
  readonly actor: UserActor;
  readonly propertyId: string;
  /** The correction route's path id of the record it replaces; absent for a new record. */
  readonly supersedesMaintenanceRecordId?: string;
  readonly body: unknown;
}

/** The body fields of each command (closed: anything else is refused naming `body`). */
export const WARRANTY_FIELDS: readonly string[] = Object.freeze([
  'subject',
  'provider_name',
  'start_date',
  'end_date',
]);
export const MAINTENANCE_RECORD_FIELDS: readonly string[] = Object.freeze([
  'subject',
  'performed_on',
  'description',
]);

/** An optional date: absent or `null` is not entered; otherwise a calendar date. */
function readOptionalDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (!isCalendarDate(value)) throw requestInvalid([field]);
  return value;
}

interface WarrantyFields {
  readonly subject: RecordSubject;
  readonly providerName: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

function readWarranty(body: Readonly<Record<string, unknown>>): WarrantyFields {
  const invalid: string[] = [];
  const subject = readRecordSubject(body.subject);
  if (subject === undefined) invalid.push('subject');
  if (!isProviderName(body.provider_name)) invalid.push('provider_name');
  let startDate: string | null = null;
  let endDate: string | null = null;
  try {
    startDate = readOptionalDate(body.start_date, 'start_date');
  } catch {
    invalid.push('start_date');
  }
  try {
    endDate = readOptionalDate(body.end_date, 'end_date');
  } catch {
    invalid.push('end_date');
  }
  if (invalid.length > 0 || subject === undefined) throw requestInvalid(invalid);
  // D-2: an end before the start contradicts itself; refusing it judges nothing about coverage
  if (datesContradict(startDate, endDate)) throw requestInvalid(['start_date', 'end_date']);
  return {
    subject,
    providerName: body.provider_name as string,
    startDate,
    endDate,
  };
}

interface MaintenanceFields {
  readonly subject: RecordSubject;
  readonly performedOn: string;
  readonly description: string;
}

function readMaintenance(body: Readonly<Record<string, unknown>>): MaintenanceFields {
  const invalid: string[] = [];
  const subject = readRecordSubject(body.subject);
  if (subject === undefined) invalid.push('subject');
  if (!isCalendarDate(body.performed_on)) invalid.push('performed_on');
  if (!isMaintenanceDescription(body.description)) invalid.push('description');
  if (invalid.length > 0 || subject === undefined) throw requestInvalid(invalid);
  return {
    subject,
    performedOn: body.performed_on as string,
    description: body.description as string,
  };
}

/** The checks every record write runs after its lock, in the section 7 order. */
async function checkWrite(
  tx: Transaction,
  kind: RecordKind,
  propertyId: string,
  subject: RecordSubject,
  supersedesId: string | null,
): Promise<void> {
  const status = await lockPropertyForRecord(tx, propertyId);
  if (status === undefined) throw new AppError(HOME_PROPERTY_NOT_FOUND);
  if (status === 'ARCHIVED') throw new AppError(HOME_PROPERTY_ARCHIVED);
  if (!(await subjectBelongsTo(tx, propertyId, subject))) {
    throw new AppError(HOME_SUBJECT_NOT_FOUND);
  }
  if (supersedesId !== null) {
    const predecessor = await predecessorState(tx, kind, propertyId, supersedesId);
    if (predecessor === 'absent') throw new AppError(HOME_RECORD_NOT_FOUND);
    if (predecessor === 'superseded') throw new AppError(HOME_RECORD_SUPERSEDED);
  }
}

/** The event payload's subject (FactSubjectV1 form). */
function eventSubject(subject: RecordSubject): RecordSubject {
  return subject.type === 'property'
    ? { type: 'property', id: null }
    : { type: subject.type, id: subject.id };
}

/** D-11: ids and codes only; never the text or the dates the homeowner entered. */
function auditSummary(
  idKey: string,
  id: string,
  subject: RecordSubject,
  supersedesKey: string,
  supersedesId: string | null,
): Record<string, string | null> {
  return {
    [idKey]: id,
    subject_type: subject.type,
    subject_id: subject.id,
    source_type: RECORD_SOURCE_TYPE,
    status: RECORD_REPORTED_STATUS,
    [supersedesKey]: supersedesId,
  };
}

function optionalPathId(value: unknown, field: string): string | null {
  if (value === undefined) return null;
  return readId(value, field);
}

function inputRecord(input: unknown, operation: string): Readonly<Record<string, unknown>> {
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  return input;
}

export function recordWarranty(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RecordWarrantyCommandInput,
): Promise<CommandResult<WarrantyResponse>> {
  const operation = 'RecordWarranty';
  const warrantyId = runtime.newId();
  return observe(
    runtime,
    // a refusal names no aggregate id: the record does not exist
    { operation, aggregateType: 'warranty' },
    async () => {
      const raw = inputRecord(input, operation);
      const actor = assertUserActor(raw.actor, operation);
      const propertyId = readId(raw.propertyId, 'property_id');
      const supersedesId = optionalPathId(raw.supersedesWarrantyId, 'warranty_id');
      const fields = readWarranty(readBody(raw.body, WARRANTY_FIELDS));
      await checkWrite(tx, 'warranty', propertyId, fields.subject, supersedesId);
      const recordedAt = await insertWarranty(tx, {
        id: warrantyId,
        propertyId,
        subject: fields.subject,
        supersedesId,
        actorId: actor.userId,
        providerName: fields.providerName,
        startDate: fields.startDate,
        endDate: fields.endDate,
      });
      if (recordedAt === undefined) throw new AppError(HOME_RECORD_SUPERSEDED);
      const geography = await propertyGeography(runtime, tx, propertyId);
      await audit(tx, {
        actor: provenanceActor(actor),
        action: 'home.warranty.record',
        resource: { type: 'property', id: propertyId },
        before:
          supersedesId === null
            ? null
            : { warranty_id: supersedesId, status: RECORD_REPORTED_STATUS },
        after: auditSummary(
          'warranty_id',
          warrantyId,
          fields.subject,
          'supersedes_warranty_id',
          supersedesId,
        ),
      });
      const payload: WarrantyRecordedPayloadV1 = {
        warranty_id: warrantyId,
        property_id: propertyId,
        subject: eventSubject(fields.subject),
        source_type: RECORD_SOURCE_TYPE,
        status: RECORD_REPORTED_STATUS,
        supersedes_warranty_id: supersedesId,
      };
      const event: OutboxEventInput = Object.freeze({
        event_type: WARRANTY_RECORDED.eventType,
        event_version: WARRANTY_RECORDED.version,
        producer: HOME_INTELLIGENCE_PRODUCER,
        aggregate_type: WARRANTY_AGGREGATE,
        aggregate_id: warrantyId,
        occurred_at: recordedAt,
        actor_type: 'user',
        actor_id: actor.userId,
        market_id: geography.marketId,
        causation_id: null,
        payload: { ...payload },
      });
      const eventType = await appendEvent(runtime, tx, event);
      return {
        outcome: 'created',
        aggregateId: warrantyId,
        data: toWarrantyResponse(
          propertyId,
          {
            id: warrantyId,
            subject_type: fields.subject.type,
            system_id: fields.subject.type === 'system' ? fields.subject.id : null,
            equipment_id: fields.subject.type === 'equipment' ? fields.subject.id : null,
            provider_name: fields.providerName,
            start_date: fields.startDate,
            end_date: fields.endDate,
            supersedes_id: supersedesId,
            source_type: RECORD_SOURCE_TYPE,
            recorded_at: recordedAt,
          },
          undefined,
        ),
        transition: null,
        marketId: geography.marketId,
        eventType,
      };
    },
  );
}

export function recordMaintenanceCompletion(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RecordMaintenanceCompletionCommandInput,
): Promise<CommandResult<MaintenanceRecordResponse>> {
  const operation = 'RecordMaintenanceCompletion';
  const recordId = runtime.newId();
  return observe(runtime, { operation, aggregateType: 'maintenance_record' }, async () => {
    const raw = inputRecord(input, operation);
    const actor = assertUserActor(raw.actor, operation);
    const propertyId = readId(raw.propertyId, 'property_id');
    const supersedesId = optionalPathId(raw.supersedesMaintenanceRecordId, 'maintenance_record_id');
    const fields = readMaintenance(readBody(raw.body, MAINTENANCE_RECORD_FIELDS));
    await checkWrite(tx, 'maintenance_record', propertyId, fields.subject, supersedesId);
    const recordedAt = await insertMaintenanceRecord(tx, {
      id: recordId,
      propertyId,
      subject: fields.subject,
      supersedesId,
      actorId: actor.userId,
      performedOn: fields.performedOn,
      description: fields.description,
    });
    if (recordedAt === undefined) throw new AppError(HOME_RECORD_SUPERSEDED);
    const geography = await propertyGeography(runtime, tx, propertyId);
    await audit(tx, {
      actor: provenanceActor(actor),
      action: 'home.maintenance_record.record',
      resource: { type: 'property', id: propertyId },
      before:
        supersedesId === null
          ? null
          : { maintenance_record_id: supersedesId, status: RECORD_REPORTED_STATUS },
      after: auditSummary(
        'maintenance_record_id',
        recordId,
        fields.subject,
        'supersedes_maintenance_record_id',
        supersedesId,
      ),
    });
    const payload: MaintenanceCompletedPayloadV1 = {
      maintenance_record_id: recordId,
      property_id: propertyId,
      subject: eventSubject(fields.subject),
      source_type: RECORD_SOURCE_TYPE,
      status: RECORD_REPORTED_STATUS,
      supersedes_maintenance_record_id: supersedesId,
    };
    const event: OutboxEventInput = Object.freeze({
      event_type: MAINTENANCE_COMPLETED.eventType,
      event_version: MAINTENANCE_COMPLETED.version,
      producer: HOME_INTELLIGENCE_PRODUCER,
      aggregate_type: MAINTENANCE_RECORD_AGGREGATE,
      aggregate_id: recordId,
      occurred_at: recordedAt,
      actor_type: 'user',
      actor_id: actor.userId,
      market_id: geography.marketId,
      causation_id: null,
      payload: { ...payload },
    });
    const eventType = await appendEvent(runtime, tx, event);
    return {
      outcome: 'created',
      aggregateId: recordId,
      data: toMaintenanceRecordResponse(
        propertyId,
        {
          id: recordId,
          subject_type: fields.subject.type,
          system_id: fields.subject.type === 'system' ? fields.subject.id : null,
          equipment_id: fields.subject.type === 'equipment' ? fields.subject.id : null,
          performed_on: fields.performedOn,
          description: fields.description,
          supersedes_id: supersedesId,
          source_type: RECORD_SOURCE_TYPE,
          recorded_at: recordedAt,
        },
        undefined,
      ),
      transition: null,
      marketId: geography.marketId,
      eventType,
    };
  });
}
