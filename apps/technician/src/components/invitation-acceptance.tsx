'use client';

import type { ClientState, CommandOutcome, Intent } from '@fixora/api-client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices, useSessionStatus } from '../lib/app-context';
import { runBound } from '../lib/owner';
import {
  ACCEPT_PATH,
  type LinkReading,
  type Settled,
  acceptBody,
  needsRegistration,
  settle,
  stepOf,
  clearFragment,
  readFragment,
} from '../lib/invitation';
import { ROUTES } from '../lib/routes';
import { SignInMethods } from './sign-in-methods';
import { StateView } from './state-view';

/**
 * The organization invitation acceptance screen (Invitation acceptance D1 to D6).
 *
 * - The secret is read from the URL fragment once, the fragment is removed from the address bar at
 *   once, and the secret lives in this component's memory only (a ref): no storage, no query string,
 *   no history state, no report. A reload therefore drops it, and the screen says to open the link
 *   again (D2).
 * - A signed-out invitee signs in on this same page (the email code never leaves the page), so the
 *   secret survives the sign-in without touching storage (D3).
 * - Accepting is one deliberate click, one intent (one idempotency key) per secret: a retry after an
 *   outage replays rather than repeats (D4). The outcome is the server's; the screen never decides
 *   who may join (D5).
 */
