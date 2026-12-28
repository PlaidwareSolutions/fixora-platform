'use client';

import { useEffect, useReducer, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { invitedEmailValid } from '../../lib/credentials/bodies';
import { cancelInvitation, inviteAdministrator } from '../../lib/credentials/credential-api';
import {
  type InvitationView,
  NO_INVITATION,
  invitationReducer,
  linkToShow,
} from '../../lib/credentials/invitation';
import {
  INVITATION_CANCEL_PERMISSION,
  INVITATION_CREATE_PERMISSION,
} from '../../lib/credentials/permissions';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { useAction } from '../../lib/review/use-action';
import { useShell } from '../../lib/shell-context';
import { takeFocus } from '../../lib/use-confirm-focus';
import { CheckedField } from '../checked-field';
import { ActionPanel } from '../review/action-panel';
import { shortRef } from '../review/labels';
import { type DecisionContext, ONBOARDING_REPORTS, useRefusalHandler } from './decision-forms';
import { When } from '../blocks';

/**
 * The invitation of a company's first administrator (`inviteToOrganization`; Part 2, P2-4). Its link
 * is a one-time secret: it lives in this component's state only, is shown once, and goes when the
 * person puts it away, leaves the page, signs out, or is signed out from another tab. It is never in
 * an address, a report, a log or storage, and the server cannot show it again.
 */

const inviteStatement = (email: string): string =>
  `This invites the person who signs in as ${email} to become the administrator of this company and shows a one-time link here, once. Fixora sends nothing: you hand the link to that person yourself. It works for nobody else, until it expires.`;

export function LinkPanel({
  view,
  contractorAppOrigin,
  onDone,
}: {
  readonly view: Extract<InvitationView, { kind: 'shown' }>;
  readonly contractorAppOrigin: string | undefined;
  readonly onDone: () => void;
}) {
  const [copy, setCopy] = useState<'copied' | 'failed' | undefined>(undefined);
  const link = linkToShow(view.path, contractorAppOrigin);
  return (
    <section aria-labelledby="invitation-link-title" data-testid="invitation-link-panel">
      <h3 id="invitation-link-title">The one-time link</h3>
      <p role="alert">
        This link is shown <strong>only once</strong>. Copy it now and hand it to the person
        directly. Keep it out of chats, tickets and notes. It works only for a person who signs in
        with the email address you entered, until <When iso={view.expiresAt} />. If that address was
        wrong, cancel the invitation and create a new one.
      </p>
      {contractorAppOrigin === undefined ? (
        <p data-testid="invitation-path-only">
          The address of the contractor app is not set here, so this is only the last part of the
          link. It must be opened on the contractor app: put that app’s web address in front of it.
          If you do not know the address, ask your lead; do not guess it.
        </p>
      ) : null}
      <div className="field">
        <label htmlFor="invitation-link">Invitation link</label>
        <input
          id="invitation-link"
          readOnly
          value={link}
          data-testid="invitation-link"
          onFocus={(event) => {
            event.currentTarget.select();
          }}
        />
      </div>
      <p>
        <button
          type="button"
          onClick={() => {
            setCopy(undefined);
            navigator.clipboard.writeText(link).then(
              () => {
                setCopy('copied');
              },
              () => {
                setCopy('failed');
              },
            );
          }}
        >
          Copy the link
        </button>{' '}
        <button type="button" className="secondary" onClick={onDone}>
          Done, I have the link
        </button>
      </p>
      {copy === undefined ? null : (
        <p role="status">
          {copy === 'copied'
            ? 'Copied.'
            : 'Copying was not possible here: select the link and copy it.'}
        </p>
      )}
    </section>
  );
}

type Invited = Extract<Parameters<typeof invitationReducer>[1], { type: 'invited' }>;

function InviteForm({
  context,
  contractorId,
  onInvited,
}: {
  readonly context: DecisionContext;
  readonly contractorId: string;
  readonly onInvited: (event: Invited) => void;
}) {
  const { session } = useServices();
  const action = useAction<CredentialRefusal>(ONBOARDING_REPORTS);
  const onRefusal = useRefusalHandler(context);
  // in memory only, like the link: never a stored draft, a report or an address
  const [email, setEmail] = useState('');
  const valid = invitedEmailValid(email);
  return (
    <>
      <p className="hint" data-testid="older-invitations">
        No screen lists the invitations of a company yet, so an earlier one is not shown here. A
        link created before this form asked for an email address no longer works: create a new
        invitation for that person.
      </p>
      <ActionPanel
        id="invite-administrator"
        title="Invite the company’s administrator"
        statement={inviteStatement(email.trim())}
        valid={valid}
        action={action}
        onConfirm={() => {
          context.onNotice(undefined);
          void action.run(
            'invite_administrator',
            () => inviteAdministrator(context.deps, context.scope, contractorId, email),
            {
              onOk: (data) => {
                onInvited({
                  type: 'invited',
                  invitationId: data.organization_invitation_id,
                  expiresAt: data.expires_at,
                  // an answer that arrives after the session ended shows nothing
                  path: session.getState().status === 'signed_in' ? data.path : undefined,
                });
              },
              onRefusal,
            },
          );
        }}
      >
        <CheckedField
          id="invited-email"
          label="Email address the administrator signs in with"
          value={email}
          invalid={email !== '' && !valid}
          error="Enter one complete email address."
          onChange={setEmail}
        />
      </ActionPanel>
    </>
  );
}

function CancelForm({
  context,
  contractorId,
  invitationId,
  onCancelled,
}: {
  readonly context: DecisionContext;
  readonly contractorId: string;
  readonly invitationId: string;
  readonly onCancelled: () => void;
}) {
  const action = useAction<CredentialRefusal>(ONBOARDING_REPORTS);
  const onRefusal = useRefusalHandler(context);
  return (
    <ActionPanel
      id="cancel-invitation"
      title={`Cancel invitation ${shortRef(invitationId)}`}
      statement="This cancels the invitation, so its link stops working. An administrator who already joined with it stays."
      valid
      action={action}
      onConfirm={() => {
        context.onNotice(undefined);
        void action.run(
          'cancel_invitation',
          () => cancelInvitation(context.deps, context.scope, contractorId, invitationId),
          { onOk: onCancelled, onRefusal },
        );
      }}
    />
  );
}

export function InvitationPanel({
  context,
  contractorId,
}: {
  readonly context: DecisionContext;
  readonly contractorId: string;
}) {
  const { session, settings } = useServices();
  const { permissions = [] } = useShell();
  const [view, dispatch] = useReducer(invitationReducer, NO_INVITATION);

  useEffect(() => {
    const putAway = (): void => {
      dispatch({ type: 'put_away' });
    };
    // sign-out here, the other tabs' signal (which ends the session state) and any expiry
    const unsubscribe = session.subscribe((state) => {
      if (state.status !== 'signed_in') putAway();
    });
    // a page the browser keeps for "back" keeps its memory too
    window.addEventListener('pagehide', putAway);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', putAway);
    };
  }, [session]);

  if (!permissions.includes(INVITATION_CREATE_PERMISSION)) return null;
  const mayCancel = permissions.includes(INVITATION_CANCEL_PERMISSION);
  return (
    <section className="card single" aria-labelledby="invitation-title" data-section="invitation">
      <h2 id="invitation-title">The company’s administrator</h2>
      {view.kind === 'idle' ? (
        <InviteForm context={context} contractorId={contractorId} onInvited={dispatch} />
      ) : null}
      {view.kind === 'shown' ? (
        <LinkPanel
          view={view}
          contractorAppOrigin={settings.contractorAppOrigin}
          onDone={() => {
            dispatch({ type: 'put_away' });
          }}
        />
      ) : null}
      {view.kind === 'lost' ? (
        <p role="alert" data-testid="invitation-link-lost">
          Invitation {shortRef(view.invitationId)} was created, but its link did not reach this
          screen and cannot be shown again. Cancel that invitation, then create a new one.
        </p>
      ) : null}
      {view.kind === 'done' ? (
        <p role="status" tabIndex={-1} ref={takeFocus} data-testid="invitation-done">
          Invitation {shortRef(view.invitationId)} is open until <When iso={view.expiresAt} />. Its
          link is no longer shown. If it was not copied, or it reached the wrong person, cancel it
          and create a new one.
        </p>
      ) : null}
      {view.kind === 'lost' || view.kind === 'done' ? (
        <>
          {mayCancel ? (
            <CancelForm
              context={context}
              contractorId={contractorId}
              invitationId={view.invitationId}
              onCancelled={() => {
                dispatch({ type: 'cancelled' });
              }}
            />
          ) : null}
          <p>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                dispatch({ type: 'another' });
              }}
            >
              Invite another person
            </button>
          </p>
        </>
      ) : null}
    </section>
  );
}
