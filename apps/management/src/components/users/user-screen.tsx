'use client';

import type {
  RoleChangeRequestResponse,
  StaffRoleAssignmentPageResponse,
  StaffRoleListResponse,
  StaffUserResponse,
} from '@fixora/api-client';
import { StateView, When } from '@fixora/staff-shell';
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
  shortId,
} from '../../lib/users/rules';
import { readAssignments, readProposals, readRoles, readUser } from '../../lib/users/users-api';
import { plainName } from '../../lib/plain';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Changes, Codes, Empty, Reading, ScreenHead, TableWrap } from '../common/screen';
import { STATUS_TONE } from './access-screen';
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
  const revocable =
    user?.role_assignments.filter((assignment) =>
      holds(permissions, changePermission(assignment.role_kind, 'revoke')),
    ) ?? [];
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

  /** Every role this page names, held now, waiting or ended. */
  const roleKeys = [
    ...(user?.role_assignments ?? []),
    ...(data?.proposals ?? []),
    ...(data?.history?.role_assignments ?? []),
  ].map((named) => named.role_key);

  return (
    <>
      <ScreenHead
        back={{ href: '/manage/access', label: 'All accounts' }}
        kind={self ? 'Your own account' : undefined}
        title={`Account ${shortId(userId)}`}
        code={userId}
        lead="Its state, the roles it holds, and what can be changed on it."
        again={{
          what: 'the account',
          onClick: refresh,
          reading,
          failed: readRefusal !== undefined,
        }}
      />
      {outcome === undefined ? null : (
        <UserOutcomeView
          outcome={outcome}
          reads={{ failed: readRefusal !== undefined, running: reading }}
        />
      )}
      {state.phase === 'loading' ? <Reading>Reading the account.</Reading> : null}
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
          <dl className="pairs">
            <div>
              <dt>Status</dt>
              <dd>
                <span
                  className="chip"
                  data-testid="account-status"
                  data-tone={STATUS_TONE[user.status]}
                >
                  {STATUS_TEXT[user.status]}
                  {user.erased ? ' (personal data erased)' : ''}
                </span>
              </dd>
            </div>
            <div>
              <dt>Status since</dt>
              <dd>
                <When iso={user.status_changed_at} />
              </dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>
                <When iso={user.created_at} day />
              </dd>
            </div>
          </dl>
          {self ? (
            <p className="notice" data-testid="self-note">
              This is your own account. A staff role given to you must be approved by another
              administrator: you may not approve it yourself.
            </p>
          ) : null}

          <div className="section-title">
            <h2>Roles held now</h2>
          </div>
          {user.role_assignments.length === 0 ? (
            <Empty icon="key" title="No role." />
          ) : (
            <ul className="rows" aria-label="Active role assignments">
              {user.role_assignments.map((assignment) => (
                <li key={assignment.role_assignment_id} data-assignment={assignment.role_key}>
                  <span className="icon-chip" data-icon="key" aria-hidden="true" />
                  <div className="row-text">
                    <span className="row-title">{plainName(assignment.role_key)}</span>
                    <span className="row-note">
                      For {assignmentScopeText(assignment.scope, names)}, since{' '}
                      <When iso={assignment.assigned_at} day />.
                    </span>
                  </div>
                  <span className="chip">
                    {plainName(assignment.role_kind)}
                    {pathOf(assignment.role_kind) === 'two_person' ? ' (two-person changes)' : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {roleKeys.length === 0 ? null : (
            <Codes
              title="Role codes"
              items={roleKeys.map((key) => ({ name: plainName(key), code: key }))}
            />
          )}

          {data?.proposals === undefined || data.proposals.length === 0 ? null : (
            <section aria-labelledby="pending-heading" data-testid="pending">
              <div className="section-title">
                <h2 id="pending-heading">Waiting for a second person</h2>
                <Link href="/manage/access">Approve or decline on the accounts page</Link>
              </div>
              <ul className="rows">
                {data.proposals.map((request) => (
                  <li key={request.role_change_request_id}>
                    <div className="row-text">
                      <span className="row-title">
                        {request.kind === 'assign' ? 'Give' : 'Take away'}{' '}
                        {plainName(request.role_key)}
                      </span>
                      <span className="row-note">
                        Proposed <When iso={request.proposed_at} day />.
                      </span>
                    </div>
                    <span className="chip" data-tone="wait">
                      Waiting
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {context === undefined ||
          user.erased ||
          (data?.roles === undefined && revocable.length === 0) ? null : (
            <section aria-labelledby="change-heading" data-testid="changes">
              <div className="section-title">
                <h2 id="change-heading">Change this account</h2>
              </div>
              {data?.proposalsCut === true ? (
                <p className="notice" data-testid="proposals-cut">
                  More staff role changes are waiting than this page reads: one for this account may
                  not be listed above, and proposing it again is refused.
                </p>
              ) : null}
              {(data?.roles !== undefined && open && offerable.length > 0) ||
              revocable.length > 0 ? (
                <Changes label="Roles">
                  {data?.roles === undefined || !open || offerable.length === 0 ? null : (
                    <AssignForm
                      context={context}
                      user={user}
                      roles={offerable}
                      markets={markets ?? []}
                    />
                  )}
                  {revocable.map((assignment) => (
                    <RevokeForm
                      key={assignment.role_assignment_id}
                      context={context}
                      assignment={assignment}
                      markets={names}
                    />
                  ))}
                </Changes>
              ) : null}
              {data?.roles === undefined || !open || offerable.length > 0 ? null : (
                <p className="help" data-testid="no-offerable-role">
                  No role from the catalog can be given here with your access.
                </p>
              )}
              {open && data?.roles?.roles.some((role) => role.scope_type === 'organization') ? (
                <p className="help">
                  Organization roles are not given here: they come with a membership of the
                  organization.
                </p>
              ) : null}
            </section>
          )}

          {context === undefined || steps.length === 0 ? null : (
            <section aria-labelledby="state-heading" data-testid="account-steps">
              <div className="section-title">
                <h2 id="state-heading">Account state</h2>
              </div>
              <Changes label="Account state">
                {steps.map((step) => (
                  <AccountStepForm key={step} context={context} user={user} step={step} />
                ))}
              </Changes>
            </section>
          )}

          {context === undefined ||
          user.erased ||
          !holds(permissions, USER_CONTACT_REVEAL_PERMISSION) ? null : (
            <section aria-labelledby="contact-heading">
              <div className="section-title">
                <h2 id="contact-heading">Contact addresses</h2>
              </div>
              <Changes label="Contact addresses">
                <RevealForm context={context} userId={user.user_id} />
              </Changes>
            </section>
          )}

          {data?.history === undefined ? null : (
            <section aria-labelledby="history-heading">
              <div className="section-title">
                <h2 id="history-heading">Role history</h2>
              </div>
              <TableWrap stack label="Role assignments, ended ones included">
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
                        <th scope="row">{plainName(assignment.role_key)}</th>
                        <td data-label="Scope">{assignmentScopeText(assignment.scope, names)}</td>
                        <td data-label="From">
                          <When iso={assignment.assigned_at} day />
                        </td>
                        <td data-label="To">
                          {assignment.revoked_at === null ? (
                            'now'
                          ) : (
                            <When iso={assignment.revoked_at} day />
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            </section>
          )}
        </>
      )}
    </>
  );
}
