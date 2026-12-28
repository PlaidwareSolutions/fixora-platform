'use client';

import type {
  ApiResult,
  CommandOutcome,
  OrganizationInvitationResponse,
  TechnicianResponse,
} from '@fixora/api-client';
import { useReducer, useState } from 'react';

import { useServices } from '../lib/app-context';
import {
  INITIAL_INVITE,
  type Failure,
  INVITE_ROLE_KEYS,
  type InvitationFacts,
  type InviteView,
  inviteReducer,
  invitedEmailValid,
  linkOrigin,
  splitInvitation,
} from '../lib/invitation';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { minuteText } from '../lib/dates';
import { useCommand } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { PageHead, RefusedPage } from './page';
import { StateView } from './state-view';

/**
 * Invite a technician (FIX-CON-004; OD-W3-14 option A). Two server calls in order: the technician
 * slot (`inviteTechnician`, status `INVITED`) and the organization invitation
 * (`inviteToOrganization`). The administrator copies the one-time link and sends it themselves.
 *
 * The link is held in one reducer state of this screen and nowhere else: it is removed from the
 * answer before the command hook stores the outcome, it is not written to the URL, to any browser
 * storage, to a report or to the console, and "Done", leaving the page or a reload loses it. A
 * replay of the creating request cannot show it again, and says so.
 */

/** Before anything is created: what the link is, and the warning not to send it yet. */
export function CreatePanel({
  working,
  email,
  onEmail,
  onCreate,
}: {
  readonly working: boolean;
  readonly email: string;
  readonly onEmail: (email: string) => void;
  readonly onCreate: () => void;
}) {
  const wrong = email !== '' && !invitedEmailValid(email);
  return (
    <form
      className="card narrow"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!working && invitedEmailValid(email)) onCreate();
      }}
    >
      <h2>A link you share yourself</h2>
      <p>Fixora does not email the link.</p>
      <label htmlFor="invited-email">The technician’s email address</label>
      <input
        id="invited-email"
        type="email"
        autoComplete="off"
        value={email}
        disabled={working}
        aria-describedby={wrong ? 'invited-email-problem invited-email-help' : 'invited-email-help'}
        aria-invalid={wrong}
        onChange={(event) => {
          onEmail(event.target.value);
        }}
      />
      {wrong ? (
        <p className="problem" id="invited-email-problem">
          Enter one complete email address.
        </p>
      ) : null}
      <p className="help" id="invited-email-help">
        Only a person who signs in with this address can use the link.
      </p>
      <p className="caution" data-testid="do-not-send-yet">
        Technician sign-in is not open in the live environments yet, so do not send this link to
        anyone yet.
      </p>
      <p className="actions">
        <button type="submit" disabled={working || !invitedEmailValid(email)}>
          Create invitation
        </button>
      </p>
      <p role="note" data-testid="older-invitations">
        Did you invite someone before this page asked for an email address? That link no longer
        works. Create a new invitation for them here.
      </p>
    </form>
  );
}

/** The link panel (props in, markup out). The link field is read-only and selectable. */
export function LinkPanel({
  link,
  email,
  expiresAt,
  copied,
  copyFailed,
  onCopy,
  onDone,
}: {
  readonly link: string;
  readonly email: string;
  readonly expiresAt: string;
  readonly copied: boolean;
  readonly copyFailed: boolean;
  readonly onCopy: () => void;
  readonly onDone: () => void;
}) {
  return (
    <section
      className="card narrow"
      aria-labelledby="link-heading"
      data-testid="invitation-link-panel"
    >
      <h2 id="link-heading">Your one-time invitation link</h2>
      <p className="caution" role="alert" data-testid="acceptance-unavailable">
        Technician sign-in is not open in the live environments yet, so do not send this link to
        anyone yet.
      </p>
      <p role="note">
        This link is shown <strong>only once</strong>. Copy it now and send it yourself. It works
        for one person, who signs in as <strong>{email}</strong>, until it expires on{' '}
        {minuteText(Date.parse(expiresAt))}. If the address is wrong, create a new invitation.
      </p>
      <label htmlFor="invitation-link">Invitation link</label>
      <div className="copy-field">
        <input
          id="invitation-link"
          type="text"
          readOnly
          value={link}
          data-testid="invitation-link"
          onFocus={(event) => {
            event.currentTarget.select();
          }}
        />
        <button type="button" onClick={onCopy}>
          Copy link
        </button>
      </div>
      {copied ? (
        <p className="help" role="status">
          Copied.
        </p>
      ) : null}
      {copyFailed ? (
        <p className="help" role="status">
          Copying was not possible here: select the link and copy it.
        </p>
      ) : null}
      <p className="actions">
        <button type="button" className="secondary" onClick={onDone}>
          Done, I have copied the link
        </button>
      </p>
    </section>
  );
}

/** The panel for an invitation whose link cannot be shown again. */
export function LinkLostPanel({
  pending,
  onRecreate,
}: {
  readonly pending: boolean;
  readonly onRecreate: () => void;
}) {
  return (
    <section
      className="state"
      aria-labelledby="lost-heading"
      data-testid="invitation-link-lost"
      role="alert"
    >
      <span className="icon-chip" data-icon="link" aria-hidden="true" />
      <h2 id="lost-heading">The link cannot be shown again</h2>
      <p>
        The invitation was created, but its link is shown only once and this screen did not receive
        it. Cancel that invitation and create a new link.
      </p>
      <button type="button" disabled={pending} onClick={onRecreate}>
        Cancel it and create a new link
      </button>
    </section>
  );
}

