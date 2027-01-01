'use client';

import type {
  TechnicianSkillsResponse,
  SupplyCredentialResponse,
  TechnicianEligibilityResponse,
  TechnicianResponse,
  TechniciansResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';

import { useServices } from '../lib/app-context';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import {
  CREDENTIAL_KIND_LABEL,
  CREDENTIAL_STATUS_LABEL,
  ELIGIBILITY_REASON_WORDS,
  TECHNICIAN_STATUS_LABEL,
  TECHNICIAN_STATUS_NOTE,
  dateOf,
  happenedOn,
  labelOf,
  toneOf,
} from '../lib/technician-status';
import { type LoadState, useLoad } from '../lib/use-server';
import { codeWords } from '../lib/words';
import { CredentialsPanel } from './credentials';
import { OrganizationView } from './organization-view';
import { BackLink, Empty, PageHead, RefusedPage } from './page';
import { StateView, type ViewState } from './state-view';
import { TechnicianCodeNote, TechnicianName } from './technician-name';

/**
 * The technician roster and detail (FIX-CON-003). Everything shown is what the server answered for
 * the signed-in company: the client never filters by organization, never decides eligibility and never
 * writes. The views are pure (props in, markup out) so the unit tests render them directly; the
 * containers below read through the generated client.
 */

const ROSTER_LABEL = 'Technician roster';

function Status({ status }: { readonly status: string }) {
  return (
    <strong
      className="chip"
      data-tone={toneOf(status)}
      data-testid="technician-status"
      data-status={status}
    >
      {labelOf(TECHNICIAN_STATUS_LABEL, status)}
    </strong>
  );
}

export function RosterList({
  technicians,
}: {
  readonly technicians: readonly TechnicianResponse[];
}) {
  return (
    <ul className="rows roster" aria-label={ROSTER_LABEL}>
      {technicians.map((technician) => (
        <li key={technician.id} className="open-row" data-testid="roster-row">
          <span className="icon-chip" data-icon="account" aria-hidden="true" />
          <div className="row-text">
            <Link className="row-title" href={`${ROUTES.technicians}/${technician.id}`}>
              <TechnicianName technician={technician} />
            </Link>
            <span className="row-note">
              This status since {happenedOn(technician.status_changed_at)}
            </span>
          </div>
          <Status status={technician.status} />
        </li>
      ))}
    </ul>
  );
}

/** One page of the roster; "Show more" renders the next page beneath, each read on its own. */
function RosterPage({
  contractorId,
  after,
  first,
}: {
  readonly contractorId: string;
  readonly after?: string;
  readonly first: boolean;
}) {
  const { api } = useServices();
  const [more, setMore] = useState(false);
  const { result, retry } = useLoad<TechniciansResponse>(
    (correlationId) =>
      api.call('listTechnicians', {
        params: { contractorId },
        query: after === undefined ? {} : { after },
        correlationId,
      }),
    `roster:${contractorId}:${after ?? 'first'}`,
  );
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const { technicians, next_after: next } = result.data;
  if (technicians.length === 0 && first) {
    return (
      <Empty icon="team" title="No technicians yet">
        <p>Invite the people who do your company&apos;s jobs. They will appear here.</p>
        <p>
          <Link href={ROUTES.technicianInvite}>Invite your first technician</Link>
        </p>
      </Empty>
    );
  }
  return (
    <>
      <RosterList technicians={technicians} />
      {next === null ? null : more ? (
        <RosterPage contractorId={contractorId} after={next} first={false} />
      ) : (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setMore(true);
          }}
        >
          Show more
        </button>
      )}
    </>
  );
}

/** Whether the signed-in person may be shown the roster; false renders the forbidden state. */
function useRosterGate() {
  const { view, retry } = useOrganization();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.technicians);
  return { view, retry, allowed };
}

export function RosterScreen() {
  const { view, retry, allowed } = useRosterGate();
  const { reporter } = useServices();
  useEffect(() => {
    if (allowed) {
      reporter.report({ kind: 'funnel', name: 'roster_viewed', route: ROUTES.technicians });
    }
  }, [allowed, reporter]);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return (
    <>
      <PageHead
        title="Technicians"
        lead="The people who do your company's jobs. Open one to see whether they can take jobs, and what is missing."
      >
        <Link href={ROUTES.technicianInvite} className="button">
          Invite a technician
        </Link>
      </PageHead>
      <RosterPage contractorId={view.organizationId} first />
      <TechnicianCodeNote />
    </>
  );
}

export function CredentialList({
  credentials,
}: {
  readonly credentials: readonly SupplyCredentialResponse[];
}) {
  if (credentials.length === 0) return <p>No credentials yet.</p>;
  return (
    <ul aria-label="Credentials">
      {credentials.map((credential) => (
        <li key={credential.id} data-testid="credential-row">
          {labelOf(CREDENTIAL_KIND_LABEL, credential.kind)} {codeWords(credential.credential_code)}:{' '}
          <strong>{labelOf(CREDENTIAL_STATUS_LABEL, credential.status)}</strong>
          {credential.expires_at === null ? '' : `, expires ${dateOf(credential.expires_at)}`}
        </li>
      ))}
    </ul>
  );
}

