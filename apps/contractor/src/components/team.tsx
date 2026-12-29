'use client';

import {
  type ChangedOrganizationMemberRolesResponse,
  type OrganizationMembersResponse,
  type OrganizationMembershipsResponse,
  mayBeCarriedOut,
} from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type PartnerRole, offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { NO_NAMES_NOTE, happenedOn } from '../lib/technician-status';
import {
  ROLE_CHOICES,
  REFUSAL_COPY,
  SIGN_IN_AGAIN_UNCLEAR,
  type Identity,
  canReview,
  changeRefusal,
  consequences,
  heldRoles,
  identityOf,
  isEditable,
  memberRef,
  reloadsAfter,
  roleName,
  toggleRole,
} from '../lib/team';
import { useCommand, useLoad } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { Empty, PageHead, RefusedPage, focusOnMount } from './page';
import { StateView } from './state-view';

/**
 * The company's people and their roles (FIX-CON-011). An administrator lists the members and sets
 * the roles one member holds; the roles on offer are OD-W3-07's two (an administrator and a
 * technician, one or both). The server decides every change and refuses what a person may not do,
 * including leaving the company without an administrator; this screen asks, after a review step that
 * names what the change does, and shows the answer. The member list reads from the server each time,
 * so a change is visible as soon as the list reloads. Like the members screen, it cannot tell which
 * member is which technician (register G-2): a member is an opaque reference with roles and a date.
 */

type Member = OrganizationMembersResponse['members'][number];

/** The role words of a selection, comma-separated (looked up, never compared). */
function wordsOf(keys: readonly string[]): string {
  return keys.length === 0 ? 'No role' : keys.map((key) => roleName(key)).join(', ');
}

