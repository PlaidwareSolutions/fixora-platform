import { createHash } from 'node:crypto';

import { recordAuditEvent } from '@fixora/platform-audit';
import { MAX_VERSION, type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import type { FlagCatalog } from '../catalog.js';
import { type FlagDefinition, isFlagKey } from '../definition.js';
import { type FlagRule, TARGET_ATTRIBUTES, readFlagRules } from '../state.js';
import {
  FEATURE_FLAG_NOT_DECLARED,
  FEATURE_FLAG_REASON_REQUIRED,
  FEATURE_FLAG_REQUEST_INVALID,
  FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED,
  FEATURE_FLAG_ROLLOUT_NOT_FOUND,
  FEATURE_FLAG_SECOND_PERSON_REQUIRED,
  FEATURE_FLAG_TRANSITION_NOT_ALLOWED,
  FEATURE_FLAG_PROPOSER_INELIGIBLE,
  FEATURE_FLAG_APPROVER_INELIGIBLE,
} from './errors.js';
import { type FlagRollout, type StoredFlagState, flagStore } from './repository.js';

/**
 * The governed write path of the flag store (FIX-PLAT-010 D-6 to D-8; founder round 27, OD-W9-18:
 * option A as adopted and the founder's second person). A flag's state changes in two steps by two
 * people, as a staff role change does (FIX-ID-009, OD-W8-04 B):
 *
 * - `proposeFlagRollout` records the intent (`PROPOSED`) against the version the proposer read
 *   (`expected_version`, absent for a flag with no state): new rules (`change`) or the rules of the
 *   version before the current one (`rollback`). Nothing any process resolves changes.
 * - `approveFlagRollout` refuses the proposer (`FEATURE_FLAG_SECOND_PERSON_REQUIRED`), an approver
 *   whose own decide grant ended (`FEATURE_FLAG_APPROVER_INELIGIBLE`), a proposer who may no longer
 *   propose (`FEATURE_FLAG_PROPOSER_INELIGIBLE`, as FIX-ID-009 review m-2) and a stale proposal
 *   (the flag moved since: `VERSION_CONFLICT`), then marks the rollout `APPROVED` and
 *   appends its rules as the flag's next version, in one transaction. A rollback is therefore a new
 *   version too: history is never rewritten.
 * - `declineFlagRollout` closes a proposal without applying it; the proposer may withdraw their own.
 *
 * Each step needs a reason and writes one audit row (the reason, the expected and new versions, and
 * a digest of the rules); no canonical event is published (OD-W9-18 A). Only a flag in the catalog
 * (declared in code) is accepted. Authorisation happened before, in the route pipeline: only
 * `platform_admin` holds the three keys.
 */

export const FLAG_AUDIT_RESOURCE = 'feature_flag_rollout';
export const FLAG_AUDIT_ACTIONS = Object.freeze({
  propose: 'platform.feature_flag.propose',
  approve: 'platform.feature_flag.approve',
  decline: 'platform.feature_flag.decline',
} as const);

/** The longest reason, as `platform.audit_events` keeps it (`MAX_AUDIT_REASON_LENGTH`). */
const MAX_REASON_LENGTH = 1000;
const CONTROL_CHARACTER = /\p{Cc}/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface FlagActor {
  readonly type: 'user';
  readonly userId: string;
}

export interface ProposeFlagRolloutInput {
  readonly actor: FlagActor;
  readonly flagKey: string;
  /** `{ kind: 'change', expected_version?, rules, reason }` or `{ kind: 'rollback', expected_version, reason }`. */
  readonly body: unknown;
}

export interface DecideFlagRolloutInput {
  readonly actor: FlagActor;
  readonly flagKey: string;
  readonly rolloutId: string;
  /** `{ reason }`. */
  readonly body: unknown;
}

export interface FlagRolloutDto {
  readonly feature_flag_rollout_id: string;
  readonly flag_key: string;
  readonly kind: 'change' | 'rollback';
  readonly expected_version: number;
  readonly rules: readonly FlagRule[];
  readonly restores_version: number | null;
  readonly status: 'PROPOSED' | 'APPROVED' | 'DECLINED';
  readonly proposed_by: string;
  readonly proposed_at: string;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly applied_version: number | null;
  readonly version: number;
}

export interface FlagCommandResult {
  readonly outcome: 'created' | 'changed';
  readonly data: FlagRolloutDto;
}

export function rolloutDto(rollout: FlagRollout): FlagRolloutDto {
  return Object.freeze({
    feature_flag_rollout_id: rollout.id,
    flag_key: rollout.flag,
    kind: rollout.kind === 'CHANGE' ? 'change' : 'rollback',
    expected_version: rollout.baseVersion,
    rules: rollout.rules,
    restores_version: rollout.restoresVersion,
    status: rollout.status,
    proposed_by: rollout.proposedBy,
    proposed_at: rollout.proposedAt.toISOString(),
    decided_by: rollout.decidedBy,
    decided_at: rollout.decidedAt === null ? null : rollout.decidedAt.toISOString(),
    applied_version: rollout.appliedVersion,
    version: rollout.version,
  });
}

function requestInvalid(
  fields: readonly string[],
  unknownFields: readonly string[] = [],
): AppError {
  return new AppError(FEATURE_FLAG_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
    unknownFields,
  });
}

