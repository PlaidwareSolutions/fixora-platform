'use client';

import type { ClientState } from '@fixora/api-client';
import Link from 'next/link';
import { createContext, useContext } from 'react';

import { ROUTES } from '../lib/routes';
import { TryAgain } from './try-again';

/**
 * The shared state view (FIX-HO-001 D9; Client Standard sections 21 and 22): one rendering per
 * client state, with a retry where retrying can help and the correlation id as the support
 * reference on an unexpected failure. Copy is presentation only; the state comes from the code.
 */

export type ViewState =
  | ClientState
  | 'loading'
  | 'empty'
  | 'sign_in_unavailable'
  | 'code_expired'
  | 'code_wrong'
  | 'password_refused';

const COPY: Readonly<Record<ViewState, { readonly title: string; readonly body: string }>> = {
  loading: { title: 'Loading', body: 'One moment.' },
  empty: { title: 'Nothing here yet', body: 'There is nothing to show yet.' },
  code_expired: {
    title: 'That code or link has expired',
    body: 'Ask for a new one and try again.',
  },
  code_wrong: {
    title: 'That code is not right',
    body: 'Type the code from our newest email to you, or ask for a new one.',
  },
  // the same words for an address without an account: it never says which of the two is wrong
  password_refused: {
    title: 'We could not sign you in',
    body: 'Check your email address and your password. You can also sign in with a code we email you.',
  },
  sign_in_unavailable: { title: 'Sign-in is not available yet', body: 'Please come back later.' },
  session_expired: {
    title: 'Your session has ended',
    body: 'Sign in again to continue. What you entered on this page is kept.',
  },
  not_registered: {
    title: 'Finish setting up your account',
    body: 'A few steps are left before you can use this page.',
  },
  provider_unavailable: {
    title: 'Sign-in is temporarily unavailable',
    body: 'We could not check your sign-in. Try again in a moment.',
  },
  forbidden: { title: 'You do not have access', body: 'Your account cannot open this page.' },
  not_found: { title: 'Not found', body: 'We could not find what you asked for.' },
  account_restricted: {
    title: 'Your account is restricted',
    body: 'Contact support for help with your account.',
  },
  validation: { title: 'Something needs fixing', body: 'Check what you entered and try again.' },
  conflict: {
    title: 'This changed in the meantime',
    body: 'Someone changed this while you were working, so your change was not saved. Review the latest version and try again.',
  },
  key_reused: {
    title: 'Check before you try again',
    body: 'An earlier try may already have gone through. Open another page, come back, and check what is shown here.',
  },
  in_progress: { title: 'Still working', body: 'Your earlier request is still being processed.' },
  rate_limited: { title: 'Too many attempts', body: 'Please wait a moment and try again.' },
  unavailable: { title: 'Fixora is temporarily unavailable', body: 'Try again in a moment.' },
  offline: {
    title: 'You are offline',
    body: 'Check your connection; nothing you entered is lost.',
  },
  timeout: {
    title: 'This is taking too long',
    body: 'Try again in a moment.',
  },
  aborted: { title: 'Cancelled', body: 'The request was cancelled.' },
  unexpected: {
    title: 'Something went wrong',
    body: 'Try again. If it keeps happening, contact support.',
  },
};

/** A change may have gone through: only the very same one, sent again, is known to the server. */
const CHANGE_TIMEOUT = {
  title: 'This is taking too long',
  body: 'It may already have gone through. Try again: if you change nothing first, it counts only once.',
};

/** A change that is not allowed: the page itself is open, so it does not say that it cannot be. */
const CHANGE_NOT_ALLOWED = {
  title: 'You cannot make this change',
  body: 'Your account does not have access to do this.',
};

/** The same, when there is a reference to name. */
const UNEXPECTED_WITH_REFERENCE =
  'Try again. If it keeps happening, contact support with the reference below.';

/**
 * True under the panel that asks to sign in again (`Protected`): the panel has said that the session
 * has ended, so a part that could not be read or sent for that reason only points to it.
 */
