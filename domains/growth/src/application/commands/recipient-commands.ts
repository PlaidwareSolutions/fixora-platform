import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';

import type {
  Campaign,
  CampaignRecipient,
  CampaignRun,
  CampaignVersionContents,
  Segment,
} from '../../domain/aggregates/model.js';
import {
  GROWTH_CAMPAIGN_NOT_RUNNING,
  GROWTH_LIFECYCLE_RULE_UNDECIDED,
} from '../../domain/errors/growth-application-errors.js';
import {
  GROWTH_CAMPAIGN_NOT_FOUND,
  GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND,
  GROWTH_CAMPAIGN_RUN_NOT_FOUND,
  GROWTH_CAMPAIGN_VERSION_NOT_FOUND,
} from '../../domain/errors/growth-errors.js';
import {
  GROWTH_PRECONDITION_NOT_MET,
  GROWTH_SEND_NOT_PERMITTED,
} from '../../domain/errors/growth-rule-errors.js';
import {
  type RecipientMove,
  evaluateRecipient,
  recordConversion,
  sendDecision,
  suppressOnContactEvent,
} from '../../domain/state-machines/recipient-operations.js';
import { readConsentFreshness } from '../../domain/state-machines/recipient-facts.js';
import { isCode, isUuid } from '../../domain/value-objects/checks.js';
import { isLifecycleStateName } from '../../domain/value-objects/vocabulary.js';
import { type RecipientStatusView, toRecipientStatus } from '../queries/dto.js';
import { readAudience, readContact, readFrequency } from './recipient-reads.js';
import {
  type CommandResult,
  type GrowthActor,
  type GrowthRuntime,
  auditChange,
  growthActor,
  observed,
  publish,
  requestInvalid,
} from './runtime.js';

/**
 * The recipient commands of FIX-GROW-002 (specification section 7; plan D-10 to D-13). They are
 * the system's: no staff route calls them; FIX-GROW-004's `ProcessCampaignRecipients` will, with its
 * registered system actor. Each reads the facts live through the ports in the command (invariant 2;
 * Constitution section 24: a projection is never the authority), lets the FIX-GROW-003 rule decide,
 * saves the minted change by compare-and-set on the state it read, and audits the decision with
 * the policy record of specification section 14. A recipient that has already left the state the
 * command moves from is answered as it stands (`unchanged`): a retried evaluation or send request
 * returns the prior committed result and writes nothing (section 13).
 */

export type RecipientCommandResult = CommandResult<RecipientStatusView>;

interface RecipientContext {
  readonly recipient: CampaignRecipient;
  readonly run: CampaignRun;
  readonly campaign: Campaign;
  readonly contents: CampaignVersionContents;
  readonly segments: readonly Segment[];
}

async function loadRecipient(
  runtime: GrowthRuntime,
  tx: Transaction,
  recipientId: string,
): Promise<CampaignRecipient> {
  const recipient = await runtime.repositories.recipients.loadRecipient(tx, recipientId);
  if (recipient === undefined) throw new AppError(GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND);
  return recipient;
}

/**
 * The run, campaign, version and audience a recipient is decided against. The campaign row is
 * share-locked here, before any port read (review m-3): a pause or completion waits for this
 * transaction, so the campaign state the decision reads holds until it commits, however long the
 * port reads take.
 */
async function loadContext(
  runtime: GrowthRuntime,
  tx: Transaction,
  recipient: CampaignRecipient,
): Promise<RecipientContext> {
  const { runs, campaigns, audiences } = runtime.repositories;
  const run = await runs.loadRun(tx, recipient.campaignRunId);
  if (run === undefined) throw new AppError(GROWTH_CAMPAIGN_RUN_NOT_FOUND);
  const campaign = await campaigns.lockCampaignForShare(tx, run.campaignId);
  if (campaign === undefined) throw new AppError(GROWTH_CAMPAIGN_NOT_FOUND);
  const contents = await campaigns.loadVersionContents(tx, run.campaignVersionId);
  if (contents === undefined) throw new AppError(GROWTH_CAMPAIGN_VERSION_NOT_FOUND);
  const audienceId = contents.version.audienceDefinitionId;
  const segments = audienceId === null ? [] : await audiences.listSegments(tx, audienceId);
  return { recipient, run, campaign, contents, segments };
}

