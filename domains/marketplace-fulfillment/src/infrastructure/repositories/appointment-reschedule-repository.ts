import type { Transaction } from '@fixora/platform-database';

import {
  type AppointmentRescheduleRepository,
  RESCHEDULE_SIDES,
  type RescheduleSide,
} from '../../domain/aggregates/model.js';
import { assertThat, isDate, isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { assertTransaction, write } from './sql.js';

/**
 * The reschedule record (0046, append only): which side retired an appointment for a replacement.
 * "Each side may reschedule twice" (founder round 12, OD-W4-04 A) is counted from it, under the
 * request claim; the allowance itself is a versioned policy value, never stored here.
 */
const isSide = (value: unknown): value is RescheduleSide =>
  typeof value === 'string' && (RESCHEDULE_SIDES as readonly string[]).includes(value);

export function createAppointmentRescheduleRepository(): AppointmentRescheduleRepository {
  return Object.freeze<AppointmentRescheduleRepository>({
    async recordReschedule(tx: Transaction, input) {
      const operation = 'recordReschedule';
      assertTransaction(tx, operation);
      assertThat(isRecord(input), operation, 'input', 'an object');
      assertThat(isUuid(input.serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(
        isUuid(input.supersededAppointmentId),
        operation,
        'supersededAppointmentId',
        'a lowercase uuid',
      );
      assertThat(
        isUuid(input.replacementAppointmentId),
        operation,
        'replacementAppointmentId',
        'a lowercase uuid',
      );
      assertThat(isSide(input.side), operation, 'side', 'a known side');
      assertThat(isUuid(input.actorUserId), operation, 'actorUserId', 'a lowercase uuid');
      assertThat(isDate(input.requestedAt), operation, 'requestedAt', 'a valid Date');
      await write(
        tx,
        `INSERT INTO fulfillment.appointment_reschedules
           (service_request_id, superseded_appointment_id, replacement_appointment_id, side,
            actor_user_id, requested_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          input.serviceRequestId,
          input.supersededAppointmentId,
          input.replacementAppointmentId,
          input.side,
          input.actorUserId,
          input.requestedAt,
        ],
      );
    },

    async countBySide(tx: Transaction, serviceRequestId, side) {
      const operation = 'countBySide';
      assertTransaction(tx, operation);
      assertThat(isUuid(serviceRequestId), operation, 'serviceRequestId', 'a lowercase uuid');
      assertThat(isSide(side), operation, 'side', 'a known side');
      const { rows } = await tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM fulfillment.appointment_reschedules
         WHERE service_request_id = $1 AND side = $2`,
        [serviceRequestId, side],
      );
      return Number(rows[0]?.n ?? 0);
    },
  });
}

export const appointmentRescheduleRepository: AppointmentRescheduleRepository =
  createAppointmentRescheduleRepository();
