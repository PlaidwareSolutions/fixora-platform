import { createHash } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import type { Campaign, CampaignRun, StateKeyset } from '../../domain/aggregates/model.js';
import { GROWTH_CAMPAIGN_NOT_RUNNING } from '../../domain/errors/growth-application-errors.js';
import { GROWTH_SEND_NOT_PERMITTED } from '../../domain/errors/growth-rule-errors.js';
import { type RunFailureCode, pauseCampaignOnRunFailure } from './campaign-commands.js';
import { evaluateRecipientCommand, requestCampaignSendCommand } from './recipient-commands.js';
import { type GrowthRuntime, type SystemActor, systemActorOf } from './runtime.js';
import { isOpenRun } from '../../domain/state-machines/common.js';
import type { AudienceCandidatesPort } from '../ports/ports.js';

/**
 * The two built Growth jobs of specification section 16 (FIX-GROW-004 Part A plan D-9, D-10 and
 * section 5). Each is a `ScheduledJob`: bounded by its run bound and the stop signal, one recipient
 * per transaction, a failure for one logged with its code while the run goes on (`partial`).
 *
 * - `EvaluateCampaignAudience` (`growth.evaluate-campaign-audience`): for each `RUNNING` campaign
 *   and its open run, read the audience's `OPEN_SERVICE_REGION` segment, create the candidates the
 *   `AudienceCandidates` source returns (one per run and person; none for a person with an erasure
 *   tombstone; a person whose tombstone lands meanwhile is suppressed by the command), then
 *   `EvaluateRecipient` one page of `CANDIDATE` recipients (more while a page leaves one behind).
 * - `ProcessCampaignRecipients` (`growth.process-campaign-recipients`): `RequestCampaignSend` one
 *   page of `ELIGIBLE` recipients of each `RUNNING` campaign (more while a page leaves one
 *   behind), the frequency policy evaluated again for each. While the consent-freshness bound is undecided (G-GROW-003-1) the first refusal
 *   (`CONSENT_FRESHNESS_UNDECIDED`) holds the campaign's step for this run: nothing moves.
 *
 * **Idempotency.** Every step runs under an operation id derived from (job, recipient, state),
 * recorded in `growth.aggregate_operations` in the step's transaction (the class
 * `growth-aggregate-operation` expires it after 30 days) and passed to Trust & Risk as the policy
 * evaluation's operation id: a crashed run replays, a moved recipient is not selected.
 * **Retry.** A step that fails with an `AppError` (a database or port failure) is logged with its
 * code and retried on the next run. **Timeout.** The run bound and the database statement timeout.
 * **Backoff.** The job interval. **Terminal failure.** A contract fault (a `TypeError`: a
 * malformed answer or a broken invariant), or no or a refusing candidate source, pauses the
 * campaign (`PAUSED`, cause `RUN_FAILED`) with one audit row `growth.campaign.run_failed` naming
 * the code; it is never retried. The numbers are engineering settings, never founder values.
 *
 * **Paging (review finding 4).** Campaigns and recipients are read by keyset (state-change instant,
 * id), never only the first page: a run visits every `RUNNING` campaign, page by page, and when a
 * page of recipients holds one that stayed in its state (a step that failed and will be retried)
 * the run reads on past it, so a block of recipients that keep failing never starves the rest; a
 * page that all moved leaves the next to the next run. **Isolation.** Any other failure while one
 * campaign is worked on (a database error creating its candidates, reading its run or its page) is
 * logged with its code and counted (`partial`), and the run goes on with the next campaign.
 */

export const EVALUATE_AUDIENCE_JOB = 'growth.evaluate-campaign-audience';
export const PROCESS_RECIPIENTS_JOB = 'growth.process-campaign-recipients';
export const EVALUATE_AUDIENCE_JOB_NAME = 'growth-evaluate-campaign-audience';
export const PROCESS_RECIPIENTS_JOB_NAME = 'growth-process-campaign-recipients';

export interface GrowthJobSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
  /** Campaigns, recipients and candidates one page loads; a bound on one run, not a business value. */
  readonly pageSize: number;
}

/** The engineering defaults (plan section 5): every 60 s, at most 45 s a run, 100 a page. */
export const DEFAULT_GROWTH_JOB_SETTINGS: GrowthJobSettings = Object.freeze({
  intervalMs: 60_000,
  runBoundMs: 45_000,
  pageSize: 100,
});

const wholeIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