function readRecipientInput(
  input: { readonly actor: unknown; readonly recipientId: unknown; readonly operationId: unknown },
  operation: string,
): { actor: GrowthActor; recipientId: string; operationId: string } {
  const actor = growthActor(input.actor, operation);
  const invalid: string[] = [];
  if (!isUuid(input.recipientId)) invalid.push('campaign_recipient_id');
  if (!isUuid(input.operationId)) invalid.push('operation_id');
  if (invalid.length > 0) throw requestInvalid(invalid);
  return {
    actor,
    recipientId: input.recipientId as string,
    operationId: input.operationId as string,
  };
}

/**
 * Saves the minted move by compare-and-set, appends its event in the same transaction (FIX-GROW-004
 * D-2: `CAMPAIGN_RECIPIENT_ELIGIBLE`, `_SUPPRESSED` or `CAMPAIGN_SEND_REQUESTED`; none for an
 * ineligible one) and audits it. Shared by the recipient commands and the FIX-GROW-004 consumers.
 */
export async function saveAndAudit(
  runtime: GrowthRuntime,
  tx: Transaction,
  actor: GrowthActor,
  before: CampaignRecipient,
  move: RecipientMove,
  extra: Readonly<Record<string, unknown>>,
  context: { readonly run: CampaignRun; readonly campaign?: Campaign },
): Promise<CampaignRecipient> {
  const saved = await runtime.repositories.recipients.saveRecipientState(tx, move.change);
  await publish(runtime, tx, actor, move.transition, {
    recipient: saved,
    run: context.run,
    ...(context.campaign === undefined ? {} : { campaign: context.campaign }),
  });
  await auditChange(runtime, tx, {
    actor,
    // the FIX-GROW-003 operation name in the audit action's snake case (`suppress_recipient`)
    action: `growth.recipient.${move.transition.operation.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`,
    resource: { type: 'campaign_recipient', id: saved.id },
    before: { state: before.state },
    after: {
      state: saved.state,
      reason_code: saved.reasonCode,
      consent_checked_at: saved.consentCheckedAt?.toISOString() ?? null,
      ...(extra as Record<string, never>),
    },
  });
  return saved;
}

/**
 * FIX-GROW-004 review: the erasure tombstone is read again inside the command, in the step's
 * transaction. The audience job's tombstone check and its `createRecipient` can interleave with the
 * erasure consumer (which suppresses only the pending recipients it can already see), so a
 * `CANDIDATE` can be committed for a person mid-erasure; the next evaluation or send request finds
 * the committed tombstone and suppresses the recipient (`ERASURE_REQUESTED`, the consumer's own
 * arrow and reason) instead of reading any port. Returns the suppressed recipient, or `undefined`
 * when the person has no tombstone.
 */
async function suppressIfErased(
  runtime: GrowthRuntime,
  tx: Transaction,
  actor: GrowthActor,
  context: RecipientContext,
): Promise<CampaignRecipient | undefined> {
  const { recipient } = context;
  if (!(await runtime.repositories.erasures.hasErasureIntent(tx, recipient.recipientUserId))) {
    return undefined;
  }
  const move = suppressOnContactEvent(recipient, 'ACCOUNT_ERASURE_DUE');
  return saveAndAudit(
    runtime,
    tx,
    actor,
    recipient,
    move,
    { cause: 'ACCOUNT_ERASURE_DUE' },
    context,
  );
}

// EvaluateRecipient -------------------------------------------------------------------------------

export interface RecipientCommandInput {
  readonly actor: unknown;
  readonly recipientId: unknown;
  /** A stable id per job attempt (section 13); also the Trust & Risk operation id (S3). */
  readonly operationId: unknown;
}

/**
 * `EvaluateRecipient` (FIX-GROW-003 `evaluationStep`): a `CANDIDATE` becomes `ELIGIBLE` only when
 * the audience read matches, the live contact read permits and the frequency policy permits; a
 * definite non-match is `INELIGIBLE`; anything uncertain is `SUPPRESSED` with its reason. While
 * OD-W9-05 is undecided every recipient that reaches the frequency step is `SUPPRESSED`
 * (`FREQUENCY_POLICY_UNDECIDED`).
 */
