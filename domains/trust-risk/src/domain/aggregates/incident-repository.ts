import type { Transaction } from '@fixora/platform-database';

import type { IncidentAggregate, NewIncident } from './incident.js';

/** What `open` answers: the stored incident and whether it already existed. */
export interface OpenedIncident {
  readonly incident: IncidentAggregate;
  /** True when an earlier call with the same operation id stored the same incident. */
  readonly replayed: boolean;
}

/**
 * The Incident repository (FIX-RISK-007 decision D-1), with the conventions of
 * `RiskFindingRepository`. No method changes or deletes an incident.
 */
export interface IncidentRepository {
  /**
   * Inserts an `OPEN` incident, or returns the stored one: the insert is `ON CONFLICT DO NOTHING`
   * on the operation id, and a conflict is compared with the request. An equal incident is a replay;
   * an operation id already used for a different incident is `RISK_WRITE_REJECTED`.
   */
  open(tx: Transaction, input: NewIncident): Promise<OpenedIncident>;
  /** The incident an operation id stored, or `undefined` (the command's replay check, FIX-RISK-007 review NOTE-1). */
  findByOperation(tx: Transaction, operationId: string): Promise<IncidentAggregate | undefined>;
  load(tx: Transaction, id: string): Promise<IncidentAggregate | undefined>;
  /** The incidents of one work order, newest first, at most `limit`. */
  listByWorkOrder(
    tx: Transaction,
    workOrderId: string,
    limit: number,
  ): Promise<readonly IncidentAggregate[]>;
}
