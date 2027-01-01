'use client';

import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

import { deviceActionIntentStore } from '../lib/action-intents';
import { useServices } from '../lib/app-context';
import {
  type TechnicianContext,
  type TechnicianProfile,
  loadTechnicianContext,
} from '../lib/context';
import { type ProfileAction, awaitsSubmit, dropFinishedSteps } from '../lib/profile-onboarding';
import type { AccountRefusal } from '../lib/refusal';
import { ROUTES } from '../lib/routes';
import { ONBOARDING_PATH, copyFor, pathIndex, stepName } from '../lib/status-copy';
import { useKeepFocus } from '../lib/use-keep-focus';
import { type Since, useLoad, useReturn } from '../lib/use-load';
import { CredentialStatusPanel } from './credentials';
import { ProfileOnboarding } from './profile-onboarding';
import { useSendNotice } from './send-notice';
import { StateView } from './state-view';
import { Tile } from './tile';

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
  const last = ONBOARDING_PATH.length - 1;
  return (
    <article
      className="profile"
      aria-labelledby={`profile-${technician.id}`}
      data-card={technician.id}
      tabIndex={-1}
    >
      <div className="card-head">
        <span className="icon-chip" data-icon="building" aria-hidden="true" />
        <h2 id={`profile-${technician.id}`}>{contractorName ?? 'Your contractor company'}</h2>
        <span
          className="badge"
          data-tone={copy.tone}
          data-status={technician.status}
          data-testid="technician-status"
        >
          {copy.heading}
        </span>
      </div>
      {contractorName === undefined ? (
        <p className="notice">The company name is not available right now.</p>
      ) : null}
      <p data-testid="technician-status-meaning">{copy.meaning}</p>
      {copy.next === undefined ? null : (
        <dl className="facts">
          <div className="fact" data-icon="flag">
            <dt>What you do next</dt>
            <dd data-testid="technician-status-next">{copy.next}</dd>
          </div>
        </dl>
      )}
      {work}
      {index >= 0 ? (
        <>
          {index === last ? null : (
            <div className="progress" aria-hidden="true">
              {ONBOARDING_PATH.map((step, position) => (
                <span key={step} data-done={position <= index} />
              ))}
            </div>
          )}
          <details className="more" open={index < last}>
            <summary>
              <span id={`steps-${technician.id}`}>Your steps with Fixora</span>: step {index + 1} of{' '}
              {last + 1}
            </summary>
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
          </details>
        </>
      ) : null}
      <dl className="facts">
        <div className="fact" data-icon="tools">
          <dt>Service profile</dt>
          <dd data-testid="service-profile">
            {technician.service_profile_approved ? 'Approved' : 'Not approved yet'}
          </dd>
        </div>
        <div className="fact" data-icon="badge">
          <dt>Reference for support</dt>
          <dd>
            <code data-testid="technician-reference">{shortReference(technician.id)}</code>
          </dd>
        </div>
        {/* only a status this app has no words for: its code is needed when asking for help */}
        {copy === copyFor('') ? (
          <div className="fact" data-icon="alert">
            <dt>Status code</dt>
            <dd>
              <code data-testid="technician-status-code">{technician.status}</code>
            </dd>
          </div>
        ) : null}
      </dl>
    </article>
  );
}

/**
 * Ways on from the start page. On a phone the bottom bar holds five sections, so the other four are
 * rows here and leave the header (their menu entries are hidden there); on a wider window the menu
 * holds them all and these are the everyday tasks instead.
 */
