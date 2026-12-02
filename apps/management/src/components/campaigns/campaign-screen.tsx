'use client';

import type { GrowthAudience, GrowthCampaignRunStatusResponse } from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { type CampaignDetail, readCampaign } from '../../lib/campaigns/campaigns-api';
import { type CampaignRefusal, campaignCopy } from '../../lib/campaigns/refusals';
import {
  CAMPAIGN_APPROVE_PERMISSION,
  CAMPAIGN_DRAFT_PERMISSION,
  CAMPAIGN_RUN_PERMISSION,
  RECIPIENT_STATES,
  RECIPIENT_WORDS,
  actionsFor,
  latestVersion,
  mayApprove,
  segmentText,
  shortId,
  stateWords,
  typeWords,
} from '../../lib/campaigns/rules';
import type { CommandDeps } from '../../lib/commands/command-api';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';
import {
  ApproveForm,
  type CampaignFormContext,
  CampaignOutcomeView,
  MARKETING_OFF_TEXT,
  RunForm,
  ValidateForm,
  VersionForm,
  at,
} from './campaign-forms';

/**
 * `/manage/campaigns/{campaignId}` (FIX-MGMT-010 D-1): one campaign with its versions, its recorded
 * decisions and the counts of each run, and the commands the server accepts from its state (D-6 to
 * D-9). Each form is shown only to a holder of its own key and only in a state the server allows it
 * from; the approval is never offered to the campaign's creator or validator (OD-W9-06). Runs are
 * shown as counts only: no recipient, no person (D-10, D-11).
 */

const ROUTE = '/manage/campaigns';
const REPORT = Object.freeze({ name: 'campaign_load_failed', route: ROUTE });

function who(id: string | null, me: string | undefined) {
  if (id === null) return <>nobody recorded</>;
  return <span title={id}>{id === me ? 'you' : `account ${shortId(id)}`}</span>;
}

const audienceName = (audiences: readonly GrowthAudience[], id: string | null): string => {
  if (id === null) return 'None';
  return (
    audiences.find((audience) => audience.id === id)?.display_name ?? `audience ${shortId(id)}`
  );
};

/** A count as the server sent it; anything that is not a whole number is shown as zero. */
const countOf = (counts: Readonly<Record<string, unknown>>, state: string): number => {
  const value = Object.hasOwn(counts, state) ? counts[state] : 0;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
};