/** Refuses (a `TypeError` naming the setting, never its value) settings the jobs cannot run with. */
export function validateGrowthJobSettings(settings: unknown): GrowthJobSettings {
  const s =
    typeof settings === 'object' && settings !== null ? (settings as Record<string, unknown>) : {};
  const fail = (setting: string): never => {
    throw new TypeError(`growth job settings: ${setting} is invalid`);
  };
  if (!wholeIn(s.intervalMs, 1_000, 3_600_000)) fail('intervalMs');
  if (!wholeIn(s.runBoundMs, 1_000, 600_000)) fail('runBoundMs');
  if (!wholeIn(s.pageSize, 1, 500)) fail('pageSize');
  return Object.freeze({
    intervalMs: s.intervalMs as number,
    runBoundMs: s.runBoundMs as number,
    pageSize: s.pageSize as number,
  });
}

/**
 * A stable operation id (the FIX-ENG-004 shape): the same `(scope, parts)` always gives the same
 * uuid, so a crashed run replays instead of acting twice. Not a secret, not random.
 */
export function derivedOperationId(scope: string, ...parts: readonly string[]): string {
  const hex = createHash('sha256')
    .update(`growth:${scope}:${parts.join(':')}`)
    .digest('hex');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
}

export interface GrowthJobDeps {
  readonly runtime: GrowthRuntime;
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly settings: GrowthJobSettings;
  /** D-9: not composed on `main` (no provider operation); a suite passes a scripted source. */
  readonly audienceCandidates?: AudienceCandidatesPort;
}

interface Tally {
  campaigns: number;
  created: number;
  changed: number;
  unchanged: number;
  held: number;
  failed: number;
  paused: number;
  codes: Set<string>;
}

const newTally = (): Tally => ({
  campaigns: 0,
  created: 0,
  changed: 0,
  unchanged: 0,
  held: 0,
  failed: 0,
  paused: 0,
  codes: new Set(),
});

function result(tally: Tally, interrupted: boolean): JobRunResult {
  return Object.freeze({
    outcome: interrupted ? 'interrupted' : tally.failed > 0 ? 'partial' : 'succeeded',
    summary: {
      campaigns: tally.campaigns,
      created: tally.created,
      changed: tally.changed,
      unchanged: tally.unchanged,
      held: tally.held,
      failed: tally.failed,
      paused: tally.paused,
      error_codes: [...tally.codes].sort(),
    },
  });
}

const stopped = (context: JobRunContext): boolean =>
  context.signal.aborted || context.boundReached();

function warn(runtime: GrowthRuntime, message: string, fields: Record<string, string>): void {
  try {
    runtime.logger.warn(message, fields);
  } catch {
    // telemetry never fails the run
  }
}

/** The campaign's open run (started, not ended), or `undefined`. */
async function openRun(
  runtime: GrowthRuntime,
  tx: Transaction,
  campaignId: string,
): Promise<CampaignRun | undefined> {
  const runs = await runtime.repositories.runs.listRuns(tx, campaignId);
  return runs.find(isOpenRun);
}

/** Terminal failure: the campaign is paused with the code, in a transaction of its own. */
async function pauseOnFailure(
  deps: GrowthJobDeps,
  actor: SystemActor,
  campaign: Campaign,
  code: RunFailureCode,
  tally: Tally,
): Promise<void> {
  const paused = await deps.database.transaction((tx) =>
    pauseCampaignOnRunFailure(deps.runtime, tx, { actor, campaignId: campaign.id, code }),
  );
  if (paused.outcome === 'changed') tally.paused += 1;
  tally.codes.add(code);
  warn(deps.runtime, 'growth campaign run failed', {
    job: actor.actorId,
    failure_code: code,
    aggregate_type: 'Campaign',
  });
}

type StepOutcome = 'changed' | 'unchanged' | 'held' | 'stop' | 'failed' | 'fault';

/**
 * One recipient in its own transaction, under its derived operation id. A contract fault is
 * returned as `fault` (the campaign is paused); a campaign no longer running stops its page.
 */
