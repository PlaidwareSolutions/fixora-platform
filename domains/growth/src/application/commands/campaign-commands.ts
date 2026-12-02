import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type { Campaign, CampaignDecisions, CampaignRun } from '../../domain/aggregates/model.js';
import {
  GROWTH_APPROVER_INELIGIBLE,
  GROWTH_CAMPAIGN_NOT_DRAFT,
  GROWTH_DRAFTER_UNKNOWN,
  GROWTH_PROPOSER_INELIGIBLE,
} from '../../domain/errors/growth-application-errors.js';
import {
  GROWTH_AUDIENCE_DEFINITION_NOT_FOUND,
  GROWTH_CAMPAIGN_NOT_FOUND,
  GROWTH_CAMPAIGN_VERSION_NOT_FOUND,
} from '../../domain/errors/growth-errors.js';
import {
  type CampaignMove,
  approveCampaign,
  completeCampaign,
  pauseCampaign,
  startCampaignRun,
  validateCampaign,
} from '../../domain/state-machines/campaign-operations.js';
import {
  RUN_FAILURE_CODES,
  type RunFailureCode,
  isOpenRun,
  precondition,
} from '../../domain/state-machines/common.js';
import { assertCampaignTypeDecided } from '../../domain/state-machines/invariant-rules.js';
import {
  isCode,
  isDisplayName,
  isUuid,
  isVersionNumber,
} from '../../domain/value-objects/checks.js';
import { TRIGGER_TYPES } from '../../domain/value-objects/vocabulary.js';
import { type CampaignView, toCampaignView } from '../queries/dto.js';
import {
  type CommandResult,
  type GrowthRuntime,
  type SystemActor,
  type UserActor,
  auditChange,
  isReason,
  observed,
  publish,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';

/** FIX-GROW-004 D-2: the record a creation hands the event writer (a creation is not a machine move). */
const CREATION_RECORD = Object.freeze({ aggregate: 'Campaign', operation: 'createCampaign' });

/**
 * The campaign commands of FIX-GROW-002 (specification section 7; plan D-2 to D-8, D-14). Each
 * follows the section 7 order: the route authenticated the actor and authorised its own key before
 * the transaction opened; the command reads its input, loads the campaign, compares the expected
 * version (FIX-API-004), applies the FIX-GROW-003 operation (which evaluates the founder-decided
 * rules: OD-W9-04, OD-W9-06, OD-W9-07, invariant 6), saves the minted change under the version it
 * read, records what the step decided, and audits with the reason, all in the caller's transaction.
 * A refusal writes nothing. Since FIX-GROW-004 Part A (D-2) every save hands its record to the event
 * writer in the same transaction: `CAMPAIGN_CREATED`, `CAMPAIGN_SCHEDULED` and `CAMPAIGN_RUN_STARTED`
 * are appended to the outbox; a validation, pause or completion announces none (section 9 names none).
 */

export type CampaignCommandResult = CommandResult<CampaignView>;

/** The one trigger a version may have (OD-W9-04 (i): staff pick the date of each run). */
const STAFF_SCHEDULED = TRIGGER_TYPES[0];

interface CampaignTarget {
  readonly actor: unknown;
  readonly campaignId: unknown;
  /** The campaign's `version` the caller read (FIX-API-004). */
  readonly expectedVersion: unknown;
  readonly reason: unknown;
}

function readTarget(
  input: CampaignTarget,
  operation: string,
  invalid: string[] = [],
): { actor: UserActor; campaignId: string; expectedVersion: number; reason: string } {
  const actor = userActor(input.actor, operation);
  if (!isUuid(input.campaignId)) invalid.push('campaign_id');
  if (!isVersionNumber(input.expectedVersion)) invalid.push('expected_version');
  if (!isReason(input.reason)) invalid.push('reason');
  if (invalid.length > 0) throw requestInvalid(invalid);
  return {
    actor,
    campaignId: input.campaignId as string,
    expectedVersion: input.expectedVersion as number,
    reason: input.reason as string,
  };
}

/** Not found, then a stale version, before any rule. */
async function loadForCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  campaignId: string,
  expectedVersion: number,
): Promise<Campaign> {
  const found = await runtime.repositories.campaigns.loadCampaign(tx, campaignId);
  if (found === undefined) throw new AppError(GROWTH_CAMPAIGN_NOT_FOUND);
  requireExpectedVersion(found.version, expectedVersion);
  return found;
}

