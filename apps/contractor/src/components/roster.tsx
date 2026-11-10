'use client';

import type {
  TechnicianCredentialsResponse,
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
  TECHNICIAN_STATUS_LABEL,
  dateOf,
  labelOf,
  shortId,
} from '../lib/technician-status';
import { type LoadState, useLoad } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { StateView } from './state-view';

/**
 * The technician roster and detail (FIX-CON-003). Everything shown is what the server answered for
 * the signed-in company: the client never filters by organization, never decides eligibility and never
 * writes. The views are pure (props in, markup out) so the unit tests render them directly; the
 * containers below read through the generated client.
 */

const ROSTER_LABEL = 'Technician roster';

function Status({ status }: { readonly status: string }) {
  return (
    <strong data-testid="technician-status" data-status={status}>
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
    <ul className="roster" aria-label={ROSTER_LABEL}>
      {technicians.map((technician) => (
        <li key={technician.id} data-testid="roster-row">
          <Link href={`${ROUTES.technicians}/${technician.id}`}>
            Technician {shortId(technician.id)}
          </Link>{' '}
          <Status status={technician.status} />
          <span className="notice">
            {' '}
            since {dateOf(technician.status_changed_at)}
            {technician.service_profile_approved ? ', service profile approved' : ''}
          </span>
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
      <section className="state" data-state="empty" role="status" aria-live="polite">
        <h2>No technicians yet</h2>
        <p>Technicians your company adds will appear here with their onboarding status.</p>
      </section>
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
  if (!allowed) return <StateView state="forbidden" />;
  return (
    <>
      <h1>Technicians</h1>
      <p className="notice">Statuses are as Fixora reports them.</p>
      <p>
        <Link href={ROUTES.technicianInvite}>Invite a technician</Link>
        {' | '}
        <Link href={ROUTES.members}>Company members</Link>
      </p>
      <RosterPage contractorId={view.organizationId} first />
    </>
  );
}

export function CredentialList({
  credentials,
}: {
  readonly credentials: readonly SupplyCredentialResponse[];
}) {
  if (credentials.length === 0) return <p>No credentials recorded.</p>;
  return (
    <ul aria-label="Credentials">
      {credentials.map((credential) => (
        <li key={credential.id} data-testid="credential-row">
          {labelOf(CREDENTIAL_KIND_LABEL, credential.kind)}{' '}
          <code>{credential.credential_code}</code>:{' '}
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
        <strong>{eligibility.eligible ? 'Eligible' : 'Not eligible'}</strong> as of now, as Fixora
        reports it.
      </p>
      {eligibility.reason_codes.length === 0 ? null : (
        <ul aria-label="Reasons">
          {eligibility.reason_codes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
      )}
      {eligibility.policy_name === null ? null : (
        <p className="notice">
          Requirement set <code>{eligibility.policy_name}</code>
          {eligibility.policy_version === null
            ? ''
            : ` version ${String(eligibility.policy_version)}`}
        </p>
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
    <section aria-label={title}>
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
  count === 0 ? 'No skills assigned.' : `${String(count)} skill${count === 1 ? '' : 's'} assigned.`;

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
  const credentials = useLoad<TechnicianCredentialsResponse>(
    (correlationId) => api.call('listTechnicianCredentials', { params, correlationId }),
    `credentials:${technicianId}`,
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
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const technician = result.data;
  return (
    <>
      <h1>Technician {shortId(technician.id)}</h1>
      <p>
        Status: <Status status={technician.status} />, since {dateOf(technician.status_changed_at)}.
        Service profile {technician.service_profile_approved ? 'approved' : 'not approved'}.
      </p>
      <SectionFrame title="Eligibility" result={eligibility.result} retry={eligibility.retry}>
        {eligibility.result.phase === 'success' ? (
          <EligibilityBlock eligibility={eligibility.result.data} />
        ) : null}
      </SectionFrame>
      <SectionFrame title="Credentials" result={credentials.result} retry={credentials.retry}>
        {credentials.result.phase === 'success' ? (
          <CredentialList credentials={credentials.result.data.credentials} />
        ) : null}
      </SectionFrame>
      <SectionFrame title="Skills" result={skills.result} retry={skills.retry}>
        {skills.result.phase === 'success' ? (
          <p>{skillsLine(skills.result.data.skill_ids.length)}</p>
        ) : null}
      </SectionFrame>
      <p>
        <Link href={ROUTES.technicians}>Back to technicians</Link>
      </p>
    </>
  );
}

export function DetailScreen({ technicianId }: { readonly technicianId: string }) {
  const { view, retry, allowed } = useRosterGate();
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <StateView state="forbidden" />;
  return <Detail technicianId={technicianId} />;
}
