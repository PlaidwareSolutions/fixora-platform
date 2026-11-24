'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import {
  type TechnicianContext,
  type TechnicianProfile,
  loadTechnicianContext,
} from '../lib/context';
import { type ProfileAction, awaitsSubmit } from '../lib/profile-onboarding';
import { ONBOARDING_PATH, copyFor, pathIndex } from '../lib/status-copy';
import { useLoad } from '../lib/use-load';
import { ProfileOnboarding } from './profile-onboarding';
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

/** Why the page was read again: the server refused a start or a submit as a conflict. */
export const REFUSED_TEXT: Readonly<Record<ProfileAction, string>> = Object.freeze({
  profile_start:
    'Your profile could not be started because something changed in the meantime. This page now shows the latest state. Try again.',
  profile_submit:
    'Your profile could not be submitted because something changed in the meantime. This page now shows the latest state. Try again.',
});

const NO_PROFILE = (
  <section className="state" data-state="no_technician_profile" aria-labelledby="no-profile">
    <h2 id="no-profile">No technician profile</h2>
    <p>
      You are signed in, but there is no technician profile for your account. If your company
      invited you, ask them to check the invitation. Nothing is wrong with your sign-in.
    </p>
  </section>
);

const cardOf =
  (contractorName: string | undefined) => (technician: TechnicianProfile['technician']) => (
    <ProfileCard profile={{ technician, contractorName }} />
  );

export function ContextView({
  context,
  onRefused = () => undefined,
  onSend,
}: {
  readonly context: TechnicianContext;
  /** A start or submit the server refused as a conflict: the screen reads the state again once. */
  readonly onRefused?: (action: ProfileAction) => void;
  readonly onSend?: () => void;
}) {
  const flowProps = { onRefused, ...(onSend === undefined ? {} : { onSend }) };
  const claimable = (context.claimable ?? []).map((entry) => (
    <ProfileOnboarding
      key={entry.slot.id}
      initial={{ kind: 'start', slot: entry.slot }}
      contractorName={entry.contractorName}
      {...flowProps}
      cardFor={cardOf(entry.contractorName)}
    />
  ));
  if (context.kind === 'none') return claimable.length === 0 ? NO_PROFILE : <>{claimable}</>;
  return (
    <>
      {context.profiles.map((profile) =>
        awaitsSubmit(profile.technician) ? (
          <ProfileOnboarding
            key={profile.technician.id}
            initial={{ kind: 'started', technician: profile.technician }}
            contractorName={profile.contractorName}
            {...flowProps}
            cardFor={cardOf(profile.contractorName)}
          />
        ) : (
          <ProfileCard key={profile.technician.id} profile={profile} />
        ),
      )}
      {claimable}
    </>
  );
}

/**
 * The technician's own context, read from the server through the self-scoped operations, with the
 * start and submit of the profile where the server offers them (FIX-VS-003 section 7.5).
 */
export function TechnicianContextScreen() {
  const { api, reporter } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => loadTechnicianContext(api, correlationId, { claimable: true }),
    'technician-context',
  );
  const [refused, setRefused] = useState<ProfileAction | undefined>(undefined);
  const noticeRef = useRef<HTMLElement>(null);
  const onRefused = useCallback(
    (action: ProfileAction) => {
      setRefused(action);
      retry(); // read the state again, once
    },
    [retry],
  );
  const onSend = useCallback(() => {
    setRefused(undefined);
  }, []);
  const viewed = result.phase === 'success';
  useEffect(() => {
    if (viewed)
      reporter.report({ kind: 'funnel', name: 'technician_context_viewed', route: '/home' });
  }, [viewed, reporter]);
  useEffect(() => {
    if (viewed && refused !== undefined) noticeRef.current?.focus();
  }, [viewed, refused]);
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  return (
    <>
      {refused === undefined ? null : (
        <section
          className="notice"
          data-state="profile_refused"
          data-testid="profile-refused"
          role="alert"
          tabIndex={-1}
          ref={noticeRef}
        >
          <p>{REFUSED_TEXT[refused]}</p>
        </section>
      )}
      <ContextView context={result.data} onRefused={onRefused} onSend={onSend} />
    </>
  );
}