async function decisionsOf(
  runtime: GrowthRuntime,
  tx: Transaction,
  campaignId: string,
): Promise<CampaignDecisions> {
  const decisions = await runtime.repositories.campaigns.loadCampaignDecisions(tx, campaignId);
  if (decisions === undefined) throw new AppError(GROWTH_CAMPAIGN_NOT_FOUND);
  return decisions;
}

/** The campaign as the command leaves it, for the answer. */
export async function campaignView(
  runtime: GrowthRuntime,
  tx: Transaction,
  campaignId: string,
): Promise<CampaignView> {
  const { campaigns, runs } = runtime.repositories;
  const campaign = await campaigns.loadCampaign(tx, campaignId);
  if (campaign === undefined) throw new AppError(GROWTH_CAMPAIGN_NOT_FOUND);
  const decisions = await decisionsOf(runtime, tx, campaignId);
  const versions = await campaigns.listVersions(tx, campaignId);
  const contents = [];
  for (const version of versions) {
    const loaded = await campaigns.loadVersionContents(tx, version.id);
    if (loaded !== undefined) contents.push(loaded);
  }
  return toCampaignView(campaign, decisions, contents, await runs.listRuns(tx, campaignId));
}

const stateVersion = (c: Campaign): { state: string; version: number } => ({
  state: c.state,
  version: c.version,
});

/** Saves the minted move under the version and state it read (FIX-GROW-003 D-2, review m-2). */
function save(runtime: GrowthRuntime, tx: Transaction, move: CampaignMove): Promise<Campaign> {
  return runtime.repositories.campaigns.saveCampaignState(tx, move.change);
}

// CreateCampaign ----------------------------------------------------------------------------------

export interface CreateCampaignInput {
  readonly actor: unknown;
  /** The new campaign's id: minted once per handler run by the route. */
  readonly campaignId: unknown;
  readonly campaignType: unknown;
  readonly displayName: unknown;
  readonly reason: unknown;
}

/** `CreateCampaign`: a `DRAFT` of the one decided type (OD-W9-04 (i)), its drafter recorded. */
export function createCampaignCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: CreateCampaignInput,
): Promise<CampaignCommandResult> {
  const name = 'CreateCampaign';
  const actor = userActor(input.actor, name);
  const id = isUuid(input.campaignId) ? input.campaignId : undefined;
  return observed(runtime, name, { type: 'Campaign', id }, async () => {
    const invalid: string[] = [];
    if (id === undefined) invalid.push('campaign_id');
    if (!isCode(input.campaignType)) invalid.push('campaign_type');
    if (!isDisplayName(input.displayName)) invalid.push('display_name');
    if (!isReason(input.reason)) invalid.push('reason');
    if (invalid.length > 0 || id === undefined) throw requestInvalid(invalid);
    // OD-W9-04 (i): every other type is "campaign type undecided"
    assertCampaignTypeDecided(input.campaignType);
    const created = await runtime.repositories.campaigns.createCampaign(tx, {
      id,
      campaignType: input.campaignType as Campaign['campaignType'],
      displayName: input.displayName as string,
      createdByUserId: actor.userId,
    });
    // FIX-GROW-004 D-2: CAMPAIGN_CREATED in this transaction
    await publish(runtime, tx, actor, CREATION_RECORD, { campaign: created });
    await auditChange(runtime, tx, {
      actor,
      action: 'growth.campaign.created',
      resource: { type: 'campaign', id: created.id },
      reason: input.reason as string,
      before: null,
      after: { ...stateVersion(created), campaign_type: created.campaignType },
    });
    return { outcome: 'created', aggregateId: id, data: await campaignView(runtime, tx, id) };
  });
}

