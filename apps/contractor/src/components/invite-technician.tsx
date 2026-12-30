'use client';

import type {
  ApiResult,
  CommandOutcome,
  OrganizationInvitationResponse,
  TechnicianResponse,
} from '@fixora/api-client';
import Link from 'next/link';
import { Fragment, useReducer, useState } from 'react';

import { useServices } from '../lib/app-context';
import { stateToSay } from '../lib/commands';
import {
  INITIAL_INVITE,
  type Failure,
  INVITE_ROLE_KEYS,
  type InvitationFacts,
  type InviteView,
  inviteReducer,
  linkOrigin,
  splitInvitation,
} from '../lib/invitation';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { minuteText } from '../lib/dates';
import { useCommand } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { PageHead, RefusedPage, focusOnMount } from './page';
import { StateView } from './state-view';

/**
 * Invite a technician (FIX-CON-004; OD-W3-14 option A). Two server calls in order: the technician
 * slot (`inviteTechnician`, status `INVITED`) and the organization invitation
 * (`inviteToOrganization`). The administrator copies the one-time link and sends it themselves.
 *
 * A company holds one technician record for a person, so somebody who comes back never takes a new
 * slot. Fixora cannot tell who will open a link, so the administrator is asked: for somebody who was
 * here before only the invitation is made. It is their word alone; the panel says what a wrong answer
 * does and how to put it right.
 *
 * The link is held in one reducer state of this screen and nowhere else: it is removed from the
 * answer before the command hook stores the outcome, it is not written to the URL, to any browser
 * storage, to a report or to the console, and "Done", leaving the page or a reload loses it. A
 * replay of the creating request cannot show it again, and says so.
 */

const CAME_BACK_CHOICES = [
  {
    value: false,
    label: 'No, they are new',
    gets: 'You get a link and a new entry on your list.',
  },
  {
    value: true,
    label: 'Yes, they were here before',
    gets: 'You get a link and no new entry on your list.',
  },
] as const;

/** Before anything is created: what the link is, who sends it and what the technician does with it. */
export function CreatePanel({
  working,
  cameBack,
  onCameBack,
  onCreate,
}: {
  readonly working: boolean;
  /** The administrator says that this person was a technician of the company before. */
  readonly cameBack: boolean;
  readonly onCameBack: (cameBack: boolean) => void;
  readonly onCreate: () => void;
}) {
  return (
    <div className="card narrow">
      <h2>A link you share yourself</h2>
      <p>Fixora does not email the link. You copy it and send it yourself.</p>
      <p data-testid="link-use">
        Your technician opens the link, signs in with their own email address and joins your
        company.
      </p>
      <fieldset disabled={working} aria-describedby="came-back-help">
        <legend>Was this person a technician of your company in Fixora before?</legend>
        {CAME_BACK_CHOICES.map(({ value, label, gets }) => {
          const id = `came-back-${String(value)}`;
          return (
            <Fragment key={id}>
              <label className="choice">
                <input
                  id={id}
                  type="radio"
                  name="came-back"
                  checked={cameBack === value}
                  aria-describedby={`${id}-gets`}
                  onChange={() => {
                    onCameBack(value);
                  }}
                />
                {label}
              </label>
              <p id={`${id}-gets`} className="help">
                {gets}
              </p>
            </Fragment>
          );
        })}
      </fieldset>
      <div id="came-back-help" className="help" data-testid="came-back-help">
        {cameBack ? (
          <>
            <p>
              They continue with the entry they have. If it says Inactive or Not approved, they
              cannot start again yet: ask Fixora support before you send a link. If you are not sure
              which entry is theirs, ask Fixora support.
            </p>
            <p>
              Fixora cannot check your answer. If the person is new after all, they take the oldest
              open entry, even if you made it for somebody else. If none is open, they have no
              profile to start: create another invitation here and answer No. You do not need to
              send that link.
            </p>
          </>
        ) : (
          <p>
            Fixora cannot check your answer. If the person already has an entry they can use, they
            continue with that one, and the next new technician takes the new entry. If their entry
            says Inactive or Not approved, they cannot start again yet: ask Fixora support first.
          </p>
        )}
      </div>
      <p className="actions">
        <button type="button" disabled={working} onClick={onCreate}>
          Create invitation
        </button>
      </p>
    </div>
  );
}

