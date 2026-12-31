'use client';

import type {
  GrowthAudience,
  GrowthCampaignListResponse,
  GrowthCampaignSummary,
} from '@fixora/api-client';
import { StateView, When, MoreButton } from '@fixora/staff-shell';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import {
  type CampaignsView,
  readCampaignPage,
  readCampaigns,
} from '../../lib/campaigns/campaigns-api';
import { type CampaignRefusal, campaignCopy } from '../../lib/campaigns/refusals';
import {
  CAMPAIGN_DRAFT_PERMISSION,
  segmentText,
  stateWords,
  typeWords,
} from '../../lib/campaigns/rules';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Empty, Reading, ScreenHead, TableWrap } from '../common/screen';
import {
  type CampaignFormContext,
  CampaignOutcomeView,
  CreateCampaignForm,
  CriterionForm,
  MARKETING_OFF_TEXT,
} from './campaign-forms';

/**
 * `/manage/campaigns` (FIX-MGMT-010 D-1): the campaigns the server lists, newest first and a page at
 * a time; the audiences with their criteria in words; create a draft; add a criterion. One campaign
 * opens on its own page. No person is listed, searched or shown here (D-11).
 */

const ROUTE = '/manage/campaigns';
const REPORT = Object.freeze({ name: 'campaigns_load_failed', route: ROUTE });

/** The older pages asked for, kept only while the first page they continue is the one shown. */
interface Older {
  readonly base: GrowthCampaignListResponse;
  readonly campaigns: readonly GrowthCampaignSummary[];
  readonly next: string | null;
}

