'use client';

import { useEffect } from 'react';

import { useServices } from '../lib/app-context';
import {
  type TechnicianContext,
  type TechnicianProfile,
  loadTechnicianContext,
} from '../lib/context';
import { ONBOARDING_PATH, copyFor, pathIndex } from '../lib/status-copy';
import { useLoad } from '../lib/use-load';
import { StateView } from './state-view';

/** The reference shown for support: the first eight characters of the server's technician id. */
export function shortReference(id: string): string {
  return id.slice(0, 8);
}

/** One technician profile as the server reports it (FIX-TECH-001 D5, D6). Pure and static. */
export function ProfileCard({ profile }: { readonly profile: TechnicianProfile }) {
  const { technician, contractorName } = profile;
  const copy = copyFor(technician.status);
  const index = pathIndex(technician.status);
  return (
    <article className="profile" aria-labelledby={`profile-${technician.id}`}>
      <h2 id={`profile-${technician.id}`}>{contractorName ?? 'Your contractor company'}</h2>
      {contractorName === undefined ? (
        <p className="notice">The company name is not available right now.</p>
      ) : null}
      <dl>
        <dt>Status</dt>
        <dd>
          <span className="badge" data-tone={copy.tone} data-testid="technician-status">
            {copy.heading}
          </span>{' '}
          <code data-testid="technician-status-code">{technician.status}</code>
        </dd>
        <dt>What this means</dt>
        <dd data-testid="technician-status-meaning">{copy.meaning}</dd>
        <dt>Service profile</dt>
        <dd data-testid="service-profile">
          {technician.service_profile_approved ? 'Approved' : 'Not approved yet'}
        </dd>
        <dt>Reference</dt>
        <dd>
          <code data-testid="technician-reference">{shortReference(technician.id)}</code>
        </dd>
      </dl>
      {index >= 0 ? (
        <ol className="steps" aria-label="Onboarding progress">
          {ONBOARDING_PATH.map((step, position) => (
            <li
              key={step}
              aria-current={position === index ? 'step' : undefined}
              data-done={position < index ? 'true' : 'false'}
            >
              {copyFor(step).heading}
              {position < index ? ' (done)' : position === index ? ' (current)' : ''}
            </li>
          ))}
        </ol>
      ) : null}
    </article>
  );
}

export function ContextView({ context }: { readonly context: TechnicianContext }) {
  if (context.kind === 'none') {
    return (
      <section className="state" data-state="no_technician_profile" aria-labelledby="no-profile">
        <h2 id="no-profile">No technician profile</h2>
        <p>
          You are signed in, but there is no technician profile for your account. If your company
          invited you, ask them to check the invitation. Nothing is wrong with your sign-in.
        </p>
      </section>
    );
  }
  return (
    <>
      {context.profiles.map((profile) => (
        <ProfileCard key={profile.technician.id} profile={profile} />
      ))}
    </>
  );
}

/** The technician's own context, read from the server through the three self-scoped operations. */
export function TechnicianContextScreen() {
  const { api, reporter } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => loadTechnicianContext(api, correlationId),
    'technician-context',
  );
  const viewed = result.phase === 'success';
  useEffect(() => {
    if (viewed)
      reporter.report({ kind: 'funnel', name: 'technician_context_viewed', route: '/home' });
  }, [viewed, reporter]);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  return <ContextView context={result.data} />;
}