/** The link panel (props in, markup out). The link field is read-only and selectable. */
export function LinkPanel({
  link,
  expiresAt,
  copied,
  copyFailed,
  onCopy,
  onDone,
}: {
  readonly link: string;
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
      <h2 id="link-heading" tabIndex={-1} ref={focusOnMount}>
        Your one-time invitation link
      </h2>
      <p className="caution" role="alert">
        This link is shown <strong>only once</strong>. Copy it now and send it to your technician
        yourself. Anyone who has it can join your company as a technician until it expires on{' '}
        {minuteText(Date.parse(expiresAt))}.
      </p>
      <p data-testid="link-use">Your technician signs in with their own email address.</p>
      <p data-testid="own-link">
        You made this link, so you cannot use it yourself. It works for somebody else.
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
  slotCreated,
  onRetry,
}: {
  readonly failure: Failure;
  readonly slotCreated: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <>
      <StateView
        state={failure.state}
        change
        {...(failure.reference === undefined ? {} : { reference: failure.reference })}
        onRetry={onRetry}
      />
      {failure.step === 'invite' && slotCreated ? (
        <p className="help">
          The technician is already on your list. Trying again does not create another.
        </p>
      ) : null}
    </>
  );
}

function stateOf(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): Failure['state'] {
  return stateToSay(outcome);
}

function referenceOf(outcome: Extract<CommandOutcome<unknown>, { ok: false }>): string {
  return outcome.failure.correlationId;
}

function InviteBody({ organizationId }: { readonly organizationId: string }) {
  const { api, reporter, settings } = useServices();
  const [state, dispatch] = useReducer(inviteReducer, INITIAL_INVITE);
  const [cameBack, setCameBack] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const slot = useCommand<TechnicianResponse>();
  const invite = useCommand<InvitationFacts>();
  const revoke = useCommand<OrganizationInvitationResponse>();
  const view: InviteView = state.view;

  /** Call 2: the invitation. The link leaves the answer here, before the hook can keep it. */
  async function createInvitation(): Promise<void> {
    let link: string | undefined;
    const request = { params: { organizationId }, body: { role_keys: INVITE_ROLE_KEYS } };
    const outcome = await invite.submit(request, async (intent) => {
      const answer: ApiResult<OrganizationInvitationResponse> = await api.call(
        'inviteToOrganization',
        {
          ...request,
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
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
    if (!cameBack && !state.slotCreated) {
      const request = { params: { contractorId: organizationId } };
      const created = await slot.submit(request, (intent) =>
        api.call('inviteTechnician', {
          ...request,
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
    const request = { params: { organizationId, invitationId } };
    const cancelled = await revoke.submit(request, (intent) =>
      api.call('revokeOrganizationInvitation', {
        ...request,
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
        lead="You get a link for a technician to join your company."
      />
      {view.kind === 'idle' || view.kind === 'working' ? (
        <CreatePanel
          working={view.kind === 'working'}
          cameBack={cameBack}
          onCameBack={setCameBack}
          onCreate={() => void start()}
        />
      ) : null}
      {view.kind === 'working' ? <StateView state="loading" /> : null}
      {view.kind === 'shown' ? (
        <LinkPanel
          link={view.link}
          expiresAt={view.expiresAt}
          copied={copied}
          copyFailed={copyFailed}
          onCopy={() => {
            copy(view.link);
          }}
          onDone={() => {
            setCopied(false);
            setCopyFailed(false);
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
          <p>
            {cameBack
              ? 'The link is no longer shown. No new entry was made.'
              : 'The link is no longer shown. The technician is on your list as Invited.'}
          </p>
          <p className="actions">
            <Link href={ROUTES.technicians} className="button">
              See your technicians
            </Link>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setCameBack(false);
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
          slotCreated={!cameBack && state.slotCreated}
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