function Campaigns({ first }: { readonly first: GrowthCampaignListResponse }) {
  const deps = useCommandDeps();
  const { reporter } = useServices();
  const [kept, setKept] = useState<Older | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<
    { readonly base: GrowthCampaignListResponse; readonly refusal: CampaignRefusal } | undefined
  >(undefined);
  // a refusal of an older page belongs to the list it was asked for (review m-4)
  const refusal = failed?.base === first ? failed.refusal : undefined;
  // a new read of the first page starts the list again: older pages are never mixed into it
  const older = kept?.base === first ? kept : undefined;
  const campaigns =
    older === undefined ? first.campaigns : [...first.campaigns, ...older.campaigns];
  const next = older === undefined ? first.next_after : older.next;
  const more = (after: string): void => {
    if (deps === undefined) return;
    setBusy(true);
    void readCampaignPage(deps, after).then((result) => {
      setBusy(false);
      if (!result.ok) {
        reporter.report({
          kind: 'error',
          name: REPORT.name,
          route: REPORT.route,
          state: result.refusal.id,
          correlationId: result.refusal.reference,
        });
        setFailed({ base: first, refusal: result.refusal });
        return;
      }
      setFailed(undefined);
      setKept((now) => ({
        base: first,
        campaigns: [...(now?.base === first ? now.campaigns : []), ...result.data.campaigns],
        next: result.data.next_after,
      }));
    });
  };
  return (
    <section aria-labelledby="campaigns-list">
      <h2 id="campaigns-list" className="unseen">
        Campaigns
      </h2>
      {campaigns.length === 0 ? (
        <div data-testid="no-campaigns">
          <Empty icon="megaphone" title="No campaign exists yet." />
        </div>
      ) : (
        <TableWrap stack label="Campaigns, newest first">
          <table data-testid="campaigns">
            <caption>Campaigns, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Campaign</th>
                <th scope="col">Kind</th>
                <th scope="col">State</th>
                <th scope="col">Since</th>
                <th scope="col">Created</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((campaign) => (
                <tr key={campaign.id} data-state={campaign.state}>
                  <th scope="row">
                    <Link href={`${ROUTE}/${campaign.id}`}>{campaign.display_name}</Link>
                  </th>
                  <td data-label="Kind">{typeWords(campaign.campaign_type)}</td>
                  <td data-label="State">
                    <span className="chip">{stateWords(campaign.state)}</span>
                  </td>
                  <td data-label="Since">
                    <When iso={campaign.state_changed_at} none="not yet" />
                  </td>
                  <td data-label="Created">
                    <When iso={campaign.created_at} none="not yet" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {refusal === undefined ? null : (
        <RefusalNotice
          id={refusal.id}
          copy={campaignCopy(refusal.id)}
          reference={refusal.reference}
        />
      )}
      <MoreButton
        more={typeof next === 'string'}
        reading={busy}
        failed={refusal !== undefined}
        onMore={() => {
          if (typeof next === 'string') more(next);
        }}
      >
        Show older campaigns
      </MoreButton>
      {older === undefined ? null : (
        <p className="help" data-testid="older-shown">
          Older campaigns are shown until the list is read again; it then starts from the newest.
        </p>
      )}
    </section>
  );
}

function Audiences({
  audiences,
  cut,
}: {
  readonly audiences: readonly GrowthAudience[];
  readonly cut: boolean;
}) {
  return (
    <section aria-labelledby="audiences-list">
      <h2 id="audiences-list">Audiences</h2>
      <p className="help">A set of criteria, all of which a person must meet. It names nobody.</p>
      <p className="help">
        People are checked against an audience, and against their consent, only when a campaign run
        starts.
      </p>
      {audiences.length === 0 ? (
        <div data-testid="no-audiences">
          <Empty icon="team" title="No audience exists yet." />
        </div>
      ) : (
        <TableWrap stack label="Audiences, newest first">
          <table data-testid="audiences">
            <caption>Audiences, newest first</caption>
            <thead>
              <tr>
                <th scope="col">Audience</th>
                <th scope="col">Criteria</th>
                <th scope="col">Used by a campaign version</th>
                <th scope="col">Created</th>
              </tr>
            </thead>
            <tbody>
              {audiences.map((audience) => (
                <tr key={audience.id} data-in-use={audience.in_use ? 'yes' : 'no'}>
                  <th scope="row" title={audience.id}>
                    {audience.display_name}
                  </th>
                  <td data-label="Criteria">
                    {audience.segments.length === 0 ? (
                      'None yet'
                    ) : (
                      <ul>
                        {audience.segments.map((segment) => (
                          <li key={segment.id}>{segmentText(segment)}</li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td data-label="Used by a campaign version">
                    {audience.in_use ? 'Yes: it takes no more criteria' : 'No'}
                  </td>
                  <td data-label="Created">
                    <When iso={audience.created_at} none="not yet" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {cut ? (
        <p className="notice" data-testid="audiences-more">
          Only the 50 newest audiences are shown. A version can name only one of these.
        </p>
      ) : null}
    </section>
  );
}

export function CampaignsScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { state, refresh, reading } = useScreenRead<CampaignsView, CampaignRefusal>(
    readCampaigns,
    REPORT,
  );
  const [outcome, setOutcome] = useState<Outcome<CampaignRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<CampaignRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'campaigns_opened', route: ROUTE });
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
  const view = state.phase === 'ready' ? state.data : undefined;

  return (
    <>
      <ScreenHead
        title="Campaigns"
        lead="Reminders of the seasonal maintenance of a home: information only, with no offer and no discount."
        again={{
          what: 'the campaigns',
          onClick: refresh,
          reading,
          failed: readRefusal !== undefined,
        }}
        aboutTitle="How a campaign is approved"
        about={
          <p data-testid="governed">
            A campaign reminds people of the seasonal maintenance of their home. It gives
            information only: it carries no offer and no discount. One administrator drafts and
            validates it; a second, who wrote no part of it, approves and schedules it; a run is
            then started by hand.
          </p>
        }
      />
      <p className="notice" data-testid="marketing-off">
        {MARKETING_OFF_TEXT}
      </p>
      {outcome === undefined ? null : (
        <CampaignOutcomeView
          outcome={outcome}
          reads={{ failed: readRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the campaigns.</Reading> : null}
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
            title: 'The campaigns could not be read again',
            body: 'What is shown may be out of date, so every change is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {view === undefined ? null : (
        <>
          <Campaigns first={view.campaigns} />
          {context === undefined || !canDraft ? null : (
            <Changes label="Add a campaign">
              <CreateCampaignForm context={context} />
            </Changes>
          )}
          <Audiences
            audiences={view.audiences.audiences}
            cut={view.audiences.next_after !== null}
          />
          {context === undefined || !canDraft ? null : (
            <Changes label="Change an audience">
              <CriterionForm context={context} audiences={view.audiences.audiences} />
            </Changes>
          )}
        </>
      )}
    </>
  );
}
