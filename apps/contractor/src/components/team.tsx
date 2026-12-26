'use client';

import type {
  ChangedOrganizationMemberRolesResponse,
  OrganizationMembersResponse,
  OrganizationMembershipsResponse,
} from '@fixora/api-client';
import { useEffect, useId, useState } from 'react';

import { useServices } from '../lib/app-context';
import { type PartnerRole, offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { dateOf } from '../lib/technician-status';
import {
  ROLE_CHOICES,
  REFUSAL_COPY,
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
import { RefusedPage } from './page';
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
      aria-label={`Change the roles of member ${memberRef(member.user_id)}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onReview();
      }}
    >
      <fieldset>
        <legend>Roles of member {memberRef(member.user_id)}</legend>
        {ROLE_CHOICES.map((role) => (
          <p key={role}>
            <input
              id={`${id}-${role}`}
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
        <p className="notice" data-testid="role-needed">
          Choose at least one role. To take a person out of the company, remove them from the
          members list instead.
        </p>
      ) : null}
      <button type="submit" disabled={pending || !canReview(before, selection)}>
        Review change
      </button>{' '}
      <button type="button" disabled={pending} onClick={onCancel}>
        Cancel
      </button>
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
    <div role="group" aria-label={`Confirm the roles of member ${memberRef(member.user_id)}`}>
      <p data-testid="change-summary">
        Roles of member {memberRef(member.user_id)}: {wordsOf(before)} to {wordsOf(after)}.
      </p>
      <ul data-testid="change-consequences">
        {consequences(before, after, identity).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {refusal === undefined ? null : (
        <p role="alert" data-testid="member-refusal">
          {refusal}
        </p>
      )}
      <button type="button" disabled={pending} onClick={onConfirm}>
        Yes, change roles
      </button>{' '}
      <button type="button" disabled={pending} onClick={onBack}>
        Back
      </button>
    </div>
  );
}

/** One member as listed, with the button that opens the editor (pure view). */
export function MemberLine({
  member,
  identity,
  editable,
  onEdit,
}: {
  readonly member: Member;
  readonly identity: Identity;
  readonly editable: boolean;
  readonly onEdit: () => void;
}) {
  return (
    <>
      Member {memberRef(member.user_id)}
      {identity === 'self' ? <strong data-testid="member-self"> (you)</strong> : null}:{' '}
      <span data-testid="member-roles">{wordsOf(member.role_keys)}</span>
      <span className="notice"> since {dateOf(member.started_at)}</span>{' '}
      {editable ? (
        <button type="button" onClick={onEdit}>
          Change roles of member {memberRef(member.user_id)}
        </button>
      ) : (
        <span className="notice" data-testid="not-editable">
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
  onDone,
}: {
  readonly organizationId: string;
  readonly member: Member;
  readonly identity: Identity;
  readonly after: readonly PartnerRole[];
  readonly onBack: () => void;
  readonly onDone: (reload: boolean) => void;
}) {
  const { api, reporter } = useServices();
  const command = useCommand<ChangedOrganizationMemberRolesResponse>();
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  const kind = failed === undefined ? undefined : changeRefusal(failed.failure);
  const refusal =
    failed === undefined
      ? undefined
      : kind === undefined
        ? `Could not change these roles. Try again. Support reference ${failed.failure.correlationId}.`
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
        void command
          .submit((intent) =>
            api.call('changeOrganizationMemberRoles', {
              params: { organizationId, membershipId: member.organization_membership_id },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
              body: { role_keys: [...after] },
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
            if (reloadsAfter(outcome)) onDone(true);
          });
      }}
    />
  );
}

function Row({
  organizationId,
  member,
  identity,
  reload,
}: {
  readonly organizationId: string;
  readonly member: Member;
  readonly identity: Identity;
  readonly reload: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: 'view' });
  const held = heldRoles(member.role_keys).known;
  const [selection, setSelection] = useState<readonly PartnerRole[]>(held);
  return (
    <li data-testid="member-row">
      <MemberLine
        member={member}
        identity={identity}
        editable={isEditable(member.role_keys)}
        onEdit={() => {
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
          onDone={(reloadNow) => {
            setStep({ kind: 'view' });
            if (reloadNow) reload();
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
  if (members.result.phase === 'loading') return <StateView state="loading" />;
  if (members.result.phase === 'error') {
    return (
      <StateView
        state={members.result.state}
        reference={members.result.failure.correlationId}
        onRetry={members.retry}
      />
    );
  }
  const self = me.result.phase === 'success' ? me.result.data.user_id : undefined;
  const { members: list } = members.result.data;
  if (list.length === 0) {
    return (
      <section className="state" data-state="empty" role="status" aria-live="polite">
        <h2>No members</h2>
        <p>The company has no active members.</p>
      </section>
    );
  }
  return (
    <ul className="roster" aria-label="Company members">
      {list.map((member) => (
        <Row
          // keyed by the roles too: a reload that changed them starts the row afresh
          key={`${member.organization_membership_id}:${member.role_keys.join(',')}`}
          organizationId={organizationId}
          member={member}
          identity={identityOf(member.user_id, self)}
          reload={members.retry}
        />
      ))}
    </ul>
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
      <h1>Team and roles</h1>
      <p className="notice">
        A person can be an administrator, a technician or both. A change applies on their next
        request, and the company always keeps at least one administrator. Fixora shows each member
        by a short reference, their roles and when they joined.
      </p>
      <TeamList organizationId={view.organizationId} />
    </>
  );
}
