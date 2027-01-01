import { randomUUID } from 'node:crypto';

import { type QueryRow, type Transaction, versionedUpdate } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  AvailabilityWindow,
  BackgroundCheck,
  NewBackgroundCheck,
  NewTechnician,
  NewTrainingRecord,
  ServiceProfile,
  Technician,
  TechnicianAggregate,
  TechnicianRepository,
  TechnicianState,
  TechnicianVersion,
  TrainingRecord,
} from '../../domain/aggregates/model.js';
import { SUPPLY_TECHNICIAN_NOT_FOUND } from '../../domain/errors/supply-errors.js';
import {
  assertThat,
  isCode,
  isDate,
  isRecord,
  isText,
  isToken,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import {
  type TechnicianStatus,
  isTechnicianStatus,
} from '../../domain/value-objects/vocabulary.js';
import { assertLimit, assertTransaction, translateWriteFailure, write } from './sql.js';

/**
 * The Technician repository (FIX-SUP-001 decisions D-3, D-8 to D-11, D-14 to D-16): the technician
 * row is saved by compare-and-set; the states are stored, the moves between them are FIX-SUP-003's.
 * A child set is replaced whole, comparing and bumping the technician version (D-15). Training and background
 * records are appended and never changed.
 */

const COLUMNS =
  'id, contractor_id, user_id, status, status_changed_at, version, created_at, updated_at';

interface TechnicianRow extends QueryRow {
  readonly id: string;
  readonly contractor_id: string;
  readonly user_id: string | null;
  readonly status: TechnicianStatus;
  readonly status_changed_at: Date;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface ProfileRow extends QueryRow {
  readonly id: string;
  readonly technician_id: string;
  readonly created_at: Date;
  readonly approved_at: Date | null;
  readonly approved_by_user_id: string | null;
}

interface TrainingRow extends QueryRow {
  readonly id: string;
  readonly technician_id: string;
  readonly training_code: string;
  readonly completed_at: Date;
  readonly recorded_by_user_id: string;
}

interface BackgroundRow extends QueryRow {
  readonly id: string;
  readonly technician_id: string;
  readonly provider_key: string;
  readonly provider_reference: string | null;
  readonly outcome_code: string;
  readonly occurred_at: Date;
}

const toTechnician = (row: TechnicianRow): Technician =>
  Object.freeze({
    id: row.id,
    contractorId: row.contractor_id,
    userId: row.user_id,
    status: row.status,
    statusChangedAt: row.status_changed_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

const toProfile = (row: ProfileRow): ServiceProfile =>
  Object.freeze({
    id: row.id,
    technicianId: row.technician_id,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    approvedByUserId: row.approved_by_user_id,
  });

const toTraining = (row: TrainingRow): TrainingRecord =>
  Object.freeze({
    id: row.id,
    technicianId: row.technician_id,
    trainingCode: row.training_code,
    completedAt: row.completed_at,
    recordedByUserId: row.recorded_by_user_id,
  });

const toBackground = (row: BackgroundRow): BackgroundCheck =>
  Object.freeze({
    id: row.id,
    technicianId: row.technician_id,
    providerKey: row.provider_key,
    providerReference: row.provider_reference,
    outcomeCode: row.outcome_code,
    occurredAt: row.occurred_at,
  });

const SELECT_SQL = `SELECT ${COLUMNS} FROM supply.technicians WHERE id = $1`;
const LOCK_SQL = 'SELECT id FROM supply.technicians WHERE id = $1 FOR UPDATE';
const UPDATE_SQL = `UPDATE supply.technicians SET status = $2, user_id = $3,
  status_changed_at = CASE WHEN status = $2 THEN status_changed_at ELSE now() END,
  updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $4 RETURNING version`;
const BUMP_SQL = `UPDATE supply.technicians SET updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $2 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM supply.technicians WHERE id = $1';
const PROFILE_COLUMNS = 'id, technician_id, created_at, approved_at, approved_by_user_id';
const TRAINING_COLUMNS = 'id, technician_id, training_code, completed_at, recorded_by_user_id';
const BACKGROUND_COLUMNS =
  'id, technician_id, provider_key, provider_reference, outcome_code, occurred_at';

/** A row lock for writes that compare no version; a missing technician is the stable not-found. */
async function lockTechnician(tx: Transaction, technicianId: string): Promise<void> {
  const { rows } = await tx.query(LOCK_SQL, [technicianId]);
  if (rows.length === 0) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
}

/**
 * Decision D-15: a child set changes the aggregate, so it compares and bumps the root version. The
 * update also holds the row lock until the transaction ends. A stale caller is `VERSION_CONFLICT`.
 */
async function claimVersion(
  tx: Transaction,
  at: TechnicianVersion,
  operation: string,
): Promise<number> {
  assertThat(isRecord(at), operation, 'at', 'an object');
  assertThat(isUuid(at.technicianId), operation, 'technicianId', 'a lowercase uuid');
  assertThat(isVersionNumber(at.version), operation, 'version', 'a positive integer');
  let outcome;
  try {
    outcome = await versionedUpdate(tx, {
      update: { sql: BUMP_SQL, params: [at.technicianId, at.version] },
      current: { sql: SELECT_VERSION_SQL, params: [at.technicianId] },
    });
  } catch (error) {
    throw translateWriteFailure(error);
  }
  if (outcome.outcome === 'not-found') throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
  return outcome.version;
}

function assertList<T>(
  values: readonly T[],
  check: (value: T) => boolean,
  operation: string,
  field: string,
  rule: string,
): void {
  assertThat(Array.isArray(values), operation, field, 'a list');
  assertThat(values.every(check), operation, field, rule);
}

export function createTechnicianRepository(): TechnicianRepository {
  return Object.freeze<TechnicianRepository>({
    async createTechnician(tx: Transaction, input: NewTechnician): Promise<Technician> {
      const operation = 'createTechnician';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      const id = input.id ?? randomUUID();
      assertThat(isUuid(id), operation, 'id', 'a lowercase uuid');
      assertThat(isUuid(input.contractorId), operation, 'contractorId', 'a lowercase uuid');
      const userId = input.userId ?? null;
      assertThat(userId === null || isUuid(userId), operation, 'userId', 'a uuid or null');
      const { rows } = await write<TechnicianRow>(
        tx,
        `INSERT INTO supply.technicians (id, contractor_id, user_id) VALUES ($1, $2, $3)
         RETURNING ${COLUMNS}`,
        [id, input.contractorId, userId],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toTechnician(row);
    },

    async loadTechnician(tx: Transaction, id: string): Promise<TechnicianAggregate | undefined> {
      assertTransaction(tx, 'loadTechnician');
      assertThat(isUuid(id), 'loadTechnician', 'id', 'a lowercase uuid');
      const row = (await tx.query<TechnicianRow>(SELECT_SQL, [id])).rows[0];
      if (row === undefined) return undefined;
      const profile = await tx.query<ProfileRow>(
        `SELECT ${PROFILE_COLUMNS} FROM supply.service_profiles WHERE technician_id = $1`,
        [id],
      );
      const skills = await tx.query<QueryRow & { readonly skill_id: string }>(
        'SELECT skill_id FROM supply.technician_skills WHERE technician_id = $1 ORDER BY skill_id',
        [id],
      );
      const equipment = await tx.query<QueryRow & { readonly equipment_code: string }>(
        `SELECT equipment_code FROM supply.equipment_expertise WHERE technician_id = $1
         ORDER BY equipment_code`,
        [id],
      );
      const preferences = await tx.query<QueryRow & { readonly preference_code: string }>(
        `SELECT preference_code FROM supply.job_preferences WHERE technician_id = $1
         ORDER BY preference_code`,
        [id],
      );
      const tickets = await tx.query<QueryRow & { readonly trade_id: string | null }>(
        'SELECT trade_id FROM supply.minimum_tickets WHERE technician_id = $1 ORDER BY trade_id',
        [id],
      );
      const availability = await tx.query<
        QueryRow & { readonly starts_at: Date; readonly ends_at: Date }
      >(
        `SELECT starts_at, ends_at FROM supply.availability WHERE technician_id = $1
         ORDER BY starts_at, ends_at`,
        [id],
      );
      const training = await tx.query<TrainingRow>(
        `SELECT ${TRAINING_COLUMNS} FROM supply.training_records WHERE technician_id = $1
         ORDER BY completed_at, id`,
        [id],
      );
      const background = await tx.query<BackgroundRow>(
        `SELECT ${BACKGROUND_COLUMNS} FROM supply.background_checks WHERE technician_id = $1
         ORDER BY occurred_at, id`,
        [id],
      );
      const profileRow = profile.rows[0];
      return Object.freeze({
        technician: toTechnician(row),
        serviceProfile: profileRow === undefined ? null : toProfile(profileRow),
        skillIds: Object.freeze(skills.rows.map((r) => r.skill_id)),
        equipmentCodes: Object.freeze(equipment.rows.map((r) => r.equipment_code)),
        preferenceCodes: Object.freeze(preferences.rows.map((r) => r.preference_code)),
        minimumTicketTradeIds: Object.freeze(tickets.rows.map((r) => r.trade_id)),
        availability: Object.freeze(
          availability.rows.map((r) => Object.freeze({ startsAt: r.starts_at, endsAt: r.ends_at })),
        ),
        trainingRecords: Object.freeze(training.rows.map(toTraining)),
        backgroundChecks: Object.freeze(background.rows.map(toBackground)),
      });
    },

    async listTechniciansForContractor(
      tx: Transaction,
      contractorId: string,
      limit: number,
      afterId?: string,
    ) {
      const operation = 'listTechniciansForContractor';
      assertTransaction(tx, operation);
      assertThat(isUuid(contractorId), operation, 'contractorId', 'a lowercase uuid');
      assertThat(
        afterId === undefined || isUuid(afterId),
        operation,
        'afterId',
        'a lowercase uuid',
      );
      // keyset page: the cursor row is looked up inside the same contractor, so another company's
      // technician id as a cursor matches nothing and yields an empty page
      const { rows } = await tx.query<TechnicianRow>(
        afterId === undefined
          ? `SELECT ${COLUMNS} FROM supply.technicians WHERE contractor_id = $1
             ORDER BY created_at, id LIMIT $2`
          : `SELECT ${COLUMNS} FROM supply.technicians t WHERE t.contractor_id = $1
             AND (t.created_at, t.id) > (SELECT c.created_at, c.id FROM supply.technicians c
                                         WHERE c.id = $3 AND c.contractor_id = $1)
             ORDER BY t.created_at, t.id LIMIT $2`,
        afterId === undefined
          ? [contractorId, assertLimit(limit, operation)]
          : [contractorId, assertLimit(limit, operation), afterId],
      );
      return Object.freeze(rows.map(toTechnician));
    },

    async saveTechnician(tx: Transaction, next: TechnicianState): Promise<Technician> {
      const operation = 'saveTechnician';
      assertTransaction(tx, operation);
      assertThat(isRecord(next), operation, 'next', 'an object');
      assertThat(isUuid(next.id), operation, 'id', 'a lowercase uuid');
      assertThat(isVersionNumber(next.version), operation, 'version', 'a positive integer');
      assertThat(isTechnicianStatus(next.status), operation, 'status', 'a known status');
      assertThat(
        next.userId === null || isUuid(next.userId),
        operation,
        'userId',
        'a uuid or null',
      );
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: { sql: UPDATE_SQL, params: [next.id, next.status, next.userId, next.version] },
          current: { sql: SELECT_VERSION_SQL, params: [next.id] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found') throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
      const row = (await tx.query<TechnicianRow>(SELECT_SQL, [next.id])).rows[0];
      if (row === undefined) throw new Error(`${operation}: the saved row cannot be read`);
      return toTechnician(row);
    },

    async listActiveTechnicianIdsWithSkills(tx: Transaction, skillIds, limit) {
      const operation = 'listActiveTechnicianIdsWithSkills';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(skillIds) && skillIds.every(isUuid),
        operation,
        'skillIds',
        'an array of lowercase uuids',
      );
      if (skillIds.length === 0) return Object.freeze([]);
      const { rows } = await tx.query<{ id: string }>(
        `SELECT DISTINCT t.id, t.created_at FROM supply.technicians t
         JOIN supply.technician_skills s ON s.technician_id = t.id
         WHERE t.status = 'ACTIVE' AND s.skill_id = ANY($1::uuid[])
         ORDER BY t.created_at, t.id LIMIT $2`,
        [[...skillIds], assertLimit(limit, operation)],
      );
      return Object.freeze(rows.map((row) => row.id));
    },

    async listActiveTechniciansWithZones(tx: Transaction, skillIds, limit) {
      const operation = 'listActiveTechniciansWithZones';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(skillIds) && skillIds.every(isUuid),
        operation,
        'skillIds',
        'an array of lowercase uuids',
      );
      if (skillIds.length === 0) return Object.freeze([]);
      const { rows } = await tx.query<{
        id: string;
        legal_name: string;
        zones: { trade_id: string | null; region_id: string | null; zip: string | null }[];
      }>(
        `SELECT t.id, c.legal_name,
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'trade_id', z.trade_id, 'region_id', z.service_region_id, 'zip', z.postal_code))
                  FROM supply.service_zones z
                  WHERE z.contractor_id = t.contractor_id
                    AND (z.technician_id IS NULL OR z.technician_id = t.id)
                ), '[]'::jsonb) AS zones
         FROM supply.technicians t
         JOIN supply.contractors c ON c.id = t.contractor_id
         WHERE t.status = 'ACTIVE' AND EXISTS (
           SELECT 1 FROM supply.technician_skills s
           WHERE s.technician_id = t.id AND s.skill_id = ANY($1::uuid[]))
         ORDER BY t.created_at, t.id LIMIT $2`,
        [[...skillIds], assertLimit(limit, operation)],
      );
      return Object.freeze(
        rows.map((row) =>
          Object.freeze({
            technicianId: row.id,
            companyName: row.legal_name,
            zones: Object.freeze(
              row.zones.map((zone) =>
                Object.freeze({
                  tradeId: zone.trade_id,
                  serviceRegionId: zone.region_id,
                  postalCode: zone.zip,
                }),
              ),
            ),
          }),
        ),
      );
    },

    async listTechnicianIdsOfContractor(tx: Transaction, contractorId: string) {
      const operation = 'listTechnicianIdsOfContractor';
      assertTransaction(tx, operation);
      assertThat(isUuid(contractorId), operation, 'contractorId', 'a lowercase uuid');
      const { rows } = await tx.query<{ id: string }>(
        'SELECT id FROM supply.technicians WHERE contractor_id = $1 ORDER BY id',
        [contractorId],
      );
      return Object.freeze(rows.map((row) => row.id));
    },

    async listActiveTechnicianIdsAmong(tx: Transaction, technicianIds: readonly string[]) {
      const operation = 'listActiveTechnicianIdsAmong';
      assertTransaction(tx, operation);
      assertThat(
        Array.isArray(technicianIds) && technicianIds.every(isUuid),
        operation,
        'technicianIds',
        'lowercase uuids',
      );
      const { rows } = await tx.query<{ id: string }>(
        "SELECT id FROM supply.technicians WHERE id = ANY($1::uuid[]) AND status = 'ACTIVE' ORDER BY id",
        [[...technicianIds]],
      );
      return Object.freeze(rows.map((row) => row.id));
    },

    async isTechnicianOf(tx: Transaction, contractorId: string, userId: string): Promise<boolean> {
      const operation = 'isTechnicianOf';
      assertTransaction(tx, operation);
      assertThat(isUuid(contractorId), operation, 'contractorId', 'a lowercase uuid');
      assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
      const { rows } = await tx.query(
        'SELECT 1 FROM supply.technicians WHERE contractor_id = $1 AND user_id = $2 LIMIT 1',
        [contractorId, userId],
      );
      return rows.length > 0;
    },

    async findWorkingTechniciansOfUser(tx: Transaction, userId: string) {
      const operation = 'findWorkingTechniciansOfUser';
      assertTransaction(tx, operation);
      assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
      const { rows } = await tx.query<{ id: string; contractor_id: string; status: string }>(
        `SELECT id, contractor_id, status FROM supply.technicians
         WHERE user_id = $1 AND status IN ('ACTIVE', 'SUSPENDED') ORDER BY id LIMIT 50`,
        [userId],
      );
      return Object.freeze(
        rows.map((r) =>
          Object.freeze({ id: r.id, contractorId: r.contractor_id, status: r.status }),
        ),
      );
    },

    async ensureServiceProfile(tx: Transaction, technicianId: string): Promise<ServiceProfile> {
      const operation = 'ensureServiceProfile';
      assertTransaction(tx, operation);
      assertThat(isUuid(technicianId), operation, 'technicianId', 'a lowercase uuid');
      await lockTechnician(tx, technicianId);
      await write(
        tx,
        `INSERT INTO supply.service_profiles (technician_id) VALUES ($1)
         ON CONFLICT ON CONSTRAINT service_profiles_technician_key DO NOTHING`,
        [technicianId],
      );
      const row = (
        await tx.query<ProfileRow>(
          `SELECT ${PROFILE_COLUMNS} FROM supply.service_profiles WHERE technician_id = $1`,
          [technicianId],
        )
      ).rows[0];
      if (row === undefined) throw new Error(`${operation}: the profile cannot be read`);
      return toProfile(row);
    },

    async replaceSkills(tx: Transaction, at, skillIds) {
      const operation = 'replaceSkills';
      assertTransaction(tx, operation);
      assertList(skillIds, isUuid, operation, 'skillIds', 'lowercase uuids');
      const version = await claimVersion(tx, at, operation);
      const { technicianId } = at;
      await write(tx, 'DELETE FROM supply.technician_skills WHERE technician_id = $1', [
        technicianId,
      ]);
      for (const skillId of new Set(skillIds)) {
        await write(
          tx,
          'INSERT INTO supply.technician_skills (technician_id, skill_id) VALUES ($1, $2)',
          [technicianId, skillId],
        );
      }
      return version;
    },

    async replaceEquipment(tx: Transaction, at, codes) {
      const operation = 'replaceEquipment';
      assertTransaction(tx, operation);
      assertList(codes, isCode, operation, 'codes', 'upper-case codes');
      const version = await claimVersion(tx, at, operation);
      const { technicianId } = at;
      await write(tx, 'DELETE FROM supply.equipment_expertise WHERE technician_id = $1', [
        technicianId,
      ]);
      for (const code of new Set(codes)) {
        await write(
          tx,
          'INSERT INTO supply.equipment_expertise (technician_id, equipment_code) VALUES ($1, $2)',
          [technicianId, code],
        );
      }
      return version;
    },

    async replacePreferences(tx: Transaction, at, codes) {
      const operation = 'replacePreferences';
      assertTransaction(tx, operation);
      assertList(codes, isCode, operation, 'codes', 'upper-case codes');
      const version = await claimVersion(tx, at, operation);
      const { technicianId } = at;
      await write(tx, 'DELETE FROM supply.job_preferences WHERE technician_id = $1', [
        technicianId,
      ]);
      for (const code of new Set(codes)) {
        await write(
          tx,
          'INSERT INTO supply.job_preferences (technician_id, preference_code) VALUES ($1, $2)',
          [technicianId, code],
        );
      }
      return version;
    },

    async replaceMinimumTickets(tx: Transaction, at, tradeIds) {
      const operation = 'replaceMinimumTickets';
      assertTransaction(tx, operation);
      assertList(
        tradeIds,
        (id) => id === null || isUuid(id),
        operation,
        'tradeIds',
        'uuids or null',
      );
      const version = await claimVersion(tx, at, operation);
      const { technicianId } = at;
      await write(tx, 'DELETE FROM supply.minimum_tickets WHERE technician_id = $1', [
        technicianId,
      ]);
      for (const tradeId of new Set(tradeIds)) {
        await write(
          tx,
          'INSERT INTO supply.minimum_tickets (technician_id, trade_id) VALUES ($1, $2)',
          [technicianId, tradeId],
        );
      }
      return version;
    },

    async replaceAvailability(tx: Transaction, at, windows) {
      const operation = 'replaceAvailability';
      assertTransaction(tx, operation);
      assertList<AvailabilityWindow>(
        windows,
        (w) => isRecord(w) && isDate(w.startsAt) && isDate(w.endsAt),
        operation,
        'windows',
        'dated windows',
      );
      const version = await claimVersion(tx, at, operation);
      const { technicianId } = at;
      await write(tx, 'DELETE FROM supply.availability WHERE technician_id = $1', [technicianId]);
      for (const window of windows) {
        await write(
          tx,
          'INSERT INTO supply.availability (technician_id, starts_at, ends_at) VALUES ($1, $2, $3)',
          [technicianId, window.startsAt, window.endsAt],
        );
      }
      return version;
    },

    async recordTraining(tx: Transaction, input: NewTrainingRecord): Promise<TrainingRecord> {
      const operation = 'recordTraining';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      assertThat(isCode(input.trainingCode), operation, 'trainingCode', 'an upper-case code');
      assertThat(isDate(input.completedAt), operation, 'completedAt', 'a Date');
      assertThat(isUuid(input.recordedByUserId), operation, 'recordedByUserId', 'a lowercase uuid');
      await lockTechnician(tx, input.technicianId);
      const { rows } = await write<TrainingRow>(
        tx,
        `INSERT INTO supply.training_records
           (technician_id, training_code, completed_at, recorded_by_user_id)
         VALUES ($1, $2, $3, $4) RETURNING ${TRAINING_COLUMNS}`,
        [input.technicianId, input.trainingCode, input.completedAt, input.recordedByUserId],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toTraining(row);
    },

    async recordBackgroundCheck(
      tx: Transaction,
      input: NewBackgroundCheck,
    ): Promise<BackgroundCheck> {
      const operation = 'recordBackgroundCheck';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.technicianId), operation, 'technicianId', 'a lowercase uuid');
      assertThat(isToken(input.providerKey), operation, 'providerKey', 'a lower-case token');
      const reference = input.providerReference ?? null;
      assertThat(
        reference === null || isText(reference, 256),
        operation,
        'providerReference',
        'text of 1 to 256 characters or null',
      );
      assertThat(isCode(input.outcomeCode), operation, 'outcomeCode', 'an upper-case code');
      assertThat(isDate(input.occurredAt), operation, 'occurredAt', 'a Date');
      await lockTechnician(tx, input.technicianId);
      const { rows } = await write<BackgroundRow>(
        tx,
        `INSERT INTO supply.background_checks
           (technician_id, provider_key, provider_reference, outcome_code, occurred_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${BACKGROUND_COLUMNS}`,
        [input.technicianId, input.providerKey, reference, input.outcomeCode, input.occurredAt],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`${operation}: the inserted row cannot be read`);
      return toBackground(row);
    },
  });
}

export const technicianRepository: TechnicianRepository = createTechnicianRepository();
