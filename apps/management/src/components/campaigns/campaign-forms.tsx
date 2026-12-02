'use client';

import type {
  GrowthAudience,
  GrowthCampaignResponse,
  GrowthSegmentResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import type { ReactNode } from 'react';

import {
  type AudienceTarget,
  CAMPAIGNS_SCOPE,
  type CampaignResult,
  type RunStep,
  createCampaign,
  createCampaignVersion,
  createSegment,
  runCampaign,
  scheduleCampaign,
  validateCampaign,
} from '../../lib/campaigns/campaigns-api';
import { type CampaignRefusal, campaignCopy } from '../../lib/campaigns/refusals';
import {
  CAMPAIGN_TYPE,
  GATED_ATTRIBUTES,
  MAX_REASON_LENGTH,
  OPEN_ATTRIBUTES,
  type OpenAttribute,
  VALUE_HINT,
  attributeWords,
  instantOf,
  nameProblem,
  openAudiences,
  reasonProblem,
  scheduleProblem,
  segmentText,
  takesValue,
  typeWords,
  usableAudiences,
  valueProblem,
} from '../../lib/campaigns/rules';
import type { ManagementOperation } from '../../lib/commands/power-actions';
import type { ActionReportNames } from '../../lib/commands/use-action';
import { useDraft } from '../../lib/commands/use-draft';
import {
  Command,
  type FormContext as CommonFormContext,
  type Outcome,
  applied,
} from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';

/**
 * The confirmed commands of the campaign screens (FIX-MGMT-010 D-4 to D-9): create a draft, add a
 * criterion to an audience, add a version, validate, approve and schedule, start, pause, complete.
 * Each states what it will change before "Confirm" (the FIX-MGMT-014 pattern) and takes a reason,
 * kept in the audit row. No form offers a campaign type, a gated attribute, an offer or a person
 * (AC-4): the type is the one decided type, shown and never chosen.
 */

/** The report names (OD-W9-25 A): closed action names only. */
export const CAMPAIGN_REPORTS: ActionReportNames = Object.freeze({
  ok: 'campaign_changed',
  failed: 'campaign_action',
  route: '/manage/campaigns',
});

export type CampaignFormContext = CommonFormContext<CampaignRefusal>;

export const MARKETING_OFF_TEXT =
  'Nothing promotional is delivered to anyone until counsel answers and the owner switches marketing on; that switch is not on this screen.';
export const SECOND_PERSON_TEXT =
  'A second administrator, who wrote no part of it, must approve it before anything is scheduled.';

/** A time as the server sent it, in UTC. */
export const at = (value: string | null): string =>
  value === null ? 'not yet' : `${value.slice(0, 10)} ${value.slice(11, 16)} UTC`;

export function CampaignOutcomeView({ outcome }: { readonly outcome: Outcome<CampaignRefusal> }) {
  if (outcome.kind === 'refused') {
    return (
      <RefusalNotice
        id={outcome.refusal.id}
        copy={campaignCopy(outcome.refusal.id)}
        reference={outcome.refusal.reference}
      />
    );
  }
  return (
    <section className="notice-box" role="status" data-testid="outcome">
      <h2>{outcome.title}</h2>
      {typeof outcome.detail === 'string' ? <p>{outcome.detail}</p> : outcome.detail}
    </section>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  problem,
  maxLength,
  hint,
  type = 'text',
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly problem: string | undefined;
  readonly maxLength?: number;
  readonly hint?: string;
  readonly type?: 'text' | 'date' | 'time';
}) {
  // a field nobody typed in yet shows its rule as a hint, not as an error
  const shown = value === '' ? undefined : problem;
  const described = [
    hint === undefined ? undefined : `${id}-hint`,
    shown === undefined ? undefined : `${id}-problem`,
  ].filter((part) => part !== undefined);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        value={value}
        maxLength={maxLength}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={shown === undefined ? undefined : true}
        aria-describedby={described.length === 0 ? undefined : described.join(' ')}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {hint === undefined ? null : (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {shown === undefined ? null : (
        <p className="field-error" id={`${id}-problem`}>
          {shown}
        </p>
      )}
    </>
  );
}

/** One command with a reason; the reason is kept in the draft store until it succeeds. */
function ReasonCommand<T>({
  context,
  id,
  reportAs,
  title,
  operation,
  statement,
  ready = true,
  send,
  done,
  reasonLabel,
  scope,
  children,
}: {
  readonly context: CampaignFormContext;
  /** The campaign a form belongs to: its reason is never carried to another campaign (review M-1). */
  readonly scope?: string;
  readonly id: string;
  readonly reportAs: string;
  readonly title: string;
  readonly operation: ManagementOperation;
  readonly statement: ReactNode;
  readonly ready?: boolean;
  readonly send: (reason: string) => Promise<CampaignResult<T>>;
  readonly done: (data: T) => {
    readonly title: string;
    readonly detail: ReactNode;
    readonly reset?: () => void;
  };
  readonly reasonLabel: string;
  readonly children?: ReactNode;
}) {
  const [reason, setReason, resetReason] = useDraft(
    `${CAMPAIGNS_SCOPE}:${id}:reason${scope === undefined ? '' : `:${scope}`}`,
  );
  return (
    <Command<T, CampaignRefusal>
      context={context}
      reports={CAMPAIGN_REPORTS}
      id={id}
      reportAs={reportAs}
      operation={operation}
      reason={reason}
      title={title}
      level={3}
      statement={statement}
      valid={ready && reasonProblem(reason) === undefined}
      send={() => send(reason)}
      done={(data, replayed) => {
        resetReason();
        const shown = done(data);
        shown.reset?.();
        return {
          title: shown.title,
          detail: (
            <p>
              {shown.detail}
              {applied(replayed)}
            </p>
          ),
        };
      }}
    >
      {children}
      <TextField
        id={`${id}-reason`}
        label={reasonLabel}
        value={reason}
        onChange={setReason}
        problem={reasonProblem(reason)}
        maxLength={MAX_REASON_LENGTH}
      />
    </Command>
  );
}

/** Create a draft (D-4): a name and a reason; the type is shown, not chosen. */
export function CreateCampaignForm({ context }: { readonly context: CampaignFormContext }) {
  const id = 'create-campaign';
  const [name, setName, resetName] = useDraft(`${CAMPAIGNS_SCOPE}:${id}:name`);
  return (
    <ReasonCommand<GrowthCampaignResponse>
      context={context}
      id={id}
      reportAs="create_campaign"
      operation="createCampaign"
      title="Create a campaign"
      reasonLabel="Reason to create this campaign"
      ready={nameProblem(name) === undefined}
      statement={
        <>
          <p>
            This creates a draft campaign named <q>{name}</q>, a {typeWords(CAMPAIGN_TYPE)}. A draft
            sends nothing and reaches nobody. {SECOND_PERSON_TEXT}
          </p>
          <p>{MARKETING_OFF_TEXT}</p>
        </>
      }
      send={(reason) => createCampaign(context.deps, name, reason)}
      done={(campaign) => ({
        title: 'The campaign was created',
        detail: (
          <>
            It is a draft.{' '}
            <Link href={`/manage/campaigns/${campaign.id}`} data-testid="created-campaign">
              Open {campaign.display_name}
            </Link>{' '}
            to give it a version.
          </>
        ),
        reset: resetName,
      })}
    >
      <p data-testid={`${id}-type`}>
        Kind: {typeWords(CAMPAIGN_TYPE)}. It is the only kind the founder has decided, so it is not
        chosen here. A campaign gives information only: it carries no offer and no discount.
      </p>
      <TextField
        id={`${id}-name`}
        label="Campaign name"
        value={name}
        onChange={setName}
        problem={nameProblem(name)}
        hint="A name for staff. It is not shown to the people a campaign reaches. No personal data."
      />
    </ReasonCommand>
  );
}

const NEW_AUDIENCE = 'new';

/**
 * Add a criterion (D-5), to a new audience or to one no campaign version names yet. The attribute
 * is one of the three the founder allowed and counsel has not held back; the value is a code or an
 * identifier, never free text.
 */
export function CriterionForm({
  context,
  audiences,
}: {
  readonly context: CampaignFormContext;
  readonly audiences: readonly GrowthAudience[];
}) {
  const id = 'add-criterion';
  const open = openAudiences(audiences);
  const [draftTarget, setTarget, resetTarget] = useDraft(
    `${CAMPAIGNS_SCOPE}:${id}:target`,
    NEW_AUDIENCE,
  );
  const [name, setName, resetName] = useDraft(`${CAMPAIGNS_SCOPE}:${id}:name`);
  const [draftAttribute, setAttribute, resetAttribute] = useDraft(
    `${CAMPAIGNS_SCOPE}:${id}:attribute`,
    OPEN_ATTRIBUTES[0],
  );
  const [value, setValue, resetValue] = useDraft(`${CAMPAIGNS_SCOPE}:${id}:value`);
  // an audience that was drafted against and has since been named by a version falls back to new
  const existing = open.find((audience) => audience.id === draftTarget);
  const attribute: OpenAttribute =
    OPEN_ATTRIBUTES.find((candidate) => candidate === draftAttribute) ?? OPEN_ATTRIBUTES[0];
  const valued = takesValue(attribute);
  const sentValue = valued ? value : '';
  const target: AudienceTarget =
    existing === undefined
      ? { kind: 'new', displayName: name }
      : { kind: 'existing', audienceDefinitionId: existing.id };
  const ready =
    (existing !== undefined || nameProblem(name) === undefined) &&
    valueProblem(attribute, sentValue) === undefined;
  const criterion = segmentText({
    attribute,
    attribute_value: valued ? value : null,
  });
  return (
    <ReasonCommand<GrowthSegmentResponse>
      context={context}
      id={id}
      reportAs="create_segment"
      operation="createSegment"
      title="Add a criterion to an audience"
      reasonLabel="Reason for this criterion"
      ready={ready}
      statement={
        <p data-testid={`${id}-stated`}>
          This adds the criterion <q>{criterion}</q> to{' '}
          {existing === undefined ? (
            <>
              a new audience named <q>{name}</q>
            </>
          ) : (
            <>
              the audience <q>{existing.display_name}</q>
            </>
          )}
          . A criterion is never changed or removed afterwards. It chooses nobody by itself: people
          are checked against it, and against their consent, only when a campaign run starts.
        </p>
      }
      send={(reason) =>
        createSegment(
          context.deps,
          target,
          { attribute, value: valued ? value : undefined },
          reason,
        )
      }
      done={() => ({
        title: 'The criterion was added',
        detail:
          existing === undefined
            ? 'The new audience is listed below.'
            : `It is now part of ${existing.display_name}.`,
        reset: () => {
          resetTarget();
          resetName();
          resetAttribute();
          resetValue();
        },
      })}
    >
      <label htmlFor={`${id}-target`}>Audience</label>
      <select
        id={`${id}-target`}
        aria-describedby={`${id}-target-hint`}
        value={existing === undefined ? NEW_AUDIENCE : existing.id}
        onChange={(event) => {
          setTarget(event.target.value);
        }}
      >
        <option value={NEW_AUDIENCE}>A new audience</option>
        {open.map((audience) => (
          <option key={audience.id} value={audience.id}>
            {audience.display_name}
          </option>
        ))}
      </select>
      <p className="hint" id={`${id}-target-hint`}>
        An audience that a campaign version already names takes no more criteria, so it is not
        offered here.
      </p>
      {existing === undefined ? (
        <TextField
          id={`${id}-name`}
          label="Name of the new audience"
          value={name}
          onChange={setName}
          problem={nameProblem(name)}
          hint="A name for staff. No personal data."
        />
      ) : null}
      <label htmlFor={`${id}-attribute`}>Criterion</label>
      <select
        id={`${id}-attribute`}
        value={attribute}
        aria-describedby={`${id}-gated`}
        onChange={(event) => {
          setAttribute(event.target.value);
        }}
      >
        {OPEN_ATTRIBUTES.map((candidate) => (
          <option key={candidate} value={candidate}>
            {attributeWords(candidate)}
          </option>
        ))}
      </select>
      <p className="hint" id={`${id}-gated`} data-testid={`${id}-gated`}>
        {GATED_ATTRIBUTES.map(attributeWords).join(' and ')} are on the founder&rsquo;s list but
        wait for legal advice, so they are not offered.
      </p>
      {valued ? (
        <TextField
          id={`${id}-value`}
          label="Value"
          value={value}
          onChange={setValue}
          problem={valueProblem(attribute, value)}
          maxLength={64}
          hint={VALUE_HINT[attribute]}
        />
      ) : (
        <p className="hint" data-testid={`${id}-no-value`}>
          {VALUE_HINT[attribute]}
        </p>
      )}
    </ReasonCommand>
  );
}

type Campaign = GrowthCampaignResponse;

/** Add a version to a draft (D-6): the audience it names can gain no criterion afterwards. */
export function VersionForm({
  context,
  campaign,
  audiences,
}: {
  readonly context: CampaignFormContext;
  readonly campaign: Campaign;
  readonly audiences: readonly GrowthAudience[];
}) {
  const id = 'add-version';
  const usable = usableAudiences(audiences);
  const [first] = usable;
  const [draftAudience, setAudience, resetAudience] = useDraft(
    `${CAMPAIGNS_SCOPE}:${id}:audience:${campaign.id}`,
    first?.id ?? '',
  );
  const audience = usable.find((candidate) => candidate.id === draftAudience) ?? first;
  if (audience === undefined) {
    return (
      <p className="notice" data-testid="no-usable-audience">
        A version names an audience with at least one criterion, and none is listed. Add one on the{' '}
        <Link href="/manage/campaigns">campaigns page</Link> first.
      </p>
    );
  }
  return (
    <ReasonCommand<Campaign>
      context={context}
      id={id}
      scope={campaign.id}
      reportAs="create_campaign_version"
      operation="createCampaignVersion"
      title="Add a version"
      reasonLabel="Reason for this version"
      statement={
        <>
          <p data-testid={`${id}-stated`}>
            This adds version {campaign.versions.length + 1} to <q>{campaign.display_name}</q>,
            naming the audience <q>{audience.display_name}</q>:
          </p>
          <ul>
            {audience.segments.map((segment) => (
              <li key={segment.id}>{segmentText(segment)}</li>
            ))}
          </ul>
          <p>
            From then on that audience takes no more criteria. Nothing is sent by adding a version:
            a second administrator approves and schedules it, and staff then start the run by hand.
          </p>
        </>
      }
      send={(reason) => createCampaignVersion(context.deps, campaign, audience.id, reason)}
      done={(next) => ({
        title: 'The version was added',
        detail: `The campaign has ${String(next.versions.length)} version${next.versions.length === 1 ? '' : 's'}. The newest is the one a validation proposes.`,
        reset: resetAudience,
      })}
    >
      <label htmlFor={`${id}-audience`}>Audience</label>
      <select
        id={`${id}-audience`}
        value={audience.id}
        onChange={(event) => {
          setAudience(event.target.value);
        }}
      >
        {usable.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.display_name} ({String(candidate.segments.length)}{' '}
            {candidate.segments.length === 1 ? 'criterion' : 'criteria'})
          </option>
        ))}
      </select>
    </ReasonCommand>
  );
}

