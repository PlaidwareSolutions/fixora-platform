'use client';

import {
  type OrganizationMembersResponse,
  type OrganizationMembershipsResponse,
  type RemovedOrganizationMemberResponse,
  mayBeCarriedOut,
} from '@fixora/api-client';
import { useEffect, useState } from 'react';

import { useServices } from '../lib/app-context';
import {
  type Identity,
  identityOf,
  memberRef,
  reloadsAfter,
  removalRefusal,
  roleWords,
} from '../lib/members';
import { offersSection } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { NO_NAMES_NOTE, happenedOn } from '../lib/technician-status';
import { useCommand, useLoad } from '../lib/use-server';
import { OrganizationView } from './organization-view';
import { Empty, PageHead, RefusedPage, focusOnMount } from './page';
import { StateView } from './state-view';

/**
 * The company's members and removal (FIX-CON-004). Removing a member ends their membership and
 * their roles in the company at once; the server enforces it on their next request and refuses to
 * remove the last administrator. This screen only asks, after a confirm step, and shows the answer.
 * It does not touch the Supply technician record (register G-1) and cannot tell which member is
 * which technician (register G-2): a member is an opaque reference with role words and a join date.
 */

type Member = OrganizationMembersResponse['members'][number];

export function MemberRow({
  member,
  identity,
  confirming,
  refocus = false,
  pending,
  refusal,
  onAsk,
  onCancel,
  onConfirm,
}: {
  readonly member: Member;
  readonly identity: Identity;
  readonly confirming: boolean;
  /** The question was closed again: the button that opened it takes the focus back. */
  readonly refocus?: boolean;
  readonly pending: boolean;
  readonly refusal: string | undefined;
  readonly onAsk: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <li data-testid="member-row">
      <span className="icon-chip" data-icon="account" aria-hidden="true" />
      <div className="row-text">
        <span className="row-title">
          Member {memberRef(member.user_id)}
          {identity === 'self' ? <strong data-testid="member-self"> (you)</strong> : null}
        </span>
        <span className="row-note">
          {member.role_keys.length === 0
            ? 'No role'
            : member.role_keys.map((key) => roleWords(key)).join(', ')}
          , since {happenedOn(member.started_at)}
        </span>
      </div>
      {confirming ? (
        <div
          ref={focusOnMount}
          tabIndex={-1}
          className="row-more confirm"
          role="group"
          aria-label={`Confirm removal of member ${memberRef(member.user_id)}`}
        >
          <p>
            {identity === 'self'
              ? 'This ends your own access to the company the next time you use the app.'
              : identity === 'unknown'
                ? 'We could not confirm whether this is you. If it is, this ends your own access to the company the next time you use the app. If it is somebody else, they lose access the next time they use it.'
                : 'They lose access to the company the next time they use the app.'}
          </p>
          <div className="actions">
            <button type="button" disabled={pending} onClick={onConfirm}>
              Yes, remove
            </button>
            <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
              Keep
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={refocus ? focusOnMount : undefined}
          type="button"
          className="secondary"
          aria-label={`Remove member ${memberRef(member.user_id)}`}
          onClick={onAsk}
        >
          Remove
        </button>
      )}
      {refusal === undefined ? null : (
        <p className="row-more problem" role="alert" data-testid="member-refusal">
          {refusal}
        </p>
      )}
    </li>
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
  /** `removed`: the server confirmed the removal. */
  readonly reload: (removed: boolean) => void;
}) {
  const { api, reporter } = useServices();
  const command = useCommand<RemovedOrganizationMemberResponse>();
  const [confirming, setConfirming] = useState(false);
  const [asked, setAsked] = useState(false);
  const failed = command.outcome !== undefined && !command.outcome.ok ? command.outcome : undefined;
  const refusal =
    failed === undefined
      ? undefined
      : removalRefusal(failed.failure) === 'last_administrator'
        ? 'The last administrator cannot be removed. Add another administrator first.'
        : removalRefusal(failed.failure) === 'already_gone'
          ? 'This member is no longer in the company.'
          : mayBeCarriedOut(failed)
            ? `We could not confirm whether this member was removed. Go back to team and roles to check, or remove them again. Support reference ${failed.failure.correlationId}.`
            : `Could not remove this member. Try again. Support reference ${failed.failure.correlationId}.`;
  return (
    <MemberRow
      member={member}
      identity={identity}
      confirming={confirming}
      refocus={asked}
      pending={command.pending}
      refusal={refusal}
      onAsk={() => {
        setAsked(true);
        setConfirming(true);
      }}
      onCancel={() => {
        setConfirming(false);
      }}
      onConfirm={() => {
        const request = {
          params: { organizationId, membershipId: member.organization_membership_id },
          body: {},
        };
        void command
          .submit(request, (intent) =>
            api.call('removeOrganizationMember', {
              ...request,
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
          )
          .then((outcome) => {
            setConfirming(false);
            if (outcome.ok) {
              reporter.report({ kind: 'funnel', name: 'member_removed', route: ROUTES.members });
            }
            // the list is what the server says now after a removal or when the member is already
            // gone; any other refusal keeps the row, so its message stays beside it
            if (reloadsAfter(outcome)) reload(outcome.ok);
          });
      }}
    />
  );
}

function MembersList({ organizationId }: { readonly organizationId: string }) {
  const { api } = useServices();
  const members = useLoad<OrganizationMembersResponse>(
    (correlationId) =>
      api.call('listOrganizationMembers', { params: { organizationId }, correlationId }),
    `members:${organizationId}`,
  );
  const me = useLoad<OrganizationMembershipsResponse>(
    (correlationId) => api.call('getOrganizationMemberships', { correlationId }),
    'members-me',
  );
  // the last removal was confirmed: said above the list, also while the list cannot be read
  const [removed, setRemoved] = useState<string | undefined>(undefined);
  if (members.result.phase === 'loading') return <StateView state="loading" />;
  if (members.result.phase === 'error') {
    return (
      <>
        {removed === undefined ? null : (
          <p className="done" role="status" data-testid="member-removed">
            Member {removed} was removed. The list could not be read again just now.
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
      {removed === undefined ? null : (
        <p className="done" tabIndex={-1} ref={focusOnMount} data-testid="member-removed">
          Member {removed} was removed.
        </p>
      )}
      <ul className="rows roster" aria-label="Company members">
        {list.map((member) => (
          <Row
            key={member.organization_membership_id}
            organizationId={organizationId}
            member={member}
            identity={identityOf(member.user_id, self)}
            reload={(confirmed) => {
              setRemoved(confirmed ? memberRef(member.user_id) : undefined);
              members.retry();
            }}
          />
        ))}
      </ul>
    </>
  );
}

export function MembersScreen() {
  const { view, retry } = useOrganization();
  const { reporter } = useServices();
  const allowed = view.phase === 'ready' && offersSection(view.role, ROUTES.technicians);
  useEffect(() => {
    if (allowed) reporter.report({ kind: 'funnel', name: 'members_viewed', route: ROUTES.members });
  }, [allowed, reporter]);
  if (view.phase !== 'ready') return <OrganizationView view={view} retry={retry} />;
  if (!allowed) return <RefusedPage />;
  return (
    <>
      <PageHead
        back={{ href: ROUTES.team, label: 'Back to team and roles' }}
        title="Remove someone"
        lead="A person you remove can no longer use Fixora for your company. If they are a technician, their entry under Technicians stays, with the status it has. If you invite them again, say that they were here before."
      />
      <MembersList organizationId={view.organizationId} />
      <p className="help">{NO_NAMES_NOTE}</p>
    </>
  );
}