export function evaluateRecipientCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: RecipientCommandInput,
): Promise<RecipientCommandResult> {
  const name = 'EvaluateRecipient';
  return observed(
    runtime,
    name,
    { type: 'CampaignRecipient', id: input.recipientId as string },
    async () => {
      const { actor, recipientId, operationId } = readRecipientInput(input, name);
      const recipient = await loadRecipient(runtime, tx, recipientId);
      if (recipient.state !== 'CANDIDATE') {
        return {
          outcome: 'unchanged',
          aggregateId: recipientId,
          data: toRecipientStatus(recipient),
        };
      }
      const context = await loadContext(runtime, tx, recipient);
      // a person mid-erasure is suppressed, whatever the campaign's state, before any port read
      const erased = await suppressIfErased(runtime, tx, actor, context);
      if (erased !== undefined) {
        return { outcome: 'changed', aggregateId: recipientId, data: toRecipientStatus(erased) };
      }
      // review m-7: only a running campaign decides anybody; nothing is read through a port first
      if (context.campaign.state !== 'RUNNING') {
        throw new AppError(GROWTH_CAMPAIGN_NOT_RUNNING, {
          details: { state: context.campaign.state },
        });
      }
      const { ports, clock } = runtime;
      const audience = await readAudience(
        ports,
        recipient,
        context.contents,
        context.segments,
        clock,
      );
      // read only what the decision needs (FIX-GROW-003 evaluationStep order)
      const contact =
        audience?.matchesAudience === true
          ? await readContact(ports, recipient, context.contents, context.segments, clock)
          : undefined;
      const frequency =
        contact?.marketingConsent === 'GRANTED' && contact.preference === 'ALLOWED'
          ? await readFrequency(ports, recipient, actor, operationId, clock)
          : undefined;
      const move = evaluateRecipient(recipient, {
        audience,
        contact,
        frequency: frequency?.decision,
      });
      const saved = await saveAndAudit(
        runtime,
        tx,
        actor,
        recipient,
        move,
        { frequency_policy: frequency?.record ?? null },
        context,
      );
      return { outcome: 'changed', aggregateId: recipientId, data: toRecipientStatus(saved) };
    },
  );
}

// RequestCampaignSend -----------------------------------------------------------------------------

/** How many times a read older than the bound is read again before the command gives up (m-5). */
const CONTACT_READ_ATTEMPTS = 2;

const isStale = (error: unknown): boolean =>
  isAppError(error) &&
  error.code === GROWTH_PRECONDITION_NOT_MET.code &&
  (error.details as { precondition?: unknown } | undefined)?.precondition === 'CONSENT_READ_STALE';

/**
 * `RequestCampaignSend` (invariant 2; FIX-GROW-003 `sendDecision`): immediately before the send
 * request, consent, preference and suppression are read again live and the frequency policy is
 * evaluated again; a consent withdrawn since the evaluation suppresses. The decision instant is
 * taken inside the transaction after the reads (review m-5). With no freshness bound
 * (G-GROW-003-1) the send is refused (`GROWTH_SEND_NOT_PERMITTED`, `CONSENT_FRESHNESS_UNDECIDED`)
 * and the recipient stays `ELIGIBLE`. A send request commits only while the campaign is `RUNNING`
 * (the repository's share lock on the campaign row, FIX-GROW-003 D-7). Growth never calls a
 * delivery provider and renders nothing (invariant 1): the request is a state and its
 * `CAMPAIGN_SEND_REQUESTED` event, written in the same transaction (FIX-GROW-004 D-4), which
 * Engagement consumes.
 */
export function requestCampaignSendCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: RecipientCommandInput,
): Promise<RecipientCommandResult> {
  const name = 'RequestCampaignSend';
  return observed(
    runtime,
    name,
    { type: 'CampaignRecipient', id: input.recipientId as string },
    async () => {
      const { actor, recipientId, operationId } = readRecipientInput(input, name);
      const recipient = await loadRecipient(runtime, tx, recipientId);
      if (recipient.state !== 'ELIGIBLE') {
        return {
          outcome: 'unchanged',
          aggregateId: recipientId,
          data: toRecipientStatus(recipient),
        };
      }
      const context = await loadContext(runtime, tx, recipient);
      // a person mid-erasure is never sent to: suppressed before any port read, bound or no bound
      const erased = await suppressIfErased(runtime, tx, actor, context);
      if (erased !== undefined) {
        return { outcome: 'changed', aggregateId: recipientId, data: toRecipientStatus(erased) };
      }
      // review m-7: with no freshness bound (G-GROW-003-1) no send can be requested, so the ports
      // are not read at all; the recipient stays ELIGIBLE
      if (readConsentFreshness(runtime.consentFreshness) === undefined) {
        throw new AppError(GROWTH_SEND_NOT_PERMITTED, {
          details: { reason: 'CONSENT_FRESHNESS_UNDECIDED' },
        });
      }
      const { ports, clock } = runtime;
      for (let attempt = 1; ; attempt += 1) {
        const contact = await readContact(
          ports,
          recipient,
          context.contents,
          context.segments,
          clock,
        );
        const frequency = await readFrequency(ports, recipient, actor, operationId, clock);
        try {
          const move = sendDecision(
            recipient,
            { campaign: context.campaign, run: context.run },
            {
              contact,
              frequency: frequency.decision,
              consentFreshness: runtime.consentFreshness,
            },
            clock(),
          );
          // FIX-GROW-004 D-4: CAMPAIGN_SEND_REQUESTED commits with the move or not at all
          const saved = await saveAndAudit(
            runtime,
            tx,
            actor,
            recipient,
            move,
            { frequency_policy: frequency.record },
            context,
          );
          return { outcome: 'changed', aggregateId: recipientId, data: toRecipientStatus(saved) };
        } catch (error) {
          if (isStale(error) && attempt < CONTACT_READ_ATTEMPTS) continue;
          throw error;
        }
      }
    },
  );
}