// CreateCampaignVersion ---------------------------------------------------------------------------

export interface CreateCampaignVersionInput extends CampaignTarget {
  /** The new version's id and its trigger's id: minted once per handler run by the route. */
  readonly campaignVersionId: unknown;
  readonly triggerId: unknown;
  readonly audienceDefinitionId: unknown;
}

/**
 * `CreateCampaignVersion` (D-6): a new version of a `DRAFT` campaign naming an audience definition,
 * with its one `STAFF_SCHEDULED` trigger, written whole in one command by one drafter. No
 * eligibility or suppression rule is accepted: no rule vocabulary is decided (FIX-GROW-001 D-9).
 */
export function createCampaignVersionCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: CreateCampaignVersionInput,
): Promise<CampaignCommandResult> {
  const name = 'CreateCampaignVersion';
  return observed(runtime, name, { type: 'Campaign', id: input.campaignId as string }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.campaignVersionId)) invalid.push('campaign_version_id');
    if (!isUuid(input.triggerId)) invalid.push('trigger_id');
    if (!isUuid(input.audienceDefinitionId)) invalid.push('audience_definition_id');
    const target = readTarget(input, name, invalid);
    const { campaigns, audiences } = runtime.repositories;
    const campaign = await loadForCommand(runtime, tx, target.campaignId, target.expectedVersion);
    if (campaign.state !== 'DRAFT') throw new AppError(GROWTH_CAMPAIGN_NOT_DRAFT);
    const audienceId = input.audienceDefinitionId as string;
    if ((await audiences.loadAudienceDefinition(tx, audienceId)) === undefined) {
      throw new AppError(GROWTH_AUDIENCE_DEFINITION_NOT_FOUND);
    }
    const { value: version, campaignVersion } = await campaigns.createVersion(
      tx,
      campaign.id,
      campaign.version,
      {
        id: input.campaignVersionId as string,
        audienceDefinitionId: audienceId,
        createdByUserId: target.actor.userId,
      },
    );
    const trigger = await campaigns.addVersionTrigger(
      tx,
      campaign.id,
      campaignVersion,
      version.id,
      {
        id: input.triggerId as string,
        triggerType: STAFF_SCHEDULED,
      },
    );
    await auditChange(runtime, tx, {
      actor: target.actor,
      action: 'growth.campaign.version_created',
      resource: { type: 'campaign', id: campaign.id },
      reason: target.reason,
      before: stateVersion(campaign),
      after: {
        state: campaign.state,
        version: trigger.campaignVersion,
        campaign_version_id: version.id,
        version_number: version.versionNumber,
        audience_definition_id: audienceId,
        trigger_type: STAFF_SCHEDULED,
      },
    });
    return {
      outcome: 'created',
      aggregateId: campaign.id,
      data: await campaignView(runtime, tx, campaign.id),
    };
  });
}

// ValidateCampaign --------------------------------------------------------------------------------

export interface ValidateCampaignInput extends CampaignTarget {
  readonly campaignVersionId: unknown;
}

/**
 * `ValidateCampaign` (D-5): `DRAFT -> VALIDATED` for one version of the campaign; the FIX-GROW-003
 * rule applies OD-W9-04, invariant 6 and OD-W9-07 to it. The validated version and the validator
 * (who thereby proposes it for approval, OD-W9-06) are recorded, and the version is frozen from now
 * on (the `*_validated` guards, G-GROW-003-3).
 */