/** Validate the newest version of a draft (D-7): it proposes that version to a second person. */
export function ValidateForm({
  context,
  campaign,
  version,
}: {
  readonly context: CampaignFormContext;
  readonly campaign: Campaign;
  readonly version: Campaign['versions'][number];
}) {
  const id = 'validate';
  return (
    <ReasonCommand<Campaign>
      context={context}
      id={id}
      scope={campaign.id}
      reportAs="validate_campaign"
      operation="validateCampaign"
      title="Validate and propose for approval"
      reasonLabel="Reason to validate this version"
      statement={
        <>
          <p data-testid={`${id}-stated`}>
            This validates version {version.version_number} of <q>{campaign.display_name}</q> and
            proposes it for approval. The version is fixed from then on, and the campaign takes no
            further version. {SECOND_PERSON_TEXT}
          </p>
          <p>
            It cannot be undone here: a validated campaign does not return to draft. Nothing is sent
            by validating.
          </p>
        </>
      }
      send={(reason) => validateCampaign(context.deps, campaign, version.id, reason)}
      done={() => ({
        title: 'The version was validated',
        detail:
          'It is waiting for another administrator to approve and schedule it. Nothing was sent.',
      })}
    />
  );
}

/**
 * Approve and schedule (D-8; OD-W9-06): the validated version and the instant of its run, a UTC
 * date and time in the future. A power action. The screen offers it only to a person the campaign's
 * record does not name; the server refuses every drafter again.
 */
