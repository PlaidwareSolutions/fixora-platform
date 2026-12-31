import type { ScreenState } from './gate.js';
import { PageTitle } from './page-title.js';

/**
 * One rendering per screen state (FIX-OPSW-001 D6; Client Standard sections 21 and 22). The state
 * comes from the server's answer or the session, never from this copy. Deliberately plain: a denial
 * says that access is not granted and what to do next, and nothing about why beyond the closed
 * state (the Operations and Management App Specifications, section 10: access-denied states must not leak
 * protected data). Shared by both staff apps (FIX-SEC-005 Part 2b): each passes the sentences that
 * name it (`StaffShellProfile.copy`).
 */

/** The shared copy; the sentences that name an application come from its profile. */
const COPY: Readonly<Record<ScreenState, { readonly title: string; readonly body: string }>> = {
  loading: { title: 'Checking your access', body: 'One moment.' },
  not_available: {
    title: 'Sign-in is not available yet',
    body: 'This application is not open yet. Please come back later.',
  },
  sign_in_required: {
    title: 'Sign in to continue',
    body: 'Sign in with your work email.',
  },
  signed_out: {
    title: 'You are signed out',
    body: 'Sign in again to continue.',
  },
  session_expired: {
    title: 'Your session has ended',
    body: 'Sign in again to continue.',
  },
  provider_unavailable: {
    title: 'Sign-in is temporarily unavailable',
    body: 'We could not check your sign-in. Try again in a moment.',
  },
  forbidden: {
    title: 'You do not have access',
    body: 'Your account cannot use this application. If you should have access, contact your administrator.',
  },
  not_registered: {
    title: 'Your account is not set up for this application',
    body: 'Contact your administrator to have your account set up.',
  },
  account_restricted: {
    title: 'Your account is restricted',
    body: 'Contact your administrator for help with your account.',
  },
  second_factor_required: {
    title: 'A second sign-in step is required',
    body: 'Staff accounts need a second factor: a six-digit code from an authenticator app.',
  },
  unavailable: {
    title: 'Fixora is temporarily unavailable',
    body: 'Nothing can be done in this application until it is back. Try again in a moment.',
  },
  offline: {
    title: 'You are offline',
    body: 'This application needs a connection. Check yours and try again.',
  },
  timeout: {
    title: 'This is taking too long',
    body: 'Try again.',
  },
  rate_limited: {
    title: 'Too many attempts',
    body: 'Please wait a moment and try again.',
  },
  unexpected: {
    title: 'Something went wrong',
    body: 'Try again. If it keeps happening, contact your administrator with the reference below.',
  },
};

/** The picture of a state; the words say it, the picture only helps. */
const ICON: Readonly<Partial<Record<ScreenState, string>>> = {
  loading: 'sync',
  not_available: 'lock',
  sign_in_required: 'key',
  signed_out: 'exit',
  session_expired: 'history',
  forbidden: 'lock',
  not_registered: 'account',
  account_restricted: 'lock',
  second_factor_required: 'shield',
};

/** States whose copy points the person to an administrator; whom exactly is not decided yet. */
const CONTACT_STATES: ReadonlySet<ScreenState> = new Set([
  'forbidden',
  'not_registered',
  'account_restricted',
  'unexpected',
]);

export function StateView({
  state,
  reference,
  onRetry,
  override,
}: {
  readonly state: ScreenState;
  readonly reference?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  /** The application's own sentences for this state, over the shared ones. */
  readonly override?: { readonly title?: string; readonly body?: string } | undefined;
}) {
  const copy = { ...COPY[state], ...override };
  const loading = state === 'loading';
  return (
    <section
      className="state"
      data-state={state}
      role={loading ? 'status' : 'alert'}
      aria-live="polite"
    >
      <span className="icon-chip" data-icon={ICON[state] ?? 'alert'} aria-hidden="true" />
      <PageTitle name={copy.title} />
      <h1>{copy.title}</h1>
      <p>{copy.body}</p>
      {onRetry === undefined ? null : (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
      {CONTACT_STATES.has(state) ? (
        <p className="help">Who to contact: the Fixora administrator of your team. (Placeholder)</p>
      ) : null}
      {reference === undefined || loading ? null : (
        <p className="help">
          Support reference: <code data-testid="support-reference">{reference}</code>
        </p>
      )}
    </section>
  );
}
