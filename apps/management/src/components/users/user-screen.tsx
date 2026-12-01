'use client';

import type {
  RoleChangeRequestResponse,
  StaffRoleAssignmentPageResponse,
  StaffRoleListResponse,
  StaffUserResponse,
} from '@fixora/api-client';
import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import { GEOGRAPHY_READ_PERMISSION, holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import type { CommandDeps } from '../../lib/commands/command-api';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { readMarkets } from '../../lib/geography/geography-api';
import { STATUS_TEXT, type UserRefusal, userCopy } from '../../lib/users/refusals';
import {
  ACCOUNT_STEP_PERMISSION,
  ROLE_ASSIGNMENT_READ_PERMISSION,
  USER_CONTACT_REVEAL_PERMISSION,
  accountStepsFor,
  changePermission,
  offerableRoles,
  pathOf,
} from '../../lib/users/rules';
import { readAssignments, readProposals, readRoles, readUser } from '../../lib/users/users-api';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { NotForRealData } from '../common/not-for-real-data';
import { RefusalNotice } from '../common/refusal-notice';
import {
  AccountStepForm,
  AssignForm,
  type MarketOption,
  RevealForm,
  RevokeForm,
  type UserFormContext,
  UserOutcomeView,
  assignmentScopeText,
} from './forms';

/**
 * `/manage/access/{userId}` (FIX-MGMT-012 D-1, D-3 to D-6): one account by identifier, status and
 * roles (`getUser`); its role history (`listRoleAssignments`, ended ones included) and the staff role
 * changes proposed for it; and, for the holder of each key, the commands: give a role (only the roles
 * the server's catalog lists, AC-3), take one away, suspend, reinstate, close, and the recorded
 * reveal of the contact addresses. Every command is offered only while actions are allowed (online,
 * specification section 11) and is switched off while the page is stale or being read.
 */

interface UserData {
  readonly user: StaffUserResponse;
  readonly roles: StaffRoleListResponse | undefined;
  readonly history: StaffRoleAssignmentPageResponse | undefined;
  readonly proposals: readonly RoleChangeRequestResponse[] | undefined;
  /** The waiting changes were read one page only and more exist (G-MGMT-012-1). */
  readonly proposalsCut: boolean;
}

const REPORT = Object.freeze({ name: 'account_read', route: '/manage/access/[user]' });

function useUser(userId: string, canReadRoles: boolean) {
  const read = useCallback(
    async (deps: CommandDeps) => {
      const [user, roles, history, proposals] = await Promise.all([
        readUser(deps, userId),
        canReadRoles ? readRoles(deps) : undefined,
        canReadRoles ? readAssignments(deps, userId) : undefined,
        canReadRoles ? readProposals(deps) : undefined,
      ]);
      if (!user.ok) return user;
      if (roles !== undefined && !roles.ok) return roles;
      if (history !== undefined && !history.ok) return history;
      if (proposals !== undefined && !proposals.ok) return proposals;
      return {
        ok: true as const,
        replayed: false,
        data: {
          user: user.data,
          roles: roles?.data,
          history: history?.data,
          proposals: proposals?.data.role_change_requests.filter(
            (request) => request.user_id === userId,
          ),
          proposalsCut: proposals !== undefined && proposals.data.next_after !== null,
        },
      };
    },
    [userId, canReadRoles],
  );
  return useScreenRead<UserData, UserRefusal>(read, REPORT);
}

/** Markets for a market-scope role and for naming a market scope; a read only. */
function useMarkets(canRead: boolean): readonly MarketOption[] | undefined {
  const deps = useCommandDeps();
  const [markets, setMarkets] = useState<readonly MarketOption[] | undefined>(undefined);
  useEffect(() => {
    if (!canRead || deps === undefined) return;
    let live = true;
    void readMarkets(deps).then((result) => {
      if (live && result.ok) {
        setMarkets(
          result.data.markets.map((market) => ({
            id: market.market_id,
            label: market.display_name,
          })),
        );
      }
    });
    return () => {
      live = false;
    };
  }, [canRead, deps]);
  return canRead ? markets : undefined;
}

export function UserScreen({ userId }: { readonly userId: string }) {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const permissions = shell.permissions ?? [];
  const canReadRoles = holds(permissions, ROLE_ASSIGNMENT_READ_PERMISSION);
  const { state, refresh, reading } = useUser(userId, canReadRoles);
  const markets = useMarkets(holds(permissions, GEOGRAPHY_READ_PERMISSION));
  const [outcome, setOutcome] = useState<Outcome<UserRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<UserRefusal | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'account_opened', route: '/manage/access/[user]' });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (readRefusal?.effect === 'second_factor' ? readRefusal : undefined);
  if (secondFactor !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={secondFactor.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  const context: UserFormContext | undefined =
    deps === undefined || !shell.actionsAllowed
      ? undefined
      : {
          deps,
          blocked:
            state.phase === 'ready' && state.stale !== undefined
              ? 'stale'
              : reading
                ? 'reading'
                : undefined,
          onOutcome: setOutcome,
          refresh,
          onBlock: setBlocked,
        };
  const names = new Map((markets ?? []).map((market) => [market.id, market.label]));
  const data = state.phase === 'ready' ? state.data : undefined;
  const user = data?.user;
  const self = user !== undefined && user.user_id === shell.userId;
  const open = user !== undefined && user.status !== 'CLOSED' && !user.erased;
  const steps =
    user === undefined
      ? []
      : accountStepsFor(user.status, user.erased).filter((step) =>
          holds(permissions, ACCOUNT_STEP_PERMISSION[step]),
        );
  const offerable =
    user === undefined || data?.roles === undefined
      ? []
      : offerableRoles(data.roles.roles, user, permissions, markets !== undefined);

  return (
    <>
      <p>
        <Link href="/manage/access">All accounts</Link>
      </p>
      <h1>
        Account <code>{userId}</code>
      </h1>
      <NotForRealData />
      <p>
        <button type="button" onClick={refresh} disabled={reading}>
          Read the account again
        </button>
      </p>
      {outcome === undefined ? null : <UserOutcomeView outcome={outcome} />}
      {state.phase === 'loading' ? <p role="status">Reading the account.</p> : null}
      {state.phase === 'failed' ? (
        <RefusalNotice
          id={state.refusal.id}
          copy={userCopy(state.refusal.id)}
          reference={state.refusal.reference}
        />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <RefusalNotice
          id={state.stale.id}
          copy={{
            title: 'The account could not be read again',
            body: 'What is shown may be out of date, so every change is switched off until a read succeeds.',
          }}
          reference={state.stale.reference}
        />
      ) : null}
      {user === undefined ? null : (
        <>
          <dl>
            <dt>Status</dt>
            <dd data-testid="account-status">
              {STATUS_TEXT[user.status]}
              {user.erased ? ' (personal data erased)' : ''}
            </dd>
            <dt>Status since</dt>
            <dd>{user.status_changed_at.slice(0, 16).replace('T', ' ')} UTC</dd>
            <dt>Created</dt>
            <dd>{user.created_at.slice(0, 10)}</dd>
          </dl>
          {self ? (
            <p className="notice" data-testid="self-note">
              This is your own account. A staff role given to you must be approved by another
              administrator: you may not approve it yourself.
            </p>
          ) : null}

          <h2>Roles held now</h2>
          {user.role_assignments.length === 0 ? (
            <p>No role.</p>
          ) : (
            <table>
              <caption>Active role assignments</caption>
              <thead>
                <tr>
                  <th scope="col">Role</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Scope</th>
                  <th scope="col">Since</th>
                </tr>
              </thead>
              <tbody>
                {user.role_assignments.map((assignment) => (
                  <tr key={assignment.role_assignment_id} data-assignment={assignment.role_key}>
                    <th scope="row">{assignment.role_key}</th>
                    <td>
                      {assignment.role_kind}
                      {pathOf(assignment.role_kind) === 'two_person' ? ' (two-person changes)' : ''}
                    </td>
                    <td>{assignmentScopeText(assignment.scope, names)}</td>
                    <td>{assignment.assigned_at.slice(0, 10)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {data?.proposals === undefined || data.proposals.length === 0 ? null : (
            <section aria-labelledby="pending-heading" data-testid="pending">
              <h2 id="pending-heading">Waiting for a second person</h2>
              <ul>
                {data.proposals.map((request) => (
                  <li key={request.role_change_request_id}>
                    {request.kind === 'assign' ? 'Give' : 'Take away'} {request.role_key}, proposed{' '}
                    {request.proposed_at.slice(0, 10)}.
                  </li>
                ))}
              </ul>
              <p>
                Approve or decline these on <Link href="/manage/access">the accounts page</Link>.
              </p>
            </section>
          )}

          {context === undefined || user.erased ? null : (
            <section aria-labelledby="change-heading" data-testid="changes">
              <h2 id="change-heading">Change this account</h2>
              {data?.proposalsCut === true ? (
                <p className="notice" data-testid="proposals-cut">
                  More staff role changes are waiting than this page reads: one for this account may
                  not be listed above, and proposing it again is refused.
                </p>
              ) : null}
              {user.role_assignments
                .filter((assignment) =>
                  holds(permissions, changePermission(assignment.role_kind, 'revoke')),
                )
                .map((assignment) => (
                  <RevokeForm
                    key={assignment.role_assignment_id}
                    context={context}
                    assignment={assignment}
                    markets={names}
                  />
                ))}
              {data?.roles === undefined || !open ? null : offerable.length === 0 ? (
                <p data-testid="no-offerable-role">
                  No role from the catalog can be given here with your access.
                </p>
              ) : (
                <AssignForm
                  context={context}
                  user={user}
                  roles={offerable}
                  markets={markets ?? []}
                />
              )}
              {open && data?.roles?.roles.some((role) => role.scope_type === 'organization') ? (
                <p className="notice">
                  Organization roles are not given here: they come with a membership of the
                  organization.
                </p>
              ) : null}
            </section>
          )}

          {context === undefined || steps.length === 0 ? null : (
            <section aria-labelledby="state-heading" data-testid="account-steps">
              <h2 id="state-heading">Account state</h2>
              {steps.map((step) => (
                <AccountStepForm key={step} context={context} user={user} step={step} />
              ))}
            </section>
          )}

          {context === undefined ||
          user.erased ||
          !holds(permissions, USER_CONTACT_REVEAL_PERMISSION) ? null : (
            <section aria-labelledby="contact-heading">
              <h2 id="contact-heading">Contact addresses</h2>
              <RevealForm context={context} userId={user.user_id} />
            </section>
          )}

          {data?.history === undefined ? null : (
            <section aria-labelledby="history-heading">
              <h2 id="history-heading">Role history</h2>
              <table data-testid="history">
                <caption>
                  Role assignments of this account, ended ones included
                  {data.history.next_after === null ? '' : ' (the first page only)'}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Role</th>
                    <th scope="col">Scope</th>
                    <th scope="col">From</th>
                    <th scope="col">To</th>
                  </tr>
                </thead>
                <tbody>
                  {data.history.role_assignments.map((assignment) => (
                    <tr key={assignment.role_assignment_id}>
                      <th scope="row">{assignment.role_key}</th>
                      <td>{assignmentScopeText(assignment.scope, names)}</td>
                      <td>{assignment.assigned_at.slice(0, 10)}</td>
                      <td>{assignment.revoked_at?.slice(0, 10) ?? 'now'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </>
  );
}
