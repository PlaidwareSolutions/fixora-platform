import type { Transaction } from '@fixora/platform-database';

import type {
  NewRetentionHold,
  RetentionHoldAggregate,
  RetentionHoldRelease,
  RetentionHoldState,
} from './retention-hold.js';
import type { SubjectReference } from '../value-objects/identifiers.js';

/**
 * What `save` writes: the state and the release, present exactly when `RELEASED`
 * (`retention_holds_release_check`). The subject, kind, reason and placement are never written by
 * `save`; the database refuses a change to them. Whether a change is legal is FIX-RISK-003's.
 */
export interface RetentionHoldChanges {
  readonly id: string;
  /** The version the caller read, for `versionedUpdate` (FIX-API-004). */
  readonly version: number;
  readonly state: RetentionHoldState;
  readonly release: RetentionHoldRelease | null;
}

/**
 * The Retention hold repository (FIX-RISK-001, decisions D9 and D11), with the conventions of
 * `PolicyDefinitionRepository`. A stale expected version is the platform `VERSION_CONFLICT`. No
 * method ever deletes a hold, and none expires one.
 */
export interface RetentionHoldRepository {
  /** Inserts an `ACTIVE` hold. */
  place(tx: Transaction, input: NewRetentionHold): Promise<RetentionHoldAggregate>;
  load(tx: Transaction, id: string): Promise<RetentionHoldAggregate | undefined>;
  /** Writes `changes` through `versionedUpdate` and returns the saved hold. */
  save(tx: Transaction, changes: RetentionHoldChanges): Promise<RetentionHoldAggregate>;
  /** True while at least one `ACTIVE` hold names the subject (invariant 9). */
  isHeld(tx: Transaction, subject: SubjectReference): Promise<boolean>;
  /** The `ACTIVE` holds naming the subject, oldest first. */
  listActiveBySubject(
    tx: Transaction,
    subject: SubjectReference,
  ): Promise<readonly RetentionHoldAggregate[]>;
}