export function EligibilityBlock({
  eligibility,
}: {
  readonly eligibility: TechnicianEligibilityResponse;
}) {
  return (
    <div data-testid="eligibility" data-eligible={String(eligibility.eligible)}>
      <p>
        <strong className="chip" data-tone={eligibility.eligible ? 'good' : 'wait'}>
          {eligibility.eligible ? 'Can take jobs' : 'Cannot take jobs'}
        </strong>{' '}
        <span className="row-note">right now.</span>
      </p>
      {eligibility.reason_codes.length === 0 ? null : (
        <ul className="codes" aria-label="Reasons">
          {eligibility.reason_codes.map((code) => (
            <li key={code} data-code={code}>
              {Object.hasOwn(ELIGIBILITY_REASON_WORDS, code)
                ? ELIGIBILITY_REASON_WORDS[code]
                : codeWords(code)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A section of the detail that loads and fails on its own, so one refusal does not hide the rest. */
function SectionFrame({
  title,
  result,
  retry,
  children,
}: {
  readonly title: string;
  readonly result: LoadState<unknown>;
  readonly retry: () => void;
  readonly children: ReactNode;
}) {
  return (
    <section className="card" aria-label={title}>
      <h2>{title}</h2>
      {result.phase === 'loading' ? <StateView state="loading" /> : null}
      {result.phase === 'error' ? (
        <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
      ) : null}
      {result.phase === 'success' ? children : null}
    </section>
  );
}

const skillsLine = (count: number): string =>
  count === 0
    ? 'No skills on their profile yet.'
    : `${String(count)} skill${count === 1 ? '' : 's'} on their profile.`;

const NO_TECHNICIAN = {
  title: 'Technician not found',
  body: 'This link does not lead to a technician. Go back to the list and open the technician from there.',
};

/**
 * Why a technician's page did not open. Nothing is entered on it, so a request the server calls
 * invalid is a broken link: no technician has that address.
 */
export function TechnicianProblem({
  state,
  reference,
  onRetry,
}: {
  readonly state: ViewState;
  readonly reference: string;
  readonly onRetry: () => void;
}) {
  const missing = state === 'validation' || state === 'not_found';
  return (
    <>
      <BackLink href={ROUTES.technicians} label="Back to technicians" />
      <StateView
        state={missing ? 'not_found' : state}
        words={missing ? NO_TECHNICIAN : undefined}
        reference={reference}
        onRetry={onRetry}
        headingLevel={1}
      />
    </>
  );
}

function Detail({ technicianId }: { readonly technicianId: string }) {
  const { api, reporter } = useServices();
  const params = { technicianId };
  const { result, retry } = useLoad<TechnicianResponse>(
    (correlationId) => api.call('getTechnician', { params, correlationId }),
    `technician:${technicianId}`,
  );
  const eligibility = useLoad<TechnicianEligibilityResponse>(
    (correlationId) => api.call('getTechnicianEligibility', { params, correlationId }),
    `eligibility:${technicianId}`,
  );
  const skills = useLoad<TechnicianSkillsResponse>(
    (correlationId) => api.call('getTechnicianSkills', { params, correlationId }),
    `skills:${technicianId}`,
  );
  const loaded = result.phase === 'success';
  useEffect(() => {
    if (loaded) {
      reporter.report({
        kind: 'funnel',
        name: 'technician_detail_viewed',
        route: ROUTES.technicians,
      });
    }
  }, [loaded, reporter]);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <TechnicianProblem
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
      />
    );
  }
  const technician = result.data;
  return (
    <>
      <PageHead
        back={{ href: ROUTES.technicians, label: 'Back to technicians' }}
        title={<TechnicianName technician={technician} />}
        lead={
          <>
            Status: <Status status={technician.status} /> since{' '}
            {happenedOn(technician.status_changed_at)}.{' '}
            {Object.hasOwn(TECHNICIAN_STATUS_NOTE, technician.status)
              ? TECHNICIAN_STATUS_NOTE[technician.status]
              : null}
          </>
        }
      />
      <TechnicianCodeNote />
      <div className="pair">
        <SectionFrame
          title="Can they take jobs?"
          result={eligibility.result}
          retry={eligibility.retry}
        >
          {eligibility.result.phase === 'success' ? (
            <EligibilityBlock eligibility={eligibility.result.data} />
          ) : null}
        </SectionFrame>
        <SectionFrame title="Skills" result={skills.result} retry={skills.retry}>
          {skills.result.phase === 'success' ? (
            <p>{skillsLine(skills.result.data.skill_ids.length)}</p>
          ) : null}
        </SectionFrame>
      </div>
      <section aria-label="Credentials">
        <h2>Credentials</h2>
        <CredentialsPanel
          key={technicianId}
          scope={{ kind: 'technician', technicianId }}
          route={ROUTES.technicians}
          headingLevel={3}
        />
      </section>
    </>
  );
}

export function DetailScreen({ technicianId }: { readonly technicianId: string }) {
  const { view, retry, allowed } = useRosterGate();
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return <Detail technicianId={technicianId} />;
}
