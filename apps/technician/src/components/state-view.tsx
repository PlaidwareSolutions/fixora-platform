'use client';

import type { ClientState } from '@fixora/api-client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { ROUTES } from '../lib/routes';

/**
 * The shared state view (FIX-HO-001 D9, reused by FIX-TECH-001; Client Standard sections 21 and 22): one rendering per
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
    body: 'Your account is not set up yet. Open the invitation your company sent you to finish.',
  },
  provider_unavailable: {
    title: 'Sign-in is temporarily unavailable',
    body: 'We could not check your sign-in. Try again in a moment.',
  },
  forbidden: { title: 'You do not have access', body: 'Your account cannot open this page.' },
  not_found: { title: 'Not found', body: 'We could not find what you asked for.' },
  account_restricted: {
    title: 'Your account is restricted',
    body: 'Ask Fixora support for help with your account.',
  },
  validation: { title: 'Something needs fixing', body: 'Check what you entered and try again.' },
  conflict: {
    title: 'This changed in the meantime',
    body: 'Someone changed this while you were working, so your change was not saved. Review the latest version and try again.',
  },
  key_reused: { title: 'Something went wrong', body: 'Please reload the page and try again.' },
  in_progress: { title: 'Still working', body: 'Your earlier request is still being processed.' },
  rate_limited: { title: 'Too many attempts', body: 'Please wait a moment and try again.' },
  unavailable: { title: 'Fixora is temporarily unavailable', body: 'Try again in a moment.' },
  offline: {
    title: 'You are offline',
    body: 'Check your connection; nothing you entered is lost.',
  },
  timeout: {
    title: 'This is taking too long',
    body: 'Try again; your request will not be duplicated.',
  },
  aborted: { title: 'Cancelled', body: 'The request was cancelled.' },
  unexpected: {
    title: 'Something went wrong',
    body: 'Try again. If it keeps happening, contact support with the reference below.',
  },
};

/** The picture above the words; it repeats them and is never announced. */
const ICON: Readonly<Partial<Record<ViewState, string>>> = {
  loading: 'sync',
  empty: 'inbox',
  session_expired: 'key',
  code_expired: 'key',
  sign_in_unavailable: 'key',
  not_registered: 'account',
  forbidden: 'lock',
  account_restricted: 'lock',
  not_found: 'search',
  rate_limited: 'history',
  in_progress: 'history',
  timeout: 'history',
};

/** Nothing to try again here: the way on is another page. */
const DEAD_END: ReadonlySet<ViewState> = new Set(['forbidden', 'not_found']);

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
}: {
  readonly state: ViewState;
  readonly reference?: string;
  readonly onRetry?: () => void;
  /** Offer the retry whatever the state (a manual retry the person chooses, never automatic). */
  readonly alwaysRetry?: boolean;
  /** The wait the server asked for, when it was too long to sit through (shown in seconds). */
  readonly retryAfterMs?: number | undefined;
}) {
  const copy = COPY[state];
  const path = usePathname();
  const alert = state !== 'loading' && state !== 'empty';
  return (
    <section
      className="state"
      data-state={state}
      data-icon={ICON[state] ?? 'alert'}
      role={alert ? 'alert' : 'status'}
      aria-live="polite"
    >
      <h2>{copy.title}</h2>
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
      {DEAD_END.has(state) && path !== ROUTES.home ? (
        <p>
          <Link href={ROUTES.home}>Go to the start page</Link>
        </p>
      ) : null}
      {state !== 'loading' && reference !== undefined ? (
        <p className="help">
          Support reference: <code data-testid="support-reference">{reference}</code>
        </p>
      ) : null}
    </section>
  );
}