export function ApproveForm({
  context,
  campaign,
  versionId,
}: {
  readonly context: CampaignFormContext;
  readonly campaign: Campaign;
  readonly versionId: string;
}) {
  const id = 'approve';
  const [date, setDate, resetDate] = useDraft(`${CAMPAIGNS_SCOPE}:${id}:date:${campaign.id}`);
  const [time, setTime, resetTime] = useDraft(`${CAMPAIGNS_SCOPE}:${id}:time:${campaign.id}`);
  const problem = scheduleProblem(date, time, new Date());
  const instant = instantOf(date, time);
  const version = campaign.versions.find((candidate) => candidate.id === versionId);
  return (
    <ReasonCommand<Campaign>
      context={context}
      id={id}
      scope={campaign.id}
      reportAs="schedule_campaign"
      operation="scheduleCampaign"
      title="Approve and schedule"
      reasonLabel="Reason to approve this campaign"
      ready={problem === undefined && instant !== undefined}
      statement={
        <>
          <p data-testid={`${id}-stated`}>
            This approves version{' '}
            {version === undefined ? '' : `${String(version.version_number)} `}
            of <q>{campaign.display_name}</q>, with you as the second person, and schedules its run
            for {instant === undefined ? '' : at(instant)}.
          </p>
          <p>
            Nothing is sent at that time by itself: a person with the permission to run campaigns
            starts the run. A scheduled campaign cannot be cancelled here.
          </p>
          <p>{MARKETING_OFF_TEXT}</p>
        </>
      }
      send={(reason) => scheduleCampaign(context.deps, campaign, versionId, instant ?? '', reason)}
      done={(next) => ({
        title: 'The campaign was approved and scheduled',
        detail: `Its run is scheduled for ${at(next.runs.at(-1)?.scheduled_for ?? instant ?? null)}. Nothing was sent.`,
        reset: () => {
          resetDate();
          resetTime();
        },
      })}
    >
      <TextField
        id={`${id}-date`}
        type="date"
        label="Date of the run (UTC)"
        value={date}
        onChange={setDate}
        problem={problem}
      />
      <TextField
        id={`${id}-time`}
        type="time"
        label="Time of the run (UTC)"
        value={time}
        onChange={setTime}
        problem={undefined}
        hint="Both are in UTC, not your local time. The run must be in the future."
      />
    </ReasonCommand>
  );
}