/** The body's own keys, each allowed; an unknown key is named. */
function readBody(value: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw requestInvalid(['body']);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw requestInvalid(unknown, unknown);
  return value;
}

function readReason(body: Readonly<Record<string, unknown>>): string {
  const reason = body.reason;
  if (
    typeof reason !== 'string' ||
    reason.trim() === '' ||
    reason.length > MAX_REASON_LENGTH ||
    CONTROL_CHARACTER.test(reason)
  ) {
    throw new AppError(FEATURE_FLAG_REASON_REQUIRED);
  }
  return reason;
}

/**
 * The version the proposer read (the FIX-API-004 range, 1 to `MAX_VERSION`), absent only when they
 * read no state: then 0, the base of the first version (as a message template's first version,
 * FIX-ENG-002).
 */
function readExpectedVersion(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value >= MAX_VERSION) {
    throw requestInvalid(['expected_version']);
  }
  return value;
}

function assertActor(value: unknown, operation: string): FlagActor {
  if (isRecord(value) && value.type === 'user' && typeof value.userId === 'string') {
    if (UUID.test(value.userId)) return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError(`${operation}: actor must be { type: 'user', userId } with a uuid`);
}

/** The declared flag, or 404; a key outside the grammar is the caller's malformed path. */
function declared(catalog: FlagCatalog, key: unknown): FlagDefinition {
  if (!isFlagKey(key)) throw requestInvalid(['flag_key']);
  const flag = catalog.get(key);
  if (flag === undefined) throw new AppError(FEATURE_FLAG_NOT_DECLARED);
  return flag;
}

/** Rules in one canonical order (target attributes in `TARGET_ATTRIBUTES` order), for a digest. */
function canonicalRules(rules: readonly FlagRule[]): unknown[] {
  return rules.map((rule) => {
    const target: Record<string, string> = {};
    for (const name of TARGET_ATTRIBUTES) {
      const value = rule.target[name];
      if (value !== undefined) target[name] = value;
    }
    return rule.enabled && rule.percentage !== undefined
      ? { target, enabled: true, percentage: rule.percentage }
      : { target, enabled: rule.enabled };
  });
}

/** The SHA-256 of the canonical rules: the audit row names the rules without copying them. */
export function rulesDigest(rules: readonly FlagRule[]): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalRules(rules)), 'utf8')
    .digest('hex');
}

function stateSummary(
  state: StoredFlagState | undefined,
): Readonly<Record<string, string | number | null>> {
  return state === undefined
    ? { version: 0, rule_count: 0, rules_sha256: null }
    : {
        version: state.version,
        rule_count: state.rules.length,
        rules_sha256: rulesDigest(state.rules),
      };
}

function rolloutSummary(rollout: FlagRollout): Readonly<Record<string, string | number | null>> {
  return {
    flag: rollout.flag,
    kind: rollout.kind,
    expected_version: rollout.baseVersion,
    restores_version: rollout.restoresVersion,
    status: rollout.status,
    applied_version: rollout.appliedVersion,
    rule_count: rollout.rules.length,
    rules_sha256: rulesDigest(rollout.rules),
  };
}

function conflict(current: number): AppError {
  return new AppError(VERSION_CONFLICT, { details: { current_version: current } });
}

/**
 * The staff-grant check the approval needs (FIX-PLAT-010 D-16), supplied by the composition root
 * from Customer & Identity: this package reads no identity table (ADR-0012 R11). Each call runs in
 * the approval transaction and share-locks the user's active platform staff grants of the
 * permission (an ACTIVE, not erased account), so a racing revocation of the same grant waits for
 * the approval or is refused; it answers whether any such grant exists.
 */
