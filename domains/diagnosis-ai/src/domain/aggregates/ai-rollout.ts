import type { Transaction } from '@fixora/platform-database';

import type {
  AiPurpose,
  AiRolloutEnvironment,
  AiRolloutKind,
  AiRolloutStatus,
} from '../value-objects/ai-rollout.js';
import type { ModelVersion, PromptVersion, RuleVersion } from './model.js';

/**
 * The AI rollout record and the version registrations of FIX-DIAG-011 (plan D-1 to D-8).
 * Domain-private like `model.ts`: every repository method takes the caller's `Transaction` and opens
 * none; the repositories write no audit row and no event (the commands write the audit rows).
 */

/** A registration and whether it wrote the record now (`false`: the identical record existed). */
export interface Registered<T> {
  readonly record: T;
  readonly created: boolean;
}

/** The registrations with their outcome, and the bounded list of the staff read. */
export interface VersionRegistrations {
  registerModelVersion(
    tx: Transaction,
    input: Pick<ModelVersion, 'providerKey' | 'modelKey' | 'versionLabel'>,
  ): Promise<Registered<ModelVersion>>;
  registerPromptVersion(
    tx: Transaction,
    input: Pick<PromptVersion, 'promptKey' | 'versionNumber' | 'contentChecksum'>,
  ): Promise<Registered<PromptVersion>>;
  registerRuleVersion(
    tx: Transaction,
    input: Pick<RuleVersion, 'ruleKey' | 'versionNumber' | 'contentChecksum'>,
  ): Promise<Registered<RuleVersion>>;
  /** The newest `limit` records of each kind, newest first. */
  listVersions(
    tx: Transaction,
    limit: number,
  ): Promise<{
    readonly models: readonly ModelVersion[];
    readonly prompts: readonly PromptVersion[];
    readonly rules: readonly RuleVersion[];
  }>;
}

export interface AiRollout {
  readonly id: string;
  readonly environment: AiRolloutEnvironment;
  readonly purpose: AiPurpose;
  readonly kind: AiRolloutKind;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  readonly baseRolloutId: string | null;
  readonly rollbackOfRolloutId: string | null;
  readonly evidenceReference: string;
  readonly status: AiRolloutStatus;
  /** Customer & Identity user ids, by reference only (Data Architecture section 10). */
  readonly proposedBy: string;
  readonly proposedAt: Date;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly supersededAt: Date | null;
  readonly version: number;
  readonly createdAt: Date;
}

export interface NewAiRollout {
  readonly id: string;
  readonly environment: AiRolloutEnvironment;
  readonly purpose: AiPurpose;
  readonly kind: AiRolloutKind;
  readonly modelVersionId: string;
  readonly promptVersionId: string;
  readonly ruleVersionId: string;
  readonly baseRolloutId: string | null;
  readonly rollbackOfRolloutId: string | null;
  readonly evidenceReference: string;
  readonly proposedBy: string;
  readonly proposedAt: Date;
}

/**
 * FIX-DIAG-011 review M-1 (plan D-20): the staff-grant checks the approval runs in its own
 * transaction, bound by the composition root over Customer & Identity's
 * `application.staffGrants.lockActiveStaffGrant` (as FIX-PLAT-010 D-16 does for flags); this domain
 * reads no identity table (ADR-0012 R11). Each answers whether the user holds the permission through
 * an active platform staff grant on an ACTIVE account now, share-locking those grants.
 */
export interface AiRolloutStaffGrants {
  /** The approver's `ai-rollout.decide` (FIX-ID-009 m-A). */
  readonly lockApproverGrant: (tx: Transaction, userId: string) => Promise<boolean>;
  /** The proposer's `ai-rollout.propose` (FIX-ID-009 m-2). */
  readonly proposerStillEligible: (tx: Transaction, userId: string) => Promise<boolean>;
}

/**
 * The rollout repository (plan D-4 to D-8): writes only `diagnosis.ai_rollouts`, in the caller's
 * transaction. A row is inserted `PROPOSED` and moved only by `decide` (to `ACTIVE` or `DECLINED`)
 * and `supersede` (`ACTIVE` to `SUPERSEDED`), each a compare-and-set on the version.
 */
export interface AiRolloutRepository {
  /** `refused` when an open proposal of the environment and purpose already exists (the partial unique index). */
  propose(
    tx: Transaction,
    input: NewAiRollout,
  ): Promise<{ readonly rollout: AiRollout } | { readonly refused: 'ALREADY_PROPOSED' }>;
  get(tx: Transaction, id: string, lock?: boolean): Promise<AiRollout | undefined>;
  getActive(
    tx: Transaction,
    environment: AiRolloutEnvironment,
    purpose: AiPurpose,
    lock?: boolean,
  ): Promise<AiRollout | undefined>;
  /** `undefined` when the stored version is not `expectedVersion` or the row is not `PROPOSED`. */
  decide(
    tx: Transaction,
    input: {
      readonly id: string;
      readonly expectedVersion: number;
      readonly status: 'ACTIVE' | 'DECLINED';
      readonly decidedBy: string;
      readonly decidedAt: Date;
    },
  ): Promise<AiRollout | undefined>;
  /** `undefined` when the stored version is not `expectedVersion` or the row is not `ACTIVE`. */
  supersede(
    tx: Transaction,
    input: { readonly id: string; readonly expectedVersion: number; readonly at: Date },
  ): Promise<AiRollout | undefined>;
  /** Newest first, keyset on `(created_at, id)` of the row named by `after` (same environment and purpose). */
  list(
    tx: Transaction,
    input: {
      readonly environment: AiRolloutEnvironment;
      readonly purpose: AiPurpose;
      readonly limit: number;
      readonly after?: string;
    },
  ): Promise<readonly AiRollout[]>;
}