function FailureView({
  failure,
  onRetry,
}: {
  readonly failure: Failure;
  readonly onRetry: () => void;
}) {
  return (
    <>
      <StateView
        state={failure.state}
        {...(failure.reference === undefined ? {} : { reference: failure.reference })}
        onRetry={onRetry}
      />
      {failure.step === 'invite' ? (
        <p className="help">
          The technician slot is already created; trying again does not create another.
        </p>
      ) : null}
    </>
  );
}

function stateOf(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): Failure['state'] {
  return outcome.state;
}

function referenceOf(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): string {
  return outcome.failure.correlationId;
}

function InviteBody({ organizationId }: { readonly organizationId: string }) {
  const { api, reporter, settings } = useServices();
  const [state, dispatch] = useReducer(inviteReducer, INITIAL_INVITE);
  // in memory only, like the link: never in the address bar, storage or a report
  const [email, setEmail] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const slot = useCommand<TechnicianResponse>();
  const invite = useCommand<InvitationFacts>();
  const revoke = useCommand<OrganizationInvitationResponse>();
  const view: InviteView = state.view;

  /** Call 2: the invitation. The link leaves the answer here, before the hook can keep it. */
  async function createInvitation(): Promise<void> {
    let link: string | undefined;
    const outcome = await invite.submit(async (intent) => {
      const answer: ApiResult<OrganizationInvitationResponse> = await api.call(
        'inviteToOrganization',
        {
          params: { organizationId },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
          body: { role_keys: INVITE_ROLE_KEYS, invited_email: email.trim() },
        },
      );
      if (!answer.ok) return answer;
      const split = splitInvitation(
        answer,
        linkOrigin(settings.technicianAppOrigin, window.location.origin),
      );
      link = split.link;
      return split.answer;
    });
    if (!outcome.ok) {
      dispatch({
        type: 'failed',
        failure: { step: 'invite', state: stateOf(outcome), reference: referenceOf(outcome) },
      });
      return;
    }
    dispatch({
      type: 'invited',
      invitationId: outcome.data.organization_invitation_id,
      expiresAt: outcome.data.expires_at,
      link,
    });
    reporter.report({
      kind: 'funnel',
      name: 'technician_invited',
      route: ROUTES.technicianInvite,
    });
  }

  async function start(): Promise<void> {
    dispatch({ type: 'started' });
    setCopied(false);
    setCopyFailed(false);
    if (!state.slotCreated) {
      const created = await slot.submit((intent) =>
        api.call('inviteTechnician', {
          params: { contractorId: organizationId },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      );
      if (!created.ok) {
        dispatch({
          type: 'failed',
          failure: { step: 'slot', state: stateOf(created), reference: referenceOf(created) },
        });
        return;
      }
      dispatch({ type: 'slot_created' });
    }
    await createInvitation();
  }

  async function recreate(invitationId: string): Promise<void> {
    dispatch({ type: 'started' });
    const cancelled = await revoke.submit((intent) =>
      api.call('revokeOrganizationInvitation', {
        params: { organizationId, invitationId },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
    );
    if (!cancelled.ok) {
      dispatch({
        type: 'failed',
        failure: {
          step: 'cancel',
          state: stateOf(cancelled),
          reference: referenceOf(cancelled),
          invitationId,
        },
      });
      return;
    }
    await createInvitation();
  }

  function copy(link: string): void {
    setCopied(false);
    setCopyFailed(false);
    navigator.clipboard.writeText(link).then(
      () => {
        setCopied(true);
      },
      () => {
        setCopyFailed(true);
      },
    );
  }

  return (
    <>
      <PageHead
        back={{ href: ROUTES.technicians, label: 'Back to technicians' }}
        title="Invite a technician"
        lead="This adds a technician to your company and gives you a one-time link."
      />
      {view.kind === 'idle' || view.kind === 'working' ? (
        <CreatePanel
          working={view.kind === 'working'}
          email={email}
          onEmail={setEmail}
          onCreate={() => void start()}
        />
      ) : null}
      {view.kind === 'working' ? <StateView state="loading" /> : null}
      {view.kind === 'shown' ? (
        <LinkPanel
          link={view.link}
          email={email.trim()}
          expiresAt={view.expiresAt}
          copied={copied}
          copyFailed={copyFailed}
          onCopy={() => {
            copy(view.link);
          }}
          onDone={() => {
            setCopied(false);
            setCopyFailed(false);
            setEmail('');
            dispatch({ type: 'dismissed' });
          }}
        />
      ) : null}
      {view.kind === 'link_lost' ? (
        <LinkLostPanel
          pending={false}
          onRecreate={() => {
            void recreate(view.invitationId);
          }}
        />
      ) : null}
      {view.kind === 'done' ? (
        <section className="empty" role="status" data-testid="invitation-done">
          <span className="icon-chip" data-icon="check" aria-hidden="true" />
          <h2>Invitation created</h2>
          <p>The link is no longer shown. The technician appears on the roster as invited.</p>
          <p className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                dispatch({ type: 'another' });
              }}
            >
              Invite another technician
            </button>
          </p>
        </section>
      ) : null}
      {view.kind === 'failed' ? (
        <FailureView
          failure={view.failure}
          onRetry={() => {
            const { step, invitationId } = view.failure;
            // a failed cancel leaves the old invitation pending: cancel it again, then create the new link
            if (step === 'cancel' && invitationId !== undefined) void recreate(invitationId);
            else void start();
          }}
        />
      ) : null}
    </>
  );
}

export function InviteScreen() {
  const { view, retry } = useOrganization();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.technicians);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return <InviteBody organizationId={view.organizationId} />;
}