export function validateCampaignCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: ValidateCampaignInput,
): Promise<CampaignCommandResult> {
  const name = 'ValidateCampaign';
  return observed(runtime, name, { type: 'Campaign', id: input.campaignId as string }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.campaignVersionId)) invalid.push('campaign_version_id');
    const target = readTarget(input, name, invalid);
    const { campaigns, audiences } = runtime.repositories;
    const campaign = await loadForCommand(runtime, tx, target.campaignId, target.expectedVersion);
    const contents = await campaigns.loadVersionContents(tx, input.campaignVersionId as string);
    if (contents?.version.campaignId !== campaign.id) {
      throw new AppError(GROWTH_CAMPAIGN_VERSION_NOT_FOUND);
    }
    const audienceId = contents.version.audienceDefinitionId;
    const segments = audienceId === null ? [] : await audiences.listSegments(tx, audienceId);
    const move = validateCampaign(campaign, contents, segments);
    const saved = await save(runtime, tx, move);
    await campaigns.recordValidation(tx, {
      campaignId: campaign.id,
      version: saved.version,
      campaignVersionId: contents.version.id,
      validatedByUserId: target.actor.userId,
    });
    await publish(runtime, tx, target.actor, move.transition, { campaign: saved });
    await auditChange(runtime, tx, {
      actor: target.actor,
      action: 'growth.campaign.validated',
      resource: { type: 'campaign', id: campaign.id },
      reason: target.reason,
      before: stateVersion(campaign),
      after: { ...stateVersion(saved), campaign_version_id: contents.version.id },
    });
    return {
      outcome: 'changed',
      aggregateId: campaign.id,
      data: await campaignView(runtime, tx, campaign.id),
    };
  });
}

// ScheduleCampaign (the approval step) ------------------------------------------------------------

export interface ScheduleCampaignInput extends CampaignTarget {
  readonly campaignVersionId: unknown;
  /** The date staff pick for the run (OD-W9-04 (i)), an RFC 3339 instant. */
  readonly scheduledFor: unknown;
  /** The run's id: minted once per handler run by the route. */
  readonly campaignRunId: unknown;
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function readInstant(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !INSTANT.test(value)) return undefined;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : undefined;
}

/**
 * `ScheduleCampaign` is the approval (FIX-GROW-003 D-4; OD-W9-06, founder round 27: a second staff
 * member, different from the proposer, approves each campaign send, in every environment).
 * `VALIDATED -> SCHEDULED` for the validated version only; refused when the approver drafted any
 * part of it or validated it (`GROWTH_APPROVER_IS_DRAFTER`), or when a part has no recorded drafter
 * (`GROWTH_DRAFTER_UNKNOWN`). Then, in the same transaction (D-8), the approver's
 * `campaign.approve` grant is share-locked and re-read and the proposer must still hold
 * `campaign.draft`. The run is created now with the staff-picked date (D-6), which freezes the
 * version through the `*_run_started` guards, and the approval is recorded.
 */