/** The checkboxes of one member's roles. Controlled: the parent holds the selection. */
export function RoleEditor({
  member,
  selection,
  pending,
  onToggle,
  onReview,
  onCancel,
}: {
  readonly member: Member;
  readonly selection: readonly PartnerRole[];
  readonly pending: boolean;
  readonly onToggle: (role: PartnerRole, on: boolean) => void;
  readonly onReview: () => void;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const before = heldRoles(member.role_keys).known;
  return (
    <form
      className="row-more confirm"
      aria-label={`Change the roles of member ${memberRef(member.user_id)}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onReview();
      }}
    >
      <fieldset>
        <legend>Roles of member {memberRef(member.user_id)}</legend>
        {ROLE_CHOICES.map((role, index) => (
          <p key={role} className="choice">
            <input
              id={`${id}-${role}`}
              ref={index === 0 ? focusOnMount : undefined}
              type="checkbox"
              name="role"
              value={role}
              checked={selection.includes(role)}
              onChange={(event) => {
                onToggle(role, event.target.checked);
              }}
            />{' '}
            <label htmlFor={`${id}-${role}`}>{roleName(role)}</label>
          </p>
        ))}
      </fieldset>
      {selection.length === 0 ? (
        <p className="help" data-testid="role-needed">
          Choose at least one role. To take a person out of the company, use Remove someone at the
          top of this page instead.
        </p>
      ) : null}
      <div className="actions">
        <button type="submit" disabled={pending || !canReview(before, selection)}>
          Review change
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The review step: what the change does, and the two buttons. */
export function ReviewChange({
  member,
  identity,
  after,
  pending,
  refusal,
  onConfirm,
  onBack,
}: {
  readonly member: Member;
  readonly identity: Identity;
  readonly after: readonly PartnerRole[];
  readonly pending: boolean;
  readonly refusal: string | undefined;
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}) {
  const before = heldRoles(member.role_keys).known;
  return (
    <div
      ref={focusOnMount}
      tabIndex={-1}
      className="row-more confirm"
      role="group"
      aria-label={`Confirm the roles of member ${memberRef(member.user_id)}`}
    >
      <p className="row-title" data-testid="change-summary">
        Roles of member {memberRef(member.user_id)}: {wordsOf(before)} to {wordsOf(after)}.
      </p>
      <ul data-testid="change-consequences">
        {consequences(before, after, identity).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {refusal === undefined ? null : (
        <p className="problem" role="alert" data-testid="member-refusal">
          {refusal}
        </p>
      )}
      <div className="actions">
        <button type="button" disabled={pending} onClick={onConfirm}>
          Yes, change roles
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}

/** One member as listed, with the button that opens the editor (pure view). */
export function MemberLine({
  member,
  identity,
  editable,
  editing = false,
  refocus = false,
  onEdit,
}: {
  readonly member: Member;
  readonly identity: Identity;
  readonly editable: boolean;
  /** The editor or the review is open under the line, so the button that opens it is not offered twice. */
  readonly editing?: boolean;
  /** The editor was closed again: the button that opened it takes the focus back. */
  readonly refocus?: boolean;
  readonly onEdit: () => void;
}) {
  return (
    <>
      <span className="icon-chip" data-icon="account" aria-hidden="true" />
      <div className="row-text">
        <span className="row-title">
          Member {memberRef(member.user_id)}
          {identity === 'self' ? <strong data-testid="member-self"> (you)</strong> : null}
        </span>
        <span className="row-note">
          <span data-testid="member-roles">{wordsOf(member.role_keys)}</span>, since{' '}
          {happenedOn(member.started_at)}
        </span>
      </div>
      {editing ? null : editable ? (
        <button
          ref={refocus ? focusOnMount : undefined}
          type="button"
          className="secondary"
          aria-label={`Change roles of member ${memberRef(member.user_id)}`}
          onClick={onEdit}
        >
          Change roles
        </button>
      ) : (
        <span className="row-note" data-testid="not-editable">
          This member holds a role this app cannot change.
        </span>
      )}
    </>
  );
}

type Step = { readonly kind: 'view' } | { readonly kind: 'edit' } | { readonly kind: 'review' };

/** Mounted only while a change is being reviewed, so its idempotency key is that selection's alone. */
function Review({
  organizationId,
  member,
  identity,
  after,
  onBack,
  onSend,
  onDone,
}: {
  readonly organizationId: string;
  readonly member: Member;
  readonly identity: Identity;
  readonly after: readonly PartnerRole[];
  readonly onBack: () => void;
  /** The change is sent: what was said of an earlier one is over. */
  readonly onSend: () => void;
  /** `changed`: the server confirmed the change. */
  readonly onDone: (changed: boolean) => void;
}) {
  const { api, reporter } = useServices();
  const command = useCommand<ChangedOrganizationMemberRolesResponse>();
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  const kind = failed === undefined ? undefined : changeRefusal(failed.failure);
  const refusal =
    failed === undefined
      ? undefined
      : kind === undefined
        ? `${mayBeCarriedOut(failed) ? 'We could not confirm whether these roles were changed.' : 'Could not change these roles.'} Try again. Support reference ${failed.failure.correlationId}.`
        : kind === 'sign_in_again' && mayBeCarriedOut(failed)
          ? SIGN_IN_AGAIN_UNCLEAR
          : REFUSAL_COPY[kind];
  return (
    <ReviewChange
      member={member}
      identity={identity}
      after={after}
      pending={command.pending}
      refusal={refusal}
      onBack={onBack}
      onConfirm={() => {
        onSend();
        const request = {
          params: { organizationId, membershipId: member.organization_membership_id },
          body: { role_keys: [...after] },
        };
        void command
          .submit(request, (intent) =>
            api.call('changeOrganizationMemberRoles', {
              ...request,
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
          )
          .then((outcome) => {
            if (outcome.ok) {
              reporter.report({
                kind: 'funnel',
                name: 'member_roles_changed',
                route: ROUTES.team,
              });
            }
            // the list is what the server says now after a change or when the member is already
            // gone; any other refusal keeps the review open, so its message stays beside it
            if (reloadsAfter(outcome)) onDone(outcome.ok);
          });
      }}
    />
  );
}

function Row({
  organizationId,
  member,
  identity,
  onSend,
  reload,
}: {
  readonly organizationId: string;
  readonly member: Member;
  readonly identity: Identity;
  readonly onSend: () => void;
  /** `now`: the roles the server confirmed. */
  readonly reload: (now: readonly PartnerRole[] | undefined) => void;
}) {
  const [step, setStep] = useState<Step>({ kind: 'view' });
  const [opened, setOpened] = useState(false);
  const held = heldRoles(member.role_keys).known;
  const [selection, setSelection] = useState<readonly PartnerRole[]>(held);
  return (
    <li data-testid="member-row">
      <MemberLine
        member={member}
        identity={identity}
        editable={isEditable(member.role_keys)}
        editing={step.kind !== 'view'}
        refocus={opened}
        onEdit={() => {
          setOpened(true);
          setSelection(held);
          setStep({ kind: 'edit' });
        }}
      />
      {step.kind === 'edit' ? (
        <RoleEditor
          member={member}
          selection={selection}
          pending={false}
          onToggle={(role, on) => {
            setSelection(toggleRole(selection, role, on));
          }}
          onReview={() => {
            if (canReview(held, selection)) setStep({ kind: 'review' });
          }}
          onCancel={() => {
            setStep({ kind: 'view' });
          }}
        />
      ) : null}
      {step.kind === 'review' ? (
        <Review
          organizationId={organizationId}
          member={member}
          identity={identity}
          after={selection}
          onBack={() => {
            setStep({ kind: 'edit' });
          }}
          onSend={onSend}
          onDone={(changed) => {
            setStep({ kind: 'view' });
            reload(changed ? selection : undefined);
          }}
        />
      ) : null}
    </li>
  );
}

function TeamList({ organizationId }: { readonly organizationId: string }) {
  const { api } = useServices();
  const members = useLoad<OrganizationMembersResponse>(
    (correlationId) =>
      api.call('listOrganizationMembers', { params: { organizationId }, correlationId }),
    `team:${organizationId}`,
  );
  const me = useLoad<OrganizationMembershipsResponse>(
    (correlationId) => api.call('getOrganizationMemberships', { correlationId }),
    'team-me',
  );
  // the last change was confirmed: said above the list, also while the list cannot be read
  const [changed, setChanged] = useState<string | undefined>(undefined);
  if (members.result.phase === 'loading') return <StateView state="loading" />;
  if (members.result.phase === 'error') {
    return (
      <>
        {changed === undefined ? null : (
          <p className="done" role="status" data-testid="roles-changed">
            {changed} The list could not be read again just now.
          </p>
        )}
        <StateView
          state={members.result.state}
          reference={members.result.failure.correlationId}
          onRetry={members.retry}
        />
      </>
    );
  }
  const self = me.result.phase === 'success' ? me.result.data.user_id : undefined;
  const { members: list } = members.result.data;
  if (list.length === 0) {
    return (
      <Empty icon="team" title="No members">
        <p>The company has no active members.</p>
      </Empty>
    );
  }
  return (
    <>
      {changed === undefined ? null : (
        <p className="done" tabIndex={-1} ref={focusOnMount} data-testid="roles-changed">
          {changed}
        </p>
      )}
      <ul className="rows roster" aria-label="Company members">
        {list.map((member) => (
          <Row
            // keyed by the roles too: a reload that changed them starts the row afresh
            key={`${member.organization_membership_id}:${member.role_keys.join(',')}`}
            organizationId={organizationId}
            member={member}
            identity={identityOf(member.user_id, self)}
            onSend={() => {
              setChanged(undefined);
            }}
            reload={(now) => {
              setChanged(
                now === undefined
                  ? undefined
                  : `Member ${memberRef(member.user_id)}${member.user_id === self ? ' (you)' : ''} was changed to: ${wordsOf(now)}.`,
              );
              members.retry();
            }}
          />
        ))}
      </ul>
    </>
  );
}

/** `/team`: the company's people and their roles, for its administrators. */
export function TeamScreen() {
  const { view, retry } = useOrganization();
  const { reporter } = useServices();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.team);
  useEffect(() => {
    if (allowed) reporter.report({ kind: 'funnel', name: 'team_viewed', route: ROUTES.team });
  }, [allowed, reporter]);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return (
    <>
      <PageHead
        title="Team and roles"
        lead="Everyone who can use Fixora for your company, and what each person can do. A person can be an administrator, a technician or both."
      >
        <Link href={ROUTES.members} className="button secondary">
          Remove someone
        </Link>
        <Link href={ROUTES.technicianInvite} className="button">
          Invite a technician
        </Link>
      </PageHead>
      <TeamList organizationId={view.organizationId} />
      <p className="help">
        A change takes effect the next time that person uses the app. Your company always keeps at
        least one administrator.
      </p>
      <p className="help">{NO_NAMES_NOTE}</p>
    </>
  );
}
