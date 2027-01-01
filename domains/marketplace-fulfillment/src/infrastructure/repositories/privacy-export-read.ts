import type { Transaction } from '@fixora/platform-database';

import { assertThat, isUuid } from '../../domain/value-objects/checks.js';
import {
  type ServiceRequestState,
  isServiceRequestState,
} from '../../domain/value-objects/vocabulary.js';
import { assertTransaction } from './sql.js';

/** One request of the person whose copy is made (FIX-PROD-005 plan section 17). */
export interface OwnRequest {
  readonly id: string;
  readonly propertyId: string;
  readonly tradeCode: string;
  readonly postalCode: string | null;
  readonly requestedAt: Date;
  readonly state: ServiceRequestState;
  readonly stateChangedAt: Date;
}

/** Every request this person made, oldest first. No page: a copy is never cut short in silence. */
export async function listOwnRequests(
  tx: Transaction,
  userId: string,
): Promise<readonly OwnRequest[]> {
  const operation = 'listOwnRequests';
  assertTransaction(tx, operation);
  assertThat(isUuid(userId), operation, 'userId', 'a lowercase uuid');
  const { rows } = await tx.query<{
    id: string;
    property_id: string;
    trade_code: string;
    postal_code: string | null;
    requested_at: Date;
    state: string;
    state_changed_at: Date;
  }>(
    `SELECT id, property_id, trade_code, postal_code, requested_at, state, state_changed_at
       FROM fulfillment.service_requests WHERE requester_user_id = $1 ORDER BY requested_at, id`,
    [userId],
  );
  return Object.freeze(
    rows.map((row) => {
      if (!isServiceRequestState(row.state)) throw new Error(`${operation}: an unknown state`);
      return Object.freeze({
        id: row.id,
        propertyId: row.property_id,
        tradeCode: row.trade_code,
        postalCode: row.postal_code,
        requestedAt: row.requested_at,
        state: row.state,
        stateChangedAt: row.state_changed_at,
      });
    }),
  );
}