export const SignInAsked = createContext(false);

const SIGN_IN_ABOVE = { title: 'Sign in above first', body: 'Then go on here.' };

const ICON: Readonly<Partial<Record<ViewState, string>>> = {
  loading: 'sync',
  empty: 'inbox',
  code_expired: 'link',
  code_wrong: 'key',
  password_refused: 'key',
  sign_in_unavailable: 'lock',
  session_expired: 'key',
  provider_unavailable: 'lock',
  forbidden: 'lock',
  not_found: 'search',
  account_restricted: 'lock',
};

const RETRYABLE: ReadonlySet<ViewState> = new Set([
  'session_expired',
  'code_expired',
  'provider_unavailable',
  'in_progress',
  'rate_limited',
  'unavailable',
  'offline',
  'timeout',
  'unexpected',
  'conflict',
]);

export function StateView({
  state,
  reference,
  onRetry,
  alwaysRetry = false,
  retryAfterMs,
  pageHeading,
  change = false,
}: {
  readonly state: ViewState;
  readonly reference?: string;
  readonly onRetry?: () => void;
  /** Offer the retry whatever the state (a manual retry the person chooses, never automatic). */
  readonly alwaysRetry?: boolean;
  /** The wait the server asked for, when it was too long to sit through (shown in seconds). */
  readonly retryAfterMs?: number | undefined;
  /**
   * FIX-HO-020 (plan D-2 A4): the page's own heading, for a page whose whole content is this view
   * (a refused or failed read): the page keeps one `h1` in every state and the state title stays
   * an `h2` under it.
   */
  readonly pageHeading?: string;
  /** It answers a change the person sent, not the opening of a page. */
  readonly change?: boolean;
}) {
  const signInAbove = useContext(SignInAsked) && state === 'session_expired';
  const copy = signInAbove
    ? SIGN_IN_ABOVE
    : change && state === 'forbidden'
      ? CHANGE_NOT_ALLOWED
      : change && state === 'timeout'
        ? CHANGE_TIMEOUT
        : COPY[state];
  const alert = state !== 'loading' && state !== 'empty';
  const view = (
    <section
      className="state"
      data-state={state}
      role={alert ? 'alert' : 'status'}
      aria-live="polite"
    >
      <span className="icon-chip" data-icon={ICON[state] ?? 'alert'} aria-hidden="true" />
      <h2>{copy.title}</h2>
      <p>
        {state === 'unexpected' && reference !== undefined ? UNEXPECTED_WITH_REFERENCE : copy.body}
      </p>
      {state === 'rate_limited' && retryAfterMs !== undefined ? (
        <p data-testid="retry-wait">
          Please wait about {Math.max(1, Math.ceil(retryAfterMs / 1000))} seconds before trying
          again.
        </p>
      ) : null}
      {onRetry !== undefined && !signInAbove && (alwaysRetry || RETRYABLE.has(state)) ? (
        <TryAgain inRegion onRetry={onRetry} />
      ) : null}
      {state === 'not_registered' ? (
        // the start page leads to the terms and the household, whichever is left
        <p>
          <Link href={ROUTES.home} className="button">
            Finish setting up
          </Link>
        </p>
      ) : null}
      {state !== 'loading' && reference !== undefined ? (
        <p>
          Support reference: <code data-testid="support-reference">{reference}</code>.{' '}
          <Link href={ROUTES.support}>Contact support</Link>
        </p>
      ) : null}
      {(state === 'account_restricted' || state === 'unexpected') && reference === undefined ? (
        <p>
          <Link href={ROUTES.support}>Contact support</Link>
        </p>
      ) : null}
    </section>
  );
  if (pageHeading === undefined) return view;
  return (
    <>
      <h1>{pageHeading}</h1>
      {view}
      {state === 'not_found' || state === 'forbidden' ? (
        <p>
          <Link href={ROUTES.home}>Go to the start page</Link>
        </p>
      ) : null}
    </>
  );
}