function Runs({ runs }: { readonly runs: readonly GrowthCampaignRunStatusResponse[] }) {
  return (
    <section aria-labelledby="campaign-runs">
      <h2 id="campaign-runs">Runs</h2>
      {runs.length === 0 ? (
        <p data-testid="no-runs">No run is scheduled.</p>
      ) : (
        runs.map((run) => (
          <div key={run.id} data-testid="run" data-run={run.id}>
            <dl>
              <dt>Scheduled for</dt>
              <dd>{at(run.scheduled_for)}</dd>
              <dt>Started</dt>
              <dd>{at(run.started_at)}</dd>
              <dt>Ended</dt>
              <dd>{at(run.ended_at)}</dd>
            </dl>
            <table data-testid="run-counts">
              <caption>Recipients of this run by state, as counts only</caption>
              <thead>
                <tr>
                  <th scope="col">State</th>
                  <th scope="col">Recipients</th>
                </tr>
              </thead>
              <tbody>
                {RECIPIENT_STATES.map((state) => (
                  <tr key={state} data-recipient-state={state}>
                    <th scope="row">{RECIPIENT_WORDS[state]}</th>
                    <td>{String(countOf(run.recipient_counts, state))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}
    </section>
  );
}

export function CampaignScreen({ campaignId }: { readonly campaignId: string }) {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const read = useCallback(
    (commandDeps: CommandDeps) => readCampaign(commandDeps, campaignId),
    [campaignId],
  );
  const { state, refresh, reading } = useScreenRead<CampaignDetail, CampaignRefusal>(read, REPORT);
  const [outcome, setOutcome] = useState<Outcome<CampaignRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<CampaignRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'campaign_opened', route: ROUTE });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (readRefusal?.effect === 'second_factor' ? readRefusal : undefined);
  if (secondFactor !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={secondFactor.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  const context: CampaignFormContext | undefined =
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked:
            state.phase === 'ready' && state.stale !== undefined
              ? 'stale'
              : reading
                ? 'reading'
                : undefined,
          onOutcome: setOutcome,
          refresh,
          onBlock: setBlocked,
        };
  const canDraft = holds(shell.permissions, CAMPAIGN_DRAFT_PERMISSION);
  const canApprove = holds(shell.permissions, CAMPAIGN_APPROVE_PERMISSION);
  const canRun = holds(shell.permissions, CAMPAIGN_RUN_PERMISSION);
  const detail = state.phase === 'ready' ? state.data : undefined;
  const campaign = detail?.campaign;
  const audiences = detail?.audiences.audiences ?? [];
  const actions = campaign === undefined ? undefined : actionsFor(campaign);
  const newest = campaign === undefined ? undefined : latestVersion(campaign);
  const me = shell.userId;
  const finished = campaign?.state === 'COMPLETED' || campaign?.state === 'CANCELLED';
  // the section is shown only when it holds something (review m-7)
  const anyStep =
    actions !== undefined &&
    (finished ||
      (canDraft && (actions.addVersion || actions.validate)) ||
      (canApprove && actions.approve) ||
      (canRun && (actions.start || actions.pause || actions.complete)));

  return (
    <>
      <p>
        <Link href={ROUTE}>All campaigns</Link>
      </p>
      <h1>{campaign === undefined ? 'Campaign' : campaign.display_name}</h1>
      <NotForRealData />
      <p className="notice" data-testid="marketing-off">
        {MARKETING_OFF_TEXT}
      </p>
      {outcome === undefined ? null : <CampaignOutcomeView outcome={outcome} />}
      <p>
        <button type="button" onClick={refresh} disabled={reading}>
          Read the campaign again
        </button>
      </p>
      {state.phase === 'loading' ? <p role="status">Reading the campaign.</p> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={campaignCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The campaign could not be read again',
            body: 'What is shown may be out of date, so every change is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {campaign === undefined || actions === undefined || detail === undefined ? null : (
        <>
          <section aria-labelledby="campaign-state">
            <h2 id="campaign-state">State</h2>
            <dl>
              <dt>State</dt>
              <dd data-testid="state" data-state={campaign.state}>
                {stateWords(campaign.state)}, since {at(campaign.state_changed_at)}
              </dd>
              <dt>Kind</dt>
              <dd>{typeWords(campaign.campaign_type)}: information only, no offer</dd>
              <dt>Created</dt>
              <dd data-testid="created-by">
                {at(campaign.created_at)} by {who(campaign.created_by_user_id, me)}
              </dd>
              <dt>Validated</dt>
              <dd data-testid="validated-by">
                {campaign.validated_at === null ? (
                  'not yet'
                ) : (
                  <>
                    {at(campaign.validated_at)} by {who(campaign.validated_by_user_id, me)}
                  </>
                )}
              </dd>
              <dt>Approved</dt>
              <dd data-testid="approved-by">
                {campaign.approved_at === null ? (
                  'not yet'
                ) : (
                  <>
                    {at(campaign.approved_at)} by {who(campaign.approved_by_user_id, me)}
                  </>
                )}
              </dd>
            </dl>
            {campaign.state === 'VALIDATED' ? (
              <p className="notice" data-testid="no-way-back">
                A validated campaign cannot return to draft from this screen: no such command
                exists. It waits for a second administrator.
              </p>
            ) : null}
            {campaign.state === 'SCHEDULED' ? (
              <p className="notice" data-testid="no-cancel">
                A scheduled campaign cannot be cancelled from this screen: no such command exists.
                Nothing is sent until its run is started by hand.
              </p>
            ) : null}
          </section>

          <section aria-labelledby="campaign-versions">
            <h2 id="campaign-versions">Versions</h2>
            {campaign.versions.length === 0 ? (
              <p data-testid="no-versions">This campaign has no version yet.</p>
            ) : (
              <table data-testid="versions">
                <caption>Versions of this campaign</caption>
                <thead>
                  <tr>
                    <th scope="col">Version</th>
                    <th scope="col">Audience</th>
                    <th scope="col">Criteria</th>
                    <th scope="col">Created</th>
                    <th scope="col">Standing</th>
                  </tr>
                </thead>
                <tbody>
                  {campaign.versions.map((version) => {
                    const audience = audiences.find(
                      (candidate) => candidate.id === version.audience_definition_id,
                    );
                    return (
                      <tr key={version.id}>
                        <th scope="row">{String(version.version_number)}</th>
                        <td title={version.audience_definition_id ?? undefined}>
                          {audienceName(audiences, version.audience_definition_id)}
                        </td>
                        <td>
                          {audience === undefined
                            ? 'Not among the audiences read'
                            : audience.segments.map(segmentText).join('; ')}
                        </td>
                        <td>{at(version.created_at)}</td>
                        <td>
                          {version.id === campaign.approved_version_id
                            ? 'Approved'
                            : version.id === campaign.validated_version_id
                              ? 'Validated'
                              : 'Draft'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>

          <Runs runs={detail.runs} />

          {context === undefined || !anyStep ? null : (
            <section aria-labelledby="campaign-commands">
              <h2 id="campaign-commands">Next step</h2>
              {actions.addVersion && canDraft ? (
                <VersionForm context={context} campaign={campaign} audiences={audiences} />
              ) : null}
              {actions.validate && canDraft && newest !== undefined ? (
                <ValidateForm context={context} campaign={campaign} version={newest} />
              ) : null}
              {actions.approve && canApprove && campaign.validated_version_id !== null ? (
                mayApprove(campaign, me) ? (
                  <ApproveForm
                    context={context}
                    campaign={campaign}
                    versionId={campaign.validated_version_id}
                  />
                ) : me === undefined ? (
                  <p data-testid="approve-unknown-person">
                    Your account could not be identified, so the approval is not offered. Sign in
                    again.
                  </p>
                ) : (
                  <p data-testid="approve-not-offered">
                    You created or validated this campaign, so you may not approve it: another
                    administrator must.
                  </p>
                )
              ) : null}
              {actions.start && canRun ? (
                <RunForm context={context} campaign={campaign} step="start" />
              ) : null}
              {actions.pause && canRun ? (
                <RunForm context={context} campaign={campaign} step="pause" />
              ) : null}
              {actions.complete && canRun ? (
                <RunForm context={context} campaign={campaign} step="complete" />
              ) : null}
              {finished ? (
                <p data-testid="finished">This campaign is finished: it takes no further change.</p>
              ) : null}
            </section>
          )}
        </>
      )}
    </>
  );
}