export function scheduleCampaignCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: ScheduleCampaignInput,
): Promise<CampaignCommandResult> {
  const name = 'ScheduleCampaign';
  return observed(runtime, name, { type: 'Campaign', id: input.campaignId as string }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.campaignVersionId)) invalid.push('campaign_version_id');
    if (!isUuid(input.campaignRunId)) invalid.push('campaign_run_id');
    const scheduledFor = readInstant(input.scheduledFor);
    if (scheduledFor === undefined) invalid.push('scheduled_for');
    const target = readTarget(input, name, invalid);
    if (scheduledFor === undefined) throw requestInvalid(['scheduled_for']);
    // a run is scheduled for the future: a date already past is refused before anything is read
    if (scheduledFor.getTime() <= runtime.clock().getTime()) {
      throw requestInvalid(['scheduled_for']);
    }
    const { campaigns, runs } = runtime.repositories;
    const campaign = await loadForCommand(runtime, tx, target.campaignId, target.expectedVersion);
    const version = await campaigns.loadVersion(tx, input.campaignVersionId as string);
    if (version?.campaignId !== campaign.id) throw new AppError(GROWTH_CAMPAIGN_VERSION_NOT_FOUND);
    const decisions = await decisionsOf(runtime, tx, campaign.id);
    const drafters = await campaigns.listVersionDrafters(tx, version.id);
    if (!drafters.complete) throw new AppError(GROWTH_DRAFTER_UNKNOWN);
    const validated = decisions.validatedVersionId;
    const proposer = decisions.validatedByUserId;
    // a VALIDATED campaign always has its validation recorded; a legacy row without one is refused
    if (campaign.state === 'VALIDATED' && (validated === null || proposer === null)) {
      throw precondition('VERSION_NOT_VALIDATED');
    }
    const move = approveCampaign(campaign, version, validated ?? version.id, {
      campaignVersionId: version.id,
      // the proposer (the validator) is a drafter too: "different from the proposer"
      draftedByUserIds: [
        ...new Set([...drafters.userIds, ...(proposer === null ? [] : [proposer])]),
      ],
      approvedByUserId: target.actor.userId,
    });
    // D-8: the grants, in this transaction, after the second-person check
    if (!(await runtime.ports.staffGrants.lockApproverGrant(tx, target.actor.userId))) {
      throw new AppError(GROWTH_APPROVER_INELIGIBLE);
    }
    if (
      proposer === null ||
      !(await runtime.ports.staffGrants.proposerStillEligible(tx, proposer))
    ) {
      throw new AppError(GROWTH_PROPOSER_INELIGIBLE);
    }
    const saved = await save(runtime, tx, move);
    const { value: run, campaignVersion } = await runs.createRun(tx, campaign.id, saved.version, {
      id: input.campaignRunId as string,
      campaignVersionId: version.id,
      scheduledFor,
    });
    const approval = await campaigns.recordApproval(tx, {
      campaignId: campaign.id,
      version: campaignVersion,
      campaignVersionId: version.id,
      approvedByUserId: target.actor.userId,
    });
    // FIX-GROW-004 D-2: CAMPAIGN_SCHEDULED with the run and the approval as recorded
    await publish(runtime, tx, target.actor, move.transition, {
      campaign: saved,
      run,
      approvedAt: approval.approvedAt,
    });
    await auditChange(runtime, tx, {
      actor: target.actor,
      action: 'growth.campaign.approved',
      resource: { type: 'campaign', id: campaign.id },
      reason: target.reason,
      before: stateVersion(campaign),
      after: {
        state: saved.state,
        version: campaignVersion,
        campaign_version_id: version.id,
        campaign_run_id: run.id,
        scheduled_for: run.scheduledFor.toISOString(),
      },
    });
    return {
      outcome: 'changed',
      aggregateId: campaign.id,
      data: await campaignView(runtime, tx, campaign.id),
    };
  });
}

// StartCampaignRun, PauseCampaign, CompleteCampaign -----------------------------------------------

/** The campaign's one run (FIX-GROW-003 D-6): the run of the approved version, else the newest. */
async function runOf(
  runtime: GrowthRuntime,
  tx: Transaction,
  campaignId: string,
  approvedVersionId: string | null,
): Promise<CampaignRun> {
  const all = await runtime.repositories.runs.listRuns(tx, campaignId);
  const run = all.find((r) => r.campaignVersionId === approvedVersionId) ?? all[all.length - 1];
  if (run === undefined) throw precondition('RUN_NOT_OF_CAMPAIGN');
  return run;
}

/**
 * `StartCampaignRun`: `SCHEDULED -> RUNNING`; the run is the campaign's own, of the approved
 * version, not yet started (FIX-GROW-003 D-4, D-6). The run's start is written in the same
 * transaction. A staff power action (ADR-0014; the route).
 */
