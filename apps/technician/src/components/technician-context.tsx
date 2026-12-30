'use client';

import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import {
  type TechnicianContext,
  type TechnicianProfile,
  loadTechnicianContext,
} from '../lib/context';
import { type ProfileAction, awaitsSubmit } from '../lib/profile-onboarding';
import { ONBOARDING_PATH, copyFor, pathIndex, stepName } from '../lib/status-copy';
import { useLoad, useReturn } from '../lib/use-load';
import { CredentialStatusPanel } from './credentials';
import { ProfileOnboarding } from './profile-onboarding';
import { StateView } from './state-view';

/** The reference shown for support: the first eight characters of the server's technician id. */
export function shortReference(id: string): string {
  return id.slice(0, 8);
}

/**
 * One technician profile as the server reports it (FIX-TECH-001 D5, D6): the one card of a company,
 * with what the person does next. `work` is the answer to "can you take new work?" (FIX-TECH-014).
 */
export function ProfileCard({
  profile,
  work,
}: {
  readonly profile: TechnicianProfile;
  readonly work?: ReactNode;
}) {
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
          <span
            className="badge"
            data-tone={copy.tone}
            data-status={technician.status}
            data-testid="technician-status"
          >
            {copy.heading}
          </span>
        </dd>
        <dt>What this means</dt>
        <dd data-testid="technician-status-meaning">{copy.meaning}</dd>
        {copy.next === undefined ? null : (
          <>
            <dt>What you do next</dt>
            <dd data-testid="technician-status-next">{copy.next}</dd>
          </>
        )}
      </dl>
      {work}
      {index >= 0 ? (
        <div>
          <h3 id={`steps-${technician.id}`}>Your steps with Fixora</h3>
          <ol className="steps" aria-labelledby={`steps-${technician.id}`}>
            {ONBOARDING_PATH.map((step, position) => (
              <li
                key={step}
                aria-current={position === index ? 'step' : undefined}
                data-done={position < index ? 'true' : 'false'}
              >
                {stepName(step)}
                {position < index ? ' (done)' : position === index ? ' (now)' : ''}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <dl>
        <dt>Service profile</dt>
        <dd data-testid="service-profile">
          {technician.service_profile_approved ? 'Approved' : 'Not approved yet'}
        </dd>
        <dt>Reference for support</dt>
        <dd>
          <code data-testid="technician-reference">{shortReference(technician.id)}</code>
        </dd>
      </dl>
    </article>
  );
}

/** A start or a submit the server refused as a conflict, and the company it was for. */
export interface Refusal {
  readonly action: ProfileAction;
  readonly contractorId: string;
}

export interface RefusalNotice {
  readonly kind: 'retry' | 'started' | 'moved_on' | 'none_open' | 'not_available';
  readonly text: string;
}

/**
 * What to say after a refused step, read from the state the page loaded AGAIN, never assumed: the
 * step is offered again only when the server still offers it (FIX-VS-003 section 7.5).
 */
export function refusalNotice(refusal: Refusal, context: TechnicianContext): RefusalNotice {
  const mine =
    context.kind === 'profiles'
      ? context.profiles.find((p) => p.technician.contractor_id === refusal.contractorId)
      : undefined;
  const open = (context.claimable ?? []).some((c) => c.contractorId === refusal.contractorId);
  if (refusal.action === 'profile_start') {
    if (mine !== undefined) {
      return {
        kind: 'started',
        text: 'Your profile at this company is already started. Its current state is shown below.',
      };
    }
    if (open) {
      return {
        kind: 'retry',
        text: 'Your profile could not be started because something changed in the meantime. This page now shows the latest state. Try again.',
      };
    }
    return {
      kind: 'none_open',
      text: "There is no open technician profile to start at this company right now. Ask your company's administrator.",
    };
  }
  if (mine !== undefined && awaitsSubmit(mine.technician)) {
    return {
      kind: 'retry',
      text: 'Your profile could not be submitted because something changed in the meantime. This page now shows the latest state. Try again.',
    };
  }
  if (mine !== undefined) {
    return {
      kind: 'moved_on',
      text: 'Your profile is no longer waiting to be submitted. Its current state is shown below.',
    };
  }
  return {
    kind: 'not_available',
    text: "Your profile is not available to submit right now. Ask your company's administrator.",
  };
}

const NO_PROFILE = (
  <section className="state" data-state="no_technician_profile" aria-labelledby="no-profile">
    <h2 id="no-profile">No technician profile</h2>
    <p>
      You are signed in, but there is no technician profile for your account. If your company
      invited you, ask them to check the invitation. Nothing is wrong with your sign-in.
    </p>
  </section>
);

/** The card of a record the person's own read returned: credential state before travel included. */
const cardOf =
  (contractorName: string | undefined) => (technician: TechnicianProfile['technician']) => (
    <ProfileCard
      profile={{ technician, contractorName }}
      work={
        <CredentialStatusPanel
          technicianId={technician.id}
          contractorName={contractorName}
          full={false}
        />
      }
    />
  );

export function ContextView({
  context,
  onRefused = () => undefined,
  onSend,
  onBusy,
  onOwnerChanged,
}: {
  readonly context: TechnicianContext;
  /** A start or submit the server refused as a conflict: the screen reads the state again once. */
  readonly onRefused?: (refusal: Refusal) => void;
  readonly onSend?: () => void;
  readonly onBusy?: (busy: boolean) => void;
  /** Review MINOR-1: the server names another person at a send: the context is read again. */
  readonly onOwnerChanged?: () => void;
}) {
  const flowProps = (contractorId: string) => ({
    // FIX-TECH-OWNER-BIND: the flow's stored step is bound to the person the server named
    ownerId: context.userId,
    onRefused: (action: ProfileAction) => {
      onRefused({ action, contractorId });
    },
    ...(onSend === undefined ? {} : { onSend }),
    ...(onBusy === undefined ? {} : { onBusy }),
    ...(onOwnerChanged === undefined ? {} : { onOwnerChanged }),
  });
  const claimable = (context.claimable ?? []).map((entry) => (
    <ProfileOnboarding
      key={entry.slot.id}
      initial={{ kind: 'start', slot: entry.slot }}
      contractorName={entry.contractorName}
      {...flowProps(entry.contractorId)}
      cardFor={cardOf(entry.contractorName)}
    />
  ));
  if (context.kind === 'none') return claimable.length === 0 ? NO_PROFILE : <>{claimable}</>;
  return (
    <>
      {context.profiles.map((profile) =>
        awaitsSubmit(profile.technician) ? (
          <ProfileOnboarding
            // a newer version is a newer record: the flow starts again from it
            key={`${profile.technician.id}:${String(profile.technician.version)}`}
            initial={{ kind: 'started', technician: profile.technician }}
            contractorName={profile.contractorName}
            {...flowProps(profile.technician.contractor_id)}
            cardFor={cardOf(profile.contractorName)}
          />
        ) : (
          <Fragment key={profile.technician.id}>
            {cardOf(profile.contractorName)(profile.technician)}
          </Fragment>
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
  // a step sent while the page is read again wins over what that read says
  const steps = useRef({ begun: 0, busy: false });
  const { result, retry, refresh, behind } = useLoad(
    (correlationId) => loadTechnicianContext(api, correlationId, { claimable: true }),
    'technician-context',
    {
      keepOnNoAnswer: true,
      guard: () => {
        const { begun } = steps.current;
        return () => !steps.current.busy && steps.current.begun === begun;
      },
    },
  );
  useReturn(refresh);
  const onBusy = useCallback((busy: boolean) => {
    steps.current = { begun: steps.current.begun + (busy ? 1 : 0), busy };
  }, []);
  const [refused, setRefused] = useState<Refusal | undefined>(undefined);
  const noticeRef = useRef<HTMLElement>(null);
  const onRefused = useCallback(
    (refusal: Refusal) => {
      setRefused(refusal);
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
  const notice = refused === undefined ? undefined : refusalNotice(refused, result.data);
  return (
    <>
      {notice === undefined ? null : (
        <section
          className="notice"
          data-state="profile_refused"
          data-notice={notice.kind}
          data-testid="profile-refused"
          role="alert"
          tabIndex={-1}
          ref={noticeRef}
        >
          <p>{notice.text}</p>
        </section>
      )}
      {behind ? (
        <p className="notice" role="status" data-testid="profile-behind">
          We could not check for news just now. This is what Fixora said last.
        </p>
      ) : null}
      <ContextView
        context={result.data}
        onRefused={onRefused}
        onSend={onSend}
        onBusy={onBusy}
        onOwnerChanged={retry}
      />
    </>
  );
}