function Shortcuts() {
  return (
    <section aria-labelledby="shortcuts">
      <h2 id="shortcuts">Where to next</h2>
      <div className="grid phone-only">
        <Tile
          href={ROUTES.availability}
          icon="history"
          title="Availability"
          note="The times you want to work"
        />
        <Tile
          href={ROUTES.credentials}
          icon="badge"
          title="Credentials"
          note="What Fixora has on file for you"
        />
        <Tile
          href={ROUTES.earnings}
          icon="wallet"
          title="Earnings"
          note="Where each payout stands"
        />
        <Tile
          href={ROUTES.sync}
          icon="sync"
          title="Sync"
          note="What this device has not had confirmed"
        />
      </div>
      <div className="grid not-phone">
        <Tile
          href={ROUTES.offers}
          icon="inbox"
          title="See open requests"
          note="Accept one before it closes"
        />
        <Tile
          href={ROUTES.calendar}
          icon="calendar"
          title="Open your calendar"
          note="Your booked visits, day by day"
        />
        <Tile
          href={ROUTES.availability}
          icon="history"
          title="Set the times you want to work"
          note="What Fixora holds for you now"
        />
        <Tile
          href={ROUTES.earnings}
          icon="wallet"
          title="See your payouts"
          note="Where each completed job stands"
        />
      </div>
    </section>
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

/** What a read on the way back changed, in a sentence for the live region; empty when nothing did. */
export function newsOf(
  now: TechnicianContext,
  since: Since<TechnicianContext> | undefined,
): string {
  const before = since?.data;
  if (since === undefined || (before !== undefined && before.userId !== now.userId)) return '';
  const profilesOf = (context: TechnicianContext | undefined) =>
    context?.kind === 'profiles' ? context.profiles : [];
  const news =
    before === undefined
      ? []
      : profilesOf(now).flatMap(({ technician, contractorName }) => {
          const earlier = profilesOf(before).find((p) => p.technician.id === technician.id);
          if (earlier?.technician.status === technician.status) return [];
          const copy = copyFor(technician.status);
          return `${contractorName ?? 'Your company'}: your status is now “${copy.heading}”. ${copy.meaning}`;
        });
  if (news.length > 0) return news.join(' ');
  return since.failed ? 'Your profile is shown again.' : '';
}

/**
 * The company's name comes from a read of its own. Where only that one fails, the name the page knew
 * stays. `known` holds the names by person and company, for as long as the page is open: what one person
 * was shown is never shown to the next.
 */
export function withKnownNames(
  context: TechnicianContext,
  known: Map<string, string>,
): TechnicianContext {
  const named = (contractorId: string, name: string | undefined): string | undefined => {
    const key = `${context.userId ?? ''} ${contractorId}`;
    if (name !== undefined) known.set(key, name);
    return name ?? known.get(key);
  };
  const claimable = context.claimable?.map((entry) => ({
    ...entry,
    contractorName: named(entry.contractorId, entry.contractorName),
  }));
  const rest = claimable === undefined ? {} : { claimable };
  if (context.kind === 'none') return { ...context, ...rest };
  return {
    ...context,
    ...rest,
    profiles: context.profiles.map((profile) => ({
      ...profile,
      contractorName: named(profile.technician.contractor_id, profile.contractorName),
    })),
  };
}

const NO_PROFILE = (
  <section
    className="state"
    data-state="no_technician_profile"
    data-icon="account"
    aria-labelledby="no-profile"
  >
    <h2 id="no-profile">No technician profile</h2>
    <p>
      You are signed in, but there is no technician profile for your account. If your company
      invited you, ask them to check the invitation. Nothing is wrong with your sign-in.
    </p>
  </section>
);

/** The card of a record the person's own read returned: credential state before travel included. */
const cardOf =
  (contractorName: string | undefined, onRefused?: (refusal: AccountRefusal) => void) =>
  (technician: TechnicianProfile['technician']) => (
    <ProfileCard
      profile={{ technician, contractorName }}
      work={
        <CredentialStatusPanel
          technicianId={technician.id}
          contractorName={contractorName}
          full={false}
          onRefused={onRefused}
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
  onSentElsewhere,
  onAccountRefused,
}: {
  readonly context: TechnicianContext;
  /** A start or submit the server refused as a conflict: the screen reads the state again once. */
  readonly onRefused?: (refusal: Refusal) => void;
  readonly onSend?: () => void;
  readonly onBusy?: (busy: boolean) => void;
  /** Review MINOR-1: the server names another person at a send: the context is read again. */
  readonly onOwnerChanged?: () => void;
  /** Another tab answered or forgot a step this tab was about to send. */
  readonly onSentElsewhere?: () => void;
  /** A step heard that the account is refused: no company of the person is shown any more. */
  readonly onAccountRefused?: (refusal: AccountRefusal) => void;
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
    ...(onSentElsewhere === undefined ? {} : { onSentElsewhere }),
    ...(onAccountRefused === undefined ? {} : { onAccountRefused }),
  });
  const claimable = (context.claimable ?? []).map((entry) => (
    <ProfileOnboarding
      key={entry.slot.id}
      initial={{ kind: 'start', slot: entry.slot }}
      contractorName={entry.contractorName}
      {...flowProps(entry.contractorId)}
      cardFor={cardOf(entry.contractorName, onAccountRefused)}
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
            cardFor={cardOf(profile.contractorName, onAccountRefused)}
          />
        ) : (
          <Fragment key={profile.technician.id}>
            {cardOf(profile.contractorName, onAccountRefused)(profile.technician)}
          </Fragment>
        ),
      )}
      {claimable}
    </>
  );
}