export function startCampaignRunCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: CampaignTarget,
): Promise<CampaignCommandResult> {
  const name = 'StartCampaignRun';
  return observed(runtime, name, { type: 'Campaign', id: input.campaignId as string }, async () => {
    const target = readTarget(input, name);
    const campaign = await loadForCommand(runtime, tx, target.campaignId, target.expectedVersion);
    const decisions = await decisionsOf(runtime, tx, campaign.id);
    if (decisions.approvedVersionId === null) throw precondition('RUN_VERSION_NOT_APPROVED');
    const run = await runOf(runtime, tx, campaign.id, decisions.approvedVersionId);
    const move = startCampaignRun(campaign, run, decisions.approvedVersionId);
    const saved = await save(runtime, tx, move);
    const started = await runtime.repositories.runs.recordRunStarted(tx, {
      id: run.id,
      version: run.version,
      at: runtime.clock(),
    });
    // FIX-GROW-004 D-2: CAMPAIGN_RUN_STARTED with the start as recorded
    await publish(runtime, tx, target.actor, move.transition, { campaign: saved, run: started });
    await auditChange(runtime, tx, {
      actor: target.actor,
      action: 'growth.campaign.run_started',
      resource: { type: 'campaign', id: campaign.id },
      reason: target.reason,
      before: stateVersion(campaign),
      after: { ...stateVersion(saved), campaign_run_id: run.id },
    });
    return {
      outcome: 'changed',
      aggregateId: campaign.id,
      data: await campaignView(runtime, tx, campaign.id),
    };
  });
}

/**
 * `PauseCampaign`: `RUNNING -> PAUSED` by staff (cause `STAFF`). Final (FIX-GROW-003 review M-2;
 * G-GROW-003-2). No send request commits after it (the recipient save's share lock, D-7). The
 * pause runs in its own transaction and waits for in-flight send requests (review m-3).
 */
export function pauseCampaignCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: CampaignTarget,
): Promise<CampaignCommandResult> {
  const name = 'PauseCampaign';
  return observed(runtime, name, { type: 'Campaign', id: input.campaignId as string }, async () => {
    const target = readTarget(input, name);
    const campaign = await loadForCommand(runtime, tx, target.campaignId, target.expectedVersion);
    const move = pauseCampaign(campaign, 'STAFF');
    const saved = await save(runtime, tx, move);
    await publish(runtime, tx, target.actor, move.transition, { campaign: saved });
    await auditChange(runtime, tx, {
      actor: target.actor,
      action: 'growth.campaign.paused',
      resource: { type: 'campaign', id: campaign.id },
      reason: target.reason,
      before: stateVersion(campaign),
      after: { ...stateVersion(saved), pause_cause: 'STAFF' },
    });
    return {
      outcome: 'changed',
      aggregateId: campaign.id,
      data: await campaignView(runtime, tx, campaign.id),
    };
  });
}

export { RUN_FAILURE_CODES, type RunFailureCode };

/** The audit action of a run a job paused (OD-W9-24 A: what the named engineer reads). */
export const RUN_FAILED_ACTION = 'growth.campaign.run_failed';

/**
 * `PauseCampaign`'s system path (FIX-GROW-004 D-10; OD-W9-24 A placeholder: "a campaign run that
 * fails stops (`PAUSED`), sends nothing more, and records an audit row"): `RUNNING -> PAUSED` with
 * cause `RUN_FAILED`, by a registered job actor, in its own transaction, saved under the version it
 * read. No route reaches it; no staff reason exists, so the closed failure code is the audit reason.
 * FIX-GROW-006: it writes `CAMPAIGN_RUN_FAILED` about the open run in the same transaction, which
 * the Operations case intake turns into a case; the staff pause above announces nothing.
 * A campaign no longer `RUNNING` answers `unchanged` (a pause or completion got there first).
 */