export interface FlagStaffGrants {
  /** The approver still holds the decide permission (FIX-ID-009 review m-A). */
  lockApproverGrant(tx: Transaction, userId: string): Promise<boolean>;
  /** The proposer still holds the propose permission (FIX-ID-009 review m-2). */
  proposerStillEligible(tx: Transaction, userId: string): Promise<boolean>;
}

export interface FlagCommands {
  proposeFlagRollout(tx: Transaction, input: ProposeFlagRolloutInput): Promise<FlagCommandResult>;
  approveFlagRollout(tx: Transaction, input: DecideFlagRolloutInput): Promise<FlagCommandResult>;
  declineFlagRollout(tx: Transaction, input: DecideFlagRolloutInput): Promise<FlagCommandResult>;
}

/** The three commands over one catalog; each runs in the caller's transaction. */
export function createFlagCommands(options: {
  readonly catalog: FlagCatalog;
  readonly staffGrants: FlagStaffGrants;
}): FlagCommands {
  const { catalog, staffGrants } = options;
  if (
    !isRecord(staffGrants) ||
    typeof staffGrants.lockApproverGrant !== 'function' ||
    typeof staffGrants.proposerStillEligible !== 'function'
  ) {
    throw new TypeError('createFlagCommands: staffGrants must be a FlagStaffGrants port');
  }

  async function proposeFlagRollout(
    tx: Transaction,
    input: ProposeFlagRolloutInput,
  ): Promise<FlagCommandResult> {
    if (!isRecord(input)) throw new TypeError('ProposeFlagRollout: input must be an object');
    const actor = assertActor(input.actor, 'ProposeFlagRollout');
    const raw: unknown = input.body;
    const kind = isRecord(raw) ? raw.kind : undefined;
    if (kind !== 'change' && kind !== 'rollback') {
      readBody(raw, ['kind', 'expected_version', 'rules', 'reason']);
      throw requestInvalid(['kind']);
    }
    const body =
      kind === 'change'
        ? readBody(raw, ['kind', 'expected_version', 'rules', 'reason'])
        : readBody(raw, ['kind', 'expected_version', 'reason']);
    const expected = readExpectedVersion(body.expected_version);
    const proposedRules = kind === 'change' ? readFlagRules(body.rules) : [];
    if (proposedRules === undefined) throw requestInvalid(['rules']);
    const reason = readReason(body);
    const flag = declared(catalog, input.flagKey);

    await flagStore.lockFlag(tx, flag.key);
    const open = await flagStore.openRollouts(tx, [flag.key]);
    if (open.has(flag.key)) throw new AppError(FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED);
    const current = await flagStore.currentState(tx, flag.key);
    const currentVersion = current?.version ?? 0;
    if (expected !== currentVersion) throw conflict(currentVersion);

    let rules: readonly FlagRule[] = proposedRules;
    let restoresVersion: number | null = null;
    if (kind === 'rollback') {
      // the state before the current one; a flag with one version or none has nothing to restore
      const previous =
        currentVersion >= 2 ? await flagStore.stateAt(tx, flag.key, currentVersion - 1) : undefined;
      if (previous === undefined) throw new AppError(FEATURE_FLAG_TRANSITION_NOT_ALLOWED);
      rules = previous.rules;
      restoresVersion = previous.version;
    }
    const rollout = await flagStore.insertRollout(tx, {
      flag: flag.key,
      kind: kind === 'change' ? 'CHANGE' : 'ROLLBACK',
      baseVersion: currentVersion,
      rules,
      restoresVersion,
      proposedBy: actor.userId,
    });
    await recordAuditEvent(tx, {
      actor: { type: 'user', id: actor.userId },
      action: FLAG_AUDIT_ACTIONS.propose,
      resource: { type: FLAG_AUDIT_RESOURCE, id: rollout.id },
      reason,
      before: stateSummary(current),
      after: rolloutSummary(rollout),
    });
    return Object.freeze({ outcome: 'created', data: rolloutDto(rollout) });
  }

  /** The rollout of this flag, locked, still `PROPOSED`. */
  async function openRollout(
    tx: Transaction,
    flag: FlagDefinition,
    rolloutId: unknown,
  ): Promise<FlagRollout> {
    if (typeof rolloutId !== 'string' || !UUID.test(rolloutId)) {
      throw requestInvalid(['feature_flag_rollout_id']);
    }
    await flagStore.lockFlag(tx, flag.key);
    const rollout = await flagStore.lockRollout(tx, rolloutId);
    if (rollout?.flag !== flag.key) throw new AppError(FEATURE_FLAG_ROLLOUT_NOT_FOUND);
    if (rollout.status !== 'PROPOSED') throw new AppError(FEATURE_FLAG_TRANSITION_NOT_ALLOWED);
    return rollout;
  }

  async function approveFlagRollout(
    tx: Transaction,
    input: DecideFlagRolloutInput,
  ): Promise<FlagCommandResult> {
    if (!isRecord(input)) throw new TypeError('ApproveFlagRollout: input must be an object');
    const actor = assertActor(input.actor, 'ApproveFlagRollout');
    const reason = readReason(readBody(input.body, ['reason']));
    const flag = declared(catalog, input.flagKey);
    const rollout = await openRollout(tx, flag, input.rolloutId);
    // founder round 27 (OD-W9-18): a second staff member, different from the proposer
    if (actor.userId === rollout.proposedBy) {
      throw new AppError(FEATURE_FLAG_SECOND_PERSON_REQUIRED);
    }
    // FIX-ID-009 review m-A: the approver's own grant is share-locked and re-read, so two approvals
    // that revoke each other's grants, or an approval and a revocation, serialise
    if (!(await staffGrants.lockApproverGrant(tx, actor.userId))) {
      throw new AppError(FEATURE_FLAG_APPROVER_INELIGIBLE);
    }
    // FIX-ID-009 review m-2: the proposer must still be allowed to propose; otherwise the rollout
    // stays PROPOSED for a decline (the whole transaction rolls back)
    if (!(await staffGrants.proposerStillEligible(tx, rollout.proposedBy))) {
      throw new AppError(FEATURE_FLAG_PROPOSER_INELIGIBLE);
    }
    // the proposal was made against a version; if the flag moved since, it is stale (it stays
    // PROPOSED for a decline: the whole transaction rolls back)
    const current = await flagStore.currentState(tx, flag.key);
    const currentVersion = current?.version ?? 0;
    if (currentVersion !== rollout.baseVersion) throw conflict(currentVersion);
    const applied = rollout.baseVersion + 1;
    const decided = await flagStore.decideRollout(tx, {
      id: rollout.id,
      status: 'APPROVED',
      decidedBy: actor.userId,
      appliedVersion: applied,
    });
    const state = await flagStore.insertState(tx, {
      flag: flag.key,
      version: applied,
      rules: decided.rules,
      rolloutId: decided.id,
    });
    await recordAuditEvent(tx, {
      actor: { type: 'user', id: actor.userId },
      action: FLAG_AUDIT_ACTIONS.approve,
      resource: { type: FLAG_AUDIT_RESOURCE, id: decided.id },
      reason,
      before: { ...stateSummary(current), status: rollout.status },
      after: { ...rolloutSummary(decided), version: state.version },
    });
    return Object.freeze({ outcome: 'changed', data: rolloutDto(decided) });
  }

  async function declineFlagRollout(
    tx: Transaction,
    input: DecideFlagRolloutInput,
  ): Promise<FlagCommandResult> {
    if (!isRecord(input)) throw new TypeError('DeclineFlagRollout: input must be an object');
    const actor = assertActor(input.actor, 'DeclineFlagRollout');
    const reason = readReason(readBody(input.body, ['reason']));
    const flag = declared(catalog, input.flagKey);
    const rollout = await openRollout(tx, flag, input.rolloutId);
    const decided = await flagStore.decideRollout(tx, {
      id: rollout.id,
      status: 'DECLINED',
      decidedBy: actor.userId,
      appliedVersion: null,
    });
    await recordAuditEvent(tx, {
      actor: { type: 'user', id: actor.userId },
      action: FLAG_AUDIT_ACTIONS.decline,
      resource: { type: FLAG_AUDIT_RESOURCE, id: decided.id },
      reason,
      before: { status: rollout.status },
      after: rolloutSummary(decided),
    });
    return Object.freeze({ outcome: 'changed', data: rolloutDto(decided) });
  }

  return Object.freeze({ proposeFlagRollout, approveFlagRollout, declineFlagRollout });
}
