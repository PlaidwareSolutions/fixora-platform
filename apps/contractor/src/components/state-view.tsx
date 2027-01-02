'use client';

import type { ClientState } from '@fixora/api-client';
import Link from 'next/link';

import { ROUTES } from '../lib/routes';

/**
 * The shared state view (FIX-CON-001 D-1; Client Standard sections 21 and 22): one rendering per
 * client state, with a retry where retrying can help and the correlation id as the support
 * reference on an unexpected failure. Copy is presentation only; the state comes from the code.
 */

export type ViewState = ClientState | 'loading' | 'empty' | 'sign_in_unavailable' | 'code_expired';

const COPY: Readonly<Record<ViewState, { readonly title: string; readonly body: string }>> = {
  loading: { title: 'Loading', body: 'One moment.' },
  empty: { title: 'Nothing here yet', body: 'There is nothing to show yet.' },
  code_expired: {
    title: 'That code or link has expired',
    body: 'Ask for a new one and try again.',
  },
  sign_in_unavailable: { title: 'Sign-in is not available yet', body: 'Please come back later.' },
  session_expired: {
    title: 'Your session has ended',
    body: 'Sign in again to continue. What you entered on this page is kept.',
  },
  not_registered: {
    title: 'Finish setting up your account',
    body: 'Your account is not set up yet.',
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
    body: 'Try again. If it keeps happening, contact support with the reference below.',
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

/** The picture of each state; anything not listed is an ordinary problem. */
const PICTURE: Readonly<Partial<Record<ViewState, string>>> = {
  loading: 'sync',
  empty: 'inbox',
  forbidden: 'lock',
  account_restricted: 'lock',
  session_expired: 'lock',
  not_found: 'search',
  conflict: 'history',
  rate_limited: 'history',
  in_progress: 'history',
  timeout: 'history',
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
  headingLevel = 2,
  change = false,
  words,
}: {
  readonly state: ViewState;
  readonly reference?: string;
  readonly onRetry?: () => void;
  /** Offer the retry whatever the state (a manual retry the person chooses, never automatic). */
  readonly alwaysRetry?: boolean;
  /** The wait the server asked for, when it was too long to sit through (shown in seconds). */
  readonly retryAfterMs?: number | undefined;
  /** 1 where the state is the whole page, so the page still has its one main heading. */
  readonly headingLevel?: 1 | 2;
  /** It answers a change the person sent, not the opening of a page. */
  readonly change?: boolean;
  /** Words that name the thing on this page, where the general ones would say too little. */
  readonly words?: { readonly title: string; readonly body: string } | undefined;
}) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  const copy =
    words ??
    (change && state === 'forbidden'
      ? CHANGE_NOT_ALLOWED
      : change && state === 'timeout'
        ? CHANGE_TIMEOUT
        : COPY[state]);
  const alert = state !== 'loading' && state !== 'empty';
  return (
    <section
      className="state"
      data-state={state}
      role={alert ? 'alert' : 'status'}
      aria-live="polite"
    >
      <span className="icon-chip" data-icon={PICTURE[state] ?? 'alert'} aria-hidden="true" />
      <Heading>{copy.title}</Heading>
      <p>{copy.body}</p>
      {state === 'rate_limited' && retryAfterMs !== undefined ? (
        <p data-testid="retry-wait">
          Please wait about {Math.max(1, Math.ceil(retryAfterMs / 1000))} seconds before trying
          again.
        </p>
      ) : null}
      {onRetry !== undefined && (alwaysRetry || RETRYABLE.has(state)) ? (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      ) : null}
      {state !== 'loading' && reference !== undefined ? (
        <p className="help">
          Support reference: <code data-testid="support-reference">{reference}</code>. Quote it when
          you <Link href={ROUTES.support}>contact Fixora support</Link>.
        </p>
      ) : null}
    </section>
  );
}
