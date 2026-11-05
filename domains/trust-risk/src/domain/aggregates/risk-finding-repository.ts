import type { Transaction } from '@fixora/platform-database';

import type { NewRiskFinding, RiskFindingAggregate, RiskFindingStatus } from './risk-finding.js';

/** What `record` answers: the stored finding and whether it already existed. */
export interface RecordedRiskFinding {
  readonly finding: RiskFindingAggregate;
  /** True when an earlier call (same operation id, or same kind, subject and cause) stored it. */
  readonly replayed: boolean;
}

/** Open findings per severity, for the business-health gauge. */
export interface SeverityCount {
  readonly severity: string;
  readonly count: number;
}

/**
 * The Risk finding repository (FIX-RISK-006 decisions D-1 and D-3), with the conventions of
 * `RetentionHoldRepository`. No method deletes a finding and none changes its content.
 */
export interface RiskFindingRepository {
  /**
   * Inserts an `OPEN` finding, or returns the stored one: the insert is `ON CONFLICT DO NOTHING`
   * over both unique keys (the operation id; the kind, subject and cause), and a conflict is
   * compared with the request. An equal finding is a replay; an operation id already used for a
   * different finding is `RISK_WRITE_REJECTED`.
   */
  record(tx: Transaction, input: NewRiskFinding): Promise<RecordedRiskFinding>;
  load(tx: Transaction, id: string): Promise<RiskFindingAggregate | undefined>;
  /** The `OPEN` and `ACKNOWLEDGED` findings, oldest first, at most `limit`. */
  listQueue(tx: Transaction, limit: number): Promise<readonly RiskFindingAggregate[]>;
  /** The number of findings in the queue statuses, by severity. */
  countQueueBySeverity(tx: Transaction): Promise<readonly SeverityCount[]>;
  /** The number of findings in one status (tests and health). */
  countByStatus(tx: Transaction, status: RiskFindingStatus): Promise<number>;
}