// RecordCampaignConversion ------------------------------------------------------------------------

export interface RecordCampaignConversionInput extends RecipientCommandInput {
  readonly sourceEventId: unknown;
  readonly sourceEventType: unknown;
  readonly occurredAt: unknown;
}

/**
 * `RecordCampaignConversion` (invariant 5; OD-W9-10 A, facts only): `SENT -> CONVERTED` only under an
 * attribution rule. None is decided, so the command is refused
 * (`GROWTH_ATTRIBUTION_RULE_UNDECIDED`) and nothing is written: the placeholder "facts only, no
 * 'converted' claim". The observed event is never changed.
 */
export function recordCampaignConversionCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: RecordCampaignConversionInput,
): Promise<RecipientCommandResult> {
  const name = 'RecordCampaignConversion';
  return observed(
    runtime,
    name,
    { type: 'CampaignRecipient', id: input.recipientId as string },
    async () => {
      const invalid: string[] = [];
      if (!isUuid(input.sourceEventId)) invalid.push('source_event_id');
      if (!isCode(input.sourceEventType)) invalid.push('source_event_type');
      if (!(input.occurredAt instanceof Date) || !Number.isFinite(input.occurredAt.getTime())) {
        invalid.push('occurred_at');
      }
      if (invalid.length > 0) throw requestInvalid(invalid);
      const { actor, recipientId } = readRecipientInput(input, name);
      const recipient = await loadRecipient(runtime, tx, recipientId);
      const move = recordConversion(
        recipient,
        {
          eventId: input.sourceEventId as string,
          eventType: input.sourceEventType as string,
          occurredAt: input.occurredAt as Date,
        },
        runtime.attributionPolicy,
      );
      const run = await runtime.repositories.runs.loadRun(tx, recipient.campaignRunId);
      if (run === undefined) throw new AppError(GROWTH_CAMPAIGN_RUN_NOT_FOUND);
      const saved = await saveAndAudit(
        runtime,
        tx,
        actor,
        recipient,
        move,
        { source_event_type: input.sourceEventType },
        { run },
      );
      return { outcome: 'changed', aggregateId: recipientId, data: toRecipientStatus(saved) };
    },
  );
}

// UpdateLifecycleState ----------------------------------------------------------------------------

export interface UpdateLifecycleStateInput {
  readonly actor: unknown;
  readonly userId: unknown;
  readonly state: unknown;
}

/**
 * `UpdateLifecycleState` (OD-W9-26 A, lead-adopted: only states derivable from registered events,
 * recomputed by FIX-GROW-004's `LifecycleRecalculation`, never a score). No derivation rule exists
 * yet, so the placeholder "no lifecycle state is recorded" holds: a well-formed request is refused
 * with `GROWTH_LIFECYCLE_RULE_UNDECIDED` and nothing is written (FIX-GROW-003 D-14: no lifecycle
 * edge is invented here).
 */
export function updateLifecycleStateCommand(
  runtime: GrowthRuntime,
  _tx: Transaction,
  input: UpdateLifecycleStateInput,
): Promise<never> {
  const name = 'UpdateLifecycleState';
  return observed(runtime, name, { type: 'LifecycleState', id: undefined }, () => {
    growthActor(input.actor, name);
    const invalid: string[] = [];
    if (!isUuid(input.userId)) invalid.push('user_id');
    if (!isLifecycleStateName(input.state)) invalid.push('state');
    if (invalid.length > 0) return Promise.reject(requestInvalid(invalid));
    return Promise.reject(new AppError(GROWTH_LIFECYCLE_RULE_UNDECIDED));
  });
}