async function step(
  deps: GrowthJobDeps,
  job: string,
  actor: SystemActor,
  recipientId: string,
  state: string,
  command: typeof evaluateRecipientCommand,
  tally: Tally,
): Promise<StepOutcome> {
  const { runtime } = deps;
  const operationId = derivedOperationId(job, recipientId, state);
  try {
    return await deps.database.transaction(async (tx) => {
      const recorded = await runtime.repositories.operations.recordOperation(
        tx,
        { type: 'CampaignRecipient', id: recipientId },
        operationId,
        job === EVALUATE_AUDIENCE_JOB ? 'EvaluateRecipient' : 'RequestCampaignSend',
      );
      if (!recorded.recorded) return 'unchanged';
      const answer = await command(runtime, tx, { actor, recipientId, operationId });
      return answer.outcome === 'changed' ? 'changed' : 'unchanged';
    });
  } catch (error) {
    if (error instanceof TypeError) return 'fault';
    if (isAppError(error)) {
      if (error.code === GROWTH_CAMPAIGN_NOT_RUNNING.code) return 'stop';
      const reason = (error.details as { reason?: unknown } | undefined)?.reason;
      if (
        error.code === GROWTH_SEND_NOT_PERMITTED.code &&
        reason === 'CONSENT_FRESHNESS_UNDECIDED'
      ) {
        return 'held';
      }
      tally.codes.add(error.code);
    } else {
      tally.codes.add('INTERNAL');
    }
    warn(runtime, 'growth job step failed', {
      job,
      error_code: isAppError(error) ? error.code : 'INTERNAL',
      aggregate_type: 'CampaignRecipient',
    });
    return 'failed';
  }
}

const keysetOf = (row: { readonly stateChangedAt: Date; readonly id: string }): StateKeyset => ({
  stateChangedAt: row.stateChangedAt,
  id: row.id,
});

/**
 * A page of a campaign's recipients in `pending` through `command`, then the pages past it while a
 * full page left a recipient in `pending` (review finding 4); `true` when interrupted.
 */
async function processPage(
  deps: GrowthJobDeps,
  context: JobRunContext,
  job: string,
  actor: SystemActor,
  campaign: Campaign,
  run: CampaignRun,
  pending: 'CANDIDATE' | 'ELIGIBLE',
  command: typeof evaluateRecipientCommand,
  tally: Tally,
): Promise<boolean> {
  let after: StateKeyset | undefined;
  for (;;) {
    const cursor = after;
    const page = await deps.database.transaction((tx) =>
      deps.runtime.repositories.recipients.listRecipientsInState(
        tx,
        run.id,
        pending,
        deps.settings.pageSize,
        cursor,
      ),
    );
    let stayed = false;
    for (const recipient of page) {
      if (stopped(context)) return true;
      const outcome = await step(deps, job, actor, recipient.id, pending, command, tally);
      if (outcome === 'changed') tally.changed += 1;
      else if (outcome === 'unchanged') {
        tally.unchanged += 1;
        stayed = true;
      } else if (outcome === 'failed') {
        tally.failed += 1;
        stayed = true;
      } else if (outcome === 'held') {
        // G-GROW-003-1: no send can be requested until the bound is decided; nothing moved
        tally.held += 1;
        return false;
      } else if (outcome === 'stop') return false;
      else {
        await pauseOnFailure(deps, actor, campaign, 'STEP_CONTRACT_FAULT', tally);
        return false;
      }
    }
    const last = page.at(-1);
    if (!stayed || last === undefined || page.length < deps.settings.pageSize) return false;
    after = keysetOf(last);
  }
}

/** The candidates of a run from the source; `false` when the campaign was paused instead. */
async function createCandidates(
  deps: GrowthJobDeps,
  context: JobRunContext,
  actor: SystemActor,
  campaign: Campaign,
  run: CampaignRun,
  tally: Tally,
): Promise<boolean> {
  const { runtime } = deps;
  const source = deps.audienceCandidates;
  if (source === undefined) {
    await pauseOnFailure(deps, actor, campaign, 'AUDIENCE_SOURCE_UNAVAILABLE', tally);
    return false;
  }
  const region = await deps.database.transaction(async (tx) => {
    const contents = await runtime.repositories.campaigns.loadVersionContents(
      tx,
      run.campaignVersionId,
    );
    const audienceId = contents?.version.audienceDefinitionId ?? null;
    const segments =
      audienceId === null ? [] : await runtime.repositories.audiences.listSegments(tx, audienceId);
    const regions = segments.filter((s) => s.attribute === 'OPEN_SERVICE_REGION');
    return regions.length === 1 ? regions[0]?.attributeValue : undefined;
  });
  if (typeof region !== 'string') {
    await pauseOnFailure(deps, actor, campaign, 'AUDIENCE_UNREADABLE', tally);
    return false;
  }
  let after: string | null = null;
  for (;;) {
    if (stopped(context)) return true;
    let answer;
    try {
      answer = await source.listCandidates({
        serviceRegionId: region,
        after,
        limit: deps.settings.pageSize,
      });
    } catch {
      await pauseOnFailure(deps, actor, campaign, 'AUDIENCE_SOURCE_REFUSED', tally);
      return false;
    }
    if (
      typeof answer !== 'object' ||
      !Array.isArray(answer.candidates) ||
      (answer.next !== null && typeof answer.next !== 'string')
    ) {
      await pauseOnFailure(deps, actor, campaign, 'STEP_CONTRACT_FAULT', tally);
      return false;
    }
    try {
      tally.created += await deps.database.transaction(async (tx) => {
        let created = 0;
        for (const candidate of answer.candidates) {
          // D-7: nobody with an erasure tombstone is considered again
          if (await runtime.repositories.erasures.hasErasureIntent(tx, candidate.userId)) continue;
          const made = await runtime.repositories.recipients.createRecipient(tx, {
            campaignRunId: run.id,
            recipientUserId: candidate.userId,
            propertyId: candidate.propertyId,
          });
          if (made.created) created += 1;
        }
        return created;
      });
    } catch (error) {
      // a malformed candidate (not a uuid) is the source's contract fault
      if (error instanceof TypeError) {
        await pauseOnFailure(deps, actor, campaign, 'STEP_CONTRACT_FAULT', tally);
        return false;
      }
      // anything else (a database error) is this campaign's, retried on the next run (isolation)
      throw error;
    }
    if (answer.next === null) return true;
    after = answer.next;
  }
}

