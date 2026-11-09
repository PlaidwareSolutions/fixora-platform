import type { Transaction } from '@fixora/platform-database';

import type { EligibilityBlockSubject } from './eligibility-block.js';
import type { ManualOverrideAggregate, NewManualOverride } from './manual-override.js';

/** What `create` answers: the stored override and whether the call was a replay. */
export interface StoredManualOverride {
  readonly override: ManualOverrideAggregate;
  readonly replayed: boolean;
}

/**
 * The Manual override repository (FIX-RISK-012 decision D-1). No method updates or deletes an
 * override.
 */
export interface ManualOverrideRepository {
  /**
   * Inserts an override, or returns the stored one: the insert is `ON CONFLICT DO NOTHING` over the
   * operation id and the one-override-per-block key, and a conflict is compared with the request. An
   * equal override is a replay; an operation id or block already used for a different override is
   * `RISK_WRITE_REJECTED`.
   */
  create(tx: Transaction, input: NewManualOverride): Promise<StoredManualOverride>;
  /** Every override of one subject, newest first, at most `limit`. */
  listForSubject(
    tx: Transaction,
    subject: EligibilityBlockSubject,
    limit: number,
  ): Promise<readonly ManualOverrideAggregate[]>;
}