export function pauseCampaignOnRunFailure(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: {
    readonly actor: SystemActor;
    readonly campaignId: string;
    readonly code: RunFailureCode;
  },
): Promise<CampaignCommandResult> {
  const name = 'PauseCampaign';
  return observed(runtime, name, { type: 'Campaign', id: input.campaignId }, async () => {
    // a caller outside the type system (a job's own wiring) is refused as well
    const actor: { readonly type: unknown; readonly actorId: unknown } = input.actor;
    if (actor.type !== 'system' || !isUuid(actor.actorId)) {
      throw new TypeError(`${name}: the run-failure pause is a registered system actor's`);
    }
    if (!(RUN_FAILURE_CODES as readonly string[]).includes(input.code)) {
      throw new TypeError(`${name}: a closed run-failure code is required`);
    }
    if (!isUuid(input.campaignId)) throw requestInvalid(['campaign_id']);
    const campaign = await runtime.repositories.campaigns.loadCampaign(tx, input.campaignId);
    if (campaign === undefined) throw new AppError(GROWTH_CAMPAIGN_NOT_FOUND);
    if (campaign.state !== 'RUNNING') {
      return {
        outcome: 'unchanged',
        aggregateId: campaign.id,
        data: await campaignView(runtime, tx, campaign.id),
      };
    }
    const move = pauseCampaign(campaign, 'RUN_FAILED');
    const saved = await save(runtime, tx, move);
    // FIX-GROW-006: CAMPAIGN_RUN_FAILED in this transaction, about the open run. A RUNNING
    // campaign always has one (StartCampaignRun records its start with the move); none is a fault
    // that rolls the pause back and fails the job run, never a pause nobody hears of
    const runs = await runtime.repositories.runs.listRuns(tx, campaign.id);
    const run = runs.find(isOpenRun);
    if (run === undefined) throw new Error(`${name}: a RUNNING campaign has no open run`);
    await publish(
      runtime,
      tx,
      input.actor,
      { aggregate: 'Campaign', operation: 'pauseCampaignOnRunFailure' },
      { campaign: saved, run, failureCode: input.code },
    );
    await auditChange(runtime, tx, {
      actor: input.actor,
      action: RUN_FAILED_ACTION,
      resource: { type: 'campaign', id: campaign.id },
      reason: input.code,
      before: stateVersion(campaign),
      after: { ...stateVersion(saved), pause_cause: 'RUN_FAILED', failure_code: input.code },
    });
    return {
      outcome: 'changed',
      aggregateId: campaign.id,
      data: await campaignView(runtime, tx, campaign.id),
    };
  });
}

/**
 * `CompleteCampaign` (the complete step FIX-GROW-003 hands to this row, D-3): `RUNNING` or `PAUSED`
 * to `COMPLETED`; the open run's end is written in the same transaction.
 */
export function completeCampaignCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: CampaignTarget,
): Promise<CampaignCommandResult> {
  const name = 'CompleteCampaign';
  return observed(runtime, name, { type: 'Campaign', id: input.campaignId as string }, async () => {
    const target = readTarget(input, name);
    const campaign = await loadForCommand(runtime, tx, target.campaignId, target.expectedVersion);
    const decisions = await decisionsOf(runtime, tx, campaign.id);
    const all = await runtime.repositories.runs.listRuns(tx, campaign.id);
    const open = all.find(isOpenRun);
    const run = open ?? (await runOf(runtime, tx, campaign.id, decisions.approvedVersionId));
    const move = completeCampaign(campaign, run);
    const saved = await save(runtime, tx, move);
    await publish(runtime, tx, target.actor, move.transition, { campaign: saved });
    await runtime.repositories.runs.recordRunEnded(tx, {
      id: run.id,
      version: run.version,
      at: runtime.clock(),
    });
    await auditChange(runtime, tx, {
      actor: target.actor,
      action: 'growth.campaign.completed',
      resource: { type: 'campaign', id: campaign.id },
      reason: target.reason,
      before: stateVersion(campaign),
      after: { ...stateVersion(saved), campaign_run_id: run.id },
    });
    return {
      outcome: 'changed',
      aggregateId: campaign.id,
      data: await campaignView(runtime, tx, campaign.id),
    };
  });
}