/**
 * Every `RUNNING` campaign with an open run, page by page (review finding 4); a failure while one
 * is worked on is recorded and the run goes on with the next. `true` when interrupted.
 */
async function eachRunningCampaign(
  deps: GrowthJobDeps,
  context: JobRunContext,
  job: string,
  work: (campaign: Campaign, run: CampaignRun) => Promise<boolean>,
  tally: Tally,
): Promise<boolean> {
  let after: StateKeyset | undefined;
  for (;;) {
    const cursor = after;
    const campaigns = await deps.database.transaction((tx) =>
      deps.runtime.repositories.campaigns.listCampaignsInState(
        tx,
        'RUNNING',
        deps.settings.pageSize,
        cursor,
      ),
    );
    for (const campaign of campaigns) {
      if (stopped(context)) return true;
      try {
        const run = await deps.database.transaction((tx) => openRun(deps.runtime, tx, campaign.id));
        if (run === undefined) continue;
        tally.campaigns += 1;
        if (await work(campaign, run)) return true;
      } catch (error) {
        // isolation: this campaign is retried on the next run; the others are not held up
        const code = isAppError(error) ? error.code : 'INTERNAL';
        tally.failed += 1;
        tally.codes.add(code);
        warn(deps.runtime, 'growth job campaign failed', {
          job,
          error_code: code,
          aggregate_type: 'Campaign',
        });
      }
    }
    const last = campaigns.at(-1);
    if (last === undefined || campaigns.length < deps.settings.pageSize) return false;
    after = keysetOf(last);
  }
}

export function createEvaluateCampaignAudienceJob(deps: GrowthJobDeps): ScheduledJob {
  const actor = systemActorOf(deps.runtime, EVALUATE_AUDIENCE_JOB);
  return Object.freeze({
    name: EVALUATE_AUDIENCE_JOB_NAME,
    intervalMs: deps.settings.intervalMs,
    runBoundMs: deps.settings.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      const tally = newTally();
      const interrupted = await eachRunningCampaign(
        deps,
        context,
        EVALUATE_AUDIENCE_JOB,
        async (campaign, run) => {
          const proceed = await createCandidates(deps, context, actor, campaign, run, tally);
          if (!proceed) return false;
          if (stopped(context)) return true;
          return processPage(
            deps,
            context,
            EVALUATE_AUDIENCE_JOB,
            actor,
            campaign,
            run,
            'CANDIDATE',
            evaluateRecipientCommand,
            tally,
          );
        },
        tally,
      );
      return result(tally, interrupted || stopped(context));
    },
  });
}

export function createProcessCampaignRecipientsJob(deps: GrowthJobDeps): ScheduledJob {
  const actor = systemActorOf(deps.runtime, PROCESS_RECIPIENTS_JOB);
  return Object.freeze({
    name: PROCESS_RECIPIENTS_JOB_NAME,
    intervalMs: deps.settings.intervalMs,
    runBoundMs: deps.settings.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      const tally = newTally();
      const interrupted = await eachRunningCampaign(
        deps,
        context,
        PROCESS_RECIPIENTS_JOB,
        (campaign, run) =>
          processPage(
            deps,
            context,
            PROCESS_RECIPIENTS_JOB,
            actor,
            campaign,
            run,
            'ELIGIBLE',
            requestCampaignSendCommand,
            tally,
          ),
        tally,
      );
      return result(tally, interrupted || stopped(context));
    },
  });
}