const RUN_FORMS: Readonly<
  Record<
    RunStep,
    {
      readonly reportAs: string;
      readonly operation: ManagementOperation;
      readonly title: string;
      readonly reasonLabel: string;
      readonly done: { readonly title: string; readonly detail: string };
    }
  >
> = Object.freeze({
  start: {
    reportAs: 'start_campaign_run',
    operation: 'startCampaignRun',
    title: 'Start the run',
    reasonLabel: 'Reason to start the run',
    done: {
      title: 'The run was started',
      detail: 'Recipients are now checked for consent and eligibility. The counts are shown below.',
    },
  },
  pause: {
    reportAs: 'pause_campaign',
    operation: 'pauseCampaign',
    title: 'Pause the campaign',
    reasonLabel: 'Reason to pause the campaign',
    done: { title: 'The campaign was paused', detail: 'No further send is requested.' },
  },
  complete: {
    reportAs: 'complete_campaign',
    operation: 'completeCampaign',
    title: 'Complete the campaign',
    reasonLabel: 'Reason to complete the campaign',
    done: {
      title: 'The campaign was completed',
      detail: 'It is finished: nothing more is sent and nothing more can be changed.',
    },
  },
});

/** Start (a power action), pause or complete (D-9), each only from a state the server allows. */
export function RunForm({
  context,
  campaign,
  step,
}: {
  readonly context: CampaignFormContext;
  readonly campaign: Campaign;
  readonly step: RunStep;
}) {
  const form = RUN_FORMS[step];
  const scheduledFor = campaign.runs.at(-1)?.scheduled_for;
  return (
    <ReasonCommand<Campaign>
      context={context}
      id={step}
      scope={campaign.id}
      reportAs={form.reportAs}
      operation={form.operation}
      title={form.title}
      reasonLabel={form.reasonLabel}
      statement={
        step === 'start' ? (
          <>
            <p data-testid="start-stated">
              This starts the run of <q>{campaign.display_name}</q> now
              {scheduledFor === undefined
                ? ''
                : `, whatever the time: the approver scheduled it for ${at(scheduledFor)}, and the server does not hold a run until then`}
              . The audience is worked out at this moment, and a send is requested only for a person
              who passes the consent, the preference, the eligibility and the frequency checks at
              this moment.
            </p>
            <p>{MARKETING_OFF_TEXT}</p>
          </>
        ) : step === 'pause' ? (
          <p data-testid="pause-stated">
            This pauses <q>{campaign.display_name}</q>: no further send is requested. What was
            already sent is not recalled. A paused campaign cannot be resumed here; it can only be
            completed.
          </p>
        ) : (
          <p data-testid="complete-stated">
            This completes <q>{campaign.display_name}</q>. It is final: a completed campaign sends
            nothing more and takes no further change.
          </p>
        )
      }
      send={(reason) => runCampaign(context.deps, step, campaign, reason)}
      done={() => form.done}
    />
  );
}
