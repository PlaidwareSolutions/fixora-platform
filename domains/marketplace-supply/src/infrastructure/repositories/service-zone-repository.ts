import { type QueryRow, type Transaction, versionedUpdate } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  NewServiceZone,
  ServiceZone,
  ServiceZoneRepository,
  ServiceZoneScope,
} from '../../domain/aggregates/model.js';
import { SUPPLY_CONTRACTOR_NOT_FOUND } from '../../domain/errors/supply-errors.js';
import {
  assertThat,
  isRecord,
  isUuid,
  isVersionNumber,
  isZip,
} from '../../domain/value-objects/checks.js';
import { assertTransaction, translateWriteFailure, write } from './sql.js';

/**
 * Service zones (FIX-SUP-001 decision D-13): a contractor's, or one of its technicians', list of
 * regions and ZIP codes. A set is replaced whole, comparing and bumping the contractor version (D-15).
 * `service_region_id` is an opaque Home Intelligence id; whether it exists is FIX-SUP-002's check.
 */

const COLUMNS = 'id, contractor_id, technician_id, trade_id, service_region_id, postal_code';

interface ZoneRow extends QueryRow {
  readonly id: string;
  readonly contractor_id: string;
  readonly technician_id: string | null;
  readonly trade_id: string | null;
  readonly service_region_id: string | null;
  readonly postal_code: string | null;
}

const toZone = (row: ZoneRow): ServiceZone =>
  Object.freeze({
    id: row.id,
    contractorId: row.contractor_id,
    technicianId: row.technician_id,
    tradeId: row.trade_id,
    serviceRegionId: row.service_region_id,
    postalCode: row.postal_code,
  });

const LIST_SQL = `SELECT ${COLUMNS} FROM supply.service_zones
  WHERE contractor_id = $1 AND technician_id IS NOT DISTINCT FROM $2
  ORDER BY postal_code, service_region_id, trade_id, id`;

const BUMP_SQL = `UPDATE supply.contractors SET updated_at = now(), version = version + 1
  WHERE id = $1 AND version = $2 RETURNING version`;
const SELECT_VERSION_SQL = 'SELECT version FROM supply.contractors WHERE id = $1';

function assertScope(scope: ServiceZoneScope, operation: string): void {
  assertThat(isRecord(scope), operation, 'scope', 'an object');
  assertThat(isUuid(scope.contractorId), operation, 'contractorId', 'a lowercase uuid');
  assertThat(
    scope.technicianId === null || isUuid(scope.technicianId),
    operation,
    'technicianId',
    'a uuid or null',
  );
}

const optionalUuid = (value: unknown): boolean => value === null || isUuid(value);

export function createServiceZoneRepository(): ServiceZoneRepository {
  const listZones = async (tx: Transaction, scope: ServiceZoneScope) => {
    assertTransaction(tx, 'listZones');
    assertScope(scope, 'listZones');
    const { rows } = await tx.query<ZoneRow>(LIST_SQL, [scope.contractorId, scope.technicianId]);
    return Object.freeze(rows.map(toZone));
  };
  return Object.freeze<ServiceZoneRepository>({
    listZones,

    async replaceZones(tx: Transaction, scope, zones: readonly NewServiceZone[]) {
      const operation = 'replaceZones';
      assertTransaction(tx, operation);
      assertScope(scope, operation);
      assertThat(
        isVersionNumber(scope.contractorVersion),
        operation,
        'contractorVersion',
        'a positive integer',
      );
      assertThat(Array.isArray(zones), operation, 'zones', 'a list');
      for (const zone of zones) {
        assertThat(isRecord(zone), operation, 'zone', 'an object');
        assertThat(optionalUuid(zone.tradeId), operation, 'tradeId', 'a uuid or null');
        assertThat(
          optionalUuid(zone.serviceRegionId),
          operation,
          'serviceRegionId',
          'a uuid or null',
        );
        assertThat(
          zone.postalCode === null || isZip(zone.postalCode),
          operation,
          'postalCode',
          'five digits or null',
        );
      }
      let outcome;
      try {
        outcome = await versionedUpdate(tx, {
          update: { sql: BUMP_SQL, params: [scope.contractorId, scope.contractorVersion] },
          current: { sql: SELECT_VERSION_SQL, params: [scope.contractorId] },
        });
      } catch (error) {
        throw translateWriteFailure(error);
      }
      if (outcome.outcome === 'not-found') throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
      await write(
        tx,
        `DELETE FROM supply.service_zones
         WHERE contractor_id = $1 AND technician_id IS NOT DISTINCT FROM $2`,
        [scope.contractorId, scope.technicianId],
      );
      for (const zone of zones) {
        await write(
          tx,
          `INSERT INTO supply.service_zones
             (contractor_id, technician_id, trade_id, service_region_id, postal_code)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            scope.contractorId,
            scope.technicianId,
            zone.tradeId,
            zone.serviceRegionId,
            zone.postalCode,
          ],
        );
      }
      return Object.freeze({
        zones: await listZones(tx, scope),
        contractorVersion: outcome.version,
      });
    },
  });
}

export const serviceZoneRepository: ServiceZoneRepository = createServiceZoneRepository();