const BEHIND_TEXT = 'We could not check for news just now. This is what Fixora said last.';

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/**
 * The technician's own context, read from the server through the self-scoped operations, with the
 * start and submit of the profile where the server offers them (FIX-VS-003 section 7.5).
 */
export function TechnicianContextScreen() {
  const { api, reporter } = useServices();
  // a step sent while the page is read again wins over what that read says
  const steps = useRef({ begun: 0, busy: false });
  const names = useRef(new Map<string, string>());
  const box = useRef<HTMLDivElement>(null);
  useKeepFocus(box);
  const { result, retry, refresh, behind, since } = useLoad(
    async (correlationId) => {
      const answer = await loadTechnicianContext(api, correlationId, { claimable: true });
      return answer.ok ? { ...answer, data: withKnownNames(answer.data, names.current) } : answer;
    },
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
  /** A panel heard that the account is refused: no company of the person is shown any more. */
  const [accountRefused, setAccountRefused] = useState<AccountRefusal>();
  const noticeRef = useRef<HTMLElement>(null);
  const onRefused = useCallback(
    (refusal: Refusal) => {
      setRefused(refusal);
      retry(); // read the state again, once
    },
    [retry],
  );
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  const onSend = useCallback(() => {
    setRefused(undefined);
    clearNotice();
  }, [clearNotice]);
  const onSentElsewhere = useCallback(() => {
    say('elsewhere');
  }, [say]);
  const viewed = result.phase === 'success';
  // a step whose answer was lost and that Fixora now shows as done leaves nothing to check
  const fresh = result.phase === 'success' ? result.data : undefined;
  useEffect(() => {
    if (fresh === undefined) return;
    const store = deviceActionIntentStore();
    // Fixora just named the person: a step somebody else left before this page was opened goes
    store.claim(fresh.userId);
    if (fresh.kind !== 'profiles') return;
    dropFinishedSteps(
      store,
      fresh.userId,
      fresh.profiles.map((profile) => profile.technician),
    );
  }, [fresh]);
  useEffect(() => {
    if (viewed)
      reporter.report({ kind: 'funnel', name: 'technician_context_viewed', route: '/home' });
  }, [viewed, reporter]);
  useEffect(() => {
    if (viewed && refused !== undefined) noticeRef.current?.focus();
  }, [viewed, refused]);
  const notice =
    refused === undefined || result.phase !== 'success'
      ? undefined
      : refusalNotice(refused, result.data);
  const said =
    accountRefused !== undefined
      ? ''
      : behind
        ? BEHIND_TEXT
        : result.phase === 'success' && notice === undefined
          ? newsOf(result.data, since)
          : '';
  const body = (): ReactNode => {
    if (result.phase === 'loading') return <StateView state="loading" />;
    if (result.phase === 'error') {
      return (
        <StateView
          state={result.state}
          reference={result.failure.correlationId}
          onRetry={retry}
          alwaysRetry
        />
      );
    }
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
          <p className="notice" data-testid="profile-behind">
            {BEHIND_TEXT}
          </p>
        ) : null}
        <ContextView
          context={result.data}
          onRefused={onRefused}
          onSend={onSend}
          onBusy={onBusy}
          onOwnerChanged={retry}
          onSentElsewhere={onSentElsewhere}
          onAccountRefused={setAccountRefused}
        />
      </>
    );
  };
  return (
    <div ref={box} tabIndex={-1}>
      {sendNotice}
      {/* always present, so that what a return to the page brings is said; an error is an alert itself */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="profile-news"
        style={VISUALLY_HIDDEN}
      >
        {said}
      </div>
      {accountRefused === undefined ? (
        body()
      ) : (
        <StateView
          state={accountRefused.state}
          reference={accountRefused.reference}
          onRetry={() => {
            setAccountRefused(undefined);
            retry();
          }}
          alwaysRetry
        />
      )}
      {/* on a phone these rows are the only way to four sections, so no state of the read hides them */}
      <Shortcuts />
    </div>
  );
}