export function InvitationAcceptance() {
  const { api, session, reporter } = useServices();
  const status = useSessionStatus();
  const secret = useRef<string | undefined>(undefined);
  const intent = useRef<Intent | undefined>(undefined);
  const registration = useRef<Intent | undefined>(undefined);
  const taken = useRef(false);
  const [link, setLink] = useState<LinkReading['kind'] | undefined>(undefined);
  const [accepting, setAccepting] = useState(false);
  const [settled, setSettled] = useState<Settled | undefined>(undefined);
  const [retryState, setRetryState] = useState<
    { readonly state: ClientState; readonly reference: string } | undefined
  >(undefined);

  // the link is read once after mount (the server render has no fragment); a strict-mode re-run
  // finds the fragment already removed, so the first reading is kept in the ref
  useEffect(() => {
    if (!taken.current) {
      taken.current = true;
      const { hash, pathname, search } = window.location;
      const reading = readFragment(hash);
      // The framework patches history.replaceState in a parent effect, which runs after this one.
      // Clearing the address in the next task goes through that patch, so the router's own copy of
      // the URL loses the fragment too (otherwise a later router refresh restores the secret).
      setTimeout(() => {
        clearFragment({ hash, pathname, search }, window.history);
      }, 0);
      secret.current = reading.kind === 'token' ? reading.token : undefined;
      setLink(reading.kind);
    } else {
      setLink((current) => current ?? 'absent');
    }
  }, []);

  // signing out drops the secret: the next person on this tab must open their own link
  useEffect(
    () =>
      session.onSignOut(() => {
        secret.current = undefined;
        intent.current = undefined;
        registration.current = undefined;
        setLink('absent');
        setSettled(undefined);
        setRetryState(undefined);
      }),
    [session],
  );

  const accept = useCallback(() => {
    const token = secret.current;
    if (token === undefined || accepting) return;
    setAccepting(true);
    setRetryState(undefined);
    // G-CMD-RETRY-PERSON-1: ONE binding per tap (this page is outside `Protected`, so it is not
    // remounted by a person change): every call of the acceptance, the registration and the repeat
    // go through it; a stale binding sends nothing more
    const bound = session.bind();
    /** An intent kept for the next try; one of an `aborted` run is dropped (plan section 0.3). */
    const kept = (outcome: CommandOutcome<unknown>): Intent | undefined =>
      !outcome.ok && outcome.state === 'aborted' ? undefined : outcome.intent;
    const callAccept = () =>
      runBound(
        bound,
        (next) =>
          api.call('acceptOrganizationInvitation', {
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
            body: acceptBody(token),
          }),
        intent.current === undefined ? {} : { intent: intent.current },
      ).then((outcome) => {
        // one intent per secret, kept across retries (D4); never written back for another person
        if (bound.current()) intent.current = kept(outcome);
        return outcome;
      });
    // A signed-in person with no Fixora account yet is registered here, once (its own intent, no
    // body), and the same acceptance is then repeated with the secret still in memory (D6). The
    // server decides both; a refused registration is shown as its state and the secret is kept.
    const attempt = async () => {
      // The key is deliberately reused by the second `callAccept` below: the refusal for an
      // unregistered actor happens before any idempotency record is written (errors are never
      // stored), so the same key is still unused. Pinned by the API integration test
      // "FIX-CON-004 G-4" in apps/api (organization.integration.test.ts).
      const first = await callAccept();
      if (!needsRegistration(first)) return first;
      // a stale binding answers `aborted` here without a request (runBound)
      const registered = await runBound(
        bound,
        (next) =>
          api.call('registerUser', {
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
        registration.current === undefined ? {} : { intent: registration.current },
      );
      if (bound.current()) registration.current = kept(registered);
      if (!registered.ok) return registered;
      // review minor 1: once the binding is stale nothing is reported (the report would be B's)
      if (!bound.current()) return registered;
      reporter.report({ kind: 'funnel', name: 'invitation_registered', route: ACCEPT_PATH });
      // same intent (same idempotency key) as the first attempt, on purpose: see above
      return callAccept();
    };
    void attempt().then((outcome) => {
      setAccepting(false);
      // G-CMD-RETRY-PERSON-1: the person may have changed during the tap: the page stays as its
      // sign-out cleanup left it; nothing is reported, kept or shown
      if (!bound.current()) return;
      const result = settle(outcome);
      if (result === 'retry') {
        const failed = !outcome.ok ? outcome : undefined;
        if (failed !== undefined) {
          reporter.report({
            kind: 'error',
            name: 'invitation_accept_failed',
            route: ACCEPT_PATH,
            state: failed.state,
            correlationId: failed.failure.correlationId,
          });
          setRetryState({ state: failed.state, reference: failed.failure.correlationId });
        }
        return;
      }
      reporter.report({
        kind: 'funnel',
        name: result === 'joined' ? 'invitation_accepted' : 'invitation_not_accepted',
        route: ACCEPT_PATH,
      });
      secret.current = undefined; // the secret is spent or useless: forget it
      setSettled(result);
    });
  }, [accepting, api, reporter, session]);

  const step = stepOf(link, status, accepting, settled);
  return (
    <>
      <h1>Join your company</h1>
      <Body
        step={step}
        onAccept={accept}
        retry={retryState}
        expired={status === 'session_expired'}
        email={session.accountEmail()}
      />
    </>
  );
}

function Body({
  step,
  onAccept,
  retry,
  expired,
  email,
}: {
  readonly expired: boolean;
  readonly email: string | undefined;
  readonly step: ReturnType<typeof stepOf>;
  readonly onAccept: () => void;
  readonly retry: { readonly state: ClientState; readonly reference: string } | undefined;
}) {
  switch (step) {
    case 'loading':
      return <StateView state="loading" />;
    case 'no_link':
      return (
        <section
          className="state"
          data-state="invitation_no_link"
          data-icon="message"
          aria-labelledby="inv-h"
        >
          <h2 id="inv-h">Open your invitation link</h2>
          <p>
            This page works from the link your company sent you. Open that link again from the
            message it came in. Reloading this page, or signing out here, clears your invitation
            from the page on purpose, so the link has to be opened again.
          </p>
        </section>
      );
    case 'malformed_link':
      return (
        <section
          className="state"
          data-state="invitation_malformed"
          data-icon="link"
          aria-labelledby="inv-h"
        >
          <h2 id="inv-h">That link looks incomplete</h2>
          <p>
            The link may have been cut short when it was copied. Ask your company to send the whole
            link again, or a new one.
          </p>
        </section>
      );
    case 'sign_in':
      return (
        <section
          className="state"
          data-state="invitation_sign_in"
          data-icon="key"
          aria-labelledby="inv-h"
        >
          <h2 id="inv-h">Sign in to accept</h2>
          <p>
            Sign in with your own email address. Stay on this page: your invitation is kept here
            while you sign in, and you will be asked to confirm joining. If you leave or reload this
            page, go back to your company’s message and open the link again.
          </p>
          <p>
            We email you a one-time code to sign in. If you do not have a Fixora account yet,
            signing in with the code and accepting creates it.
          </p>
          <SignInMethods idPrefix="invite" />
        </section>
      );
    case 'ready':
    case 'accepting':
      return (
        <section
          className="state"
          data-state="invitation_ready"
          data-icon="team"
          aria-labelledby="inv-h"
        >
          <h2 id="inv-h">Join your company on Fixora</h2>
          {expired ? (
            <>
              <p role="alert">
                Your session has ended. Sign in again here to continue: your invitation is kept on
                this page while you sign in, and you will be asked to confirm joining.
              </p>
              <SignInMethods idPrefix="invite-reauth" />
            </>
          ) : (
            <>
              <p>
                {email === undefined ? 'You are signed in.' : `You are signed in as ${email}.`}{' '}
                Accepting adds you to the company that invited you, and creates your Fixora account
                first if you do not have one yet. Your company controls your onboarding from there.
              </p>
              <p>
                Not you? Sign out first. Signing out discards this invitation link, so you would go
                back to your company’s message and open the link again.
              </p>
            </>
          )}
          {retry === undefined ||
          (retry.state === 'session_expired' && !expired) ? null : retry.state === 'key_reused' ? (
            <section className="state" data-state="key_reused" data-icon="alert" role="alert">
              <h3>Something went wrong</h3>
              <p>
                This invitation is already being processed. If it does not complete, go back to your
                company’s message and open the link again.
              </p>
            </section>
          ) : expired ? null : (
            <StateView state={retry.state} reference={retry.reference} />
          )}
          {expired ? null : (
            <button type="button" onClick={onAccept} disabled={step === 'accepting'}>
              {step === 'accepting' ? 'Accepting...' : 'Accept invitation'}
            </button>
          )}
        </section>
      );
    case 'joined':
      return (
        <section
          className="state"
          data-state="invitation_joined"
          data-icon="check"
          role="status"
          aria-labelledby="inv-h"
        >
          <h2 id="inv-h">You have joined</h2>
          <p>You are now part of the company that invited you.</p>
          <p>
            <Link href={ROUTES.home}>Open my technician profile</Link>
          </p>
        </section>
      );
    case 'already_member':
      return (
        <section
          className="state"
          data-state="invitation_already_member"
          data-icon="check"
          role="status"
          aria-labelledby="inv-h"
        >
          <h2 id="inv-h">You are already part of this company</h2>
          <p>Nothing more to do here.</p>
          <p>
            <Link href={ROUTES.home}>Open my technician profile</Link>
          </p>
        </section>
      );
    case 'not_valid':
      return (
        <section
          className="state"
          data-state="invitation_not_valid"
          data-icon="alert"
          role="alert"
          aria-labelledby="inv-h"
        >
          <h2 id="inv-h">This invitation cannot be used</h2>
          <p>
            The link may have expired, been used already, or been cancelled. If you have already
            joined, your profile is below. Otherwise ask your company to send a new invitation.
          </p>
          <p>
            <Link href={ROUTES.home}>Open my technician profile</Link>
          </p>
        </section>
      );
  }
}
