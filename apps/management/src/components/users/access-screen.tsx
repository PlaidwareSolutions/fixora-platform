'use client';

import type {
  RoleChangeRequestResponse,
  StaffRoleListResponse,
  StaffUserPageResponse,
  StaffUserResponse,
} from '@fixora/api-client';
import { StateView, When, MoreButton, ReadButton, Told, oncePerPress } from '@fixora/staff-shell';
import Link from 'next/link';
import { type SyntheticEvent, useCallback, useEffect, useMemo, useState } from 'react';

import { holds } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import type { CommandDeps } from '../../lib/commands/command-api';
import { useCommandDeps } from '../../lib/commands/use-command-deps';
import { useReadWhenActionsReturn, useScreenRead } from '../../lib/commands/use-screen-read';
import { STATUS_TEXT, type UserRefusal, userCopy } from '../../lib/users/refusals';
import {
  ROLE_ASSIGNMENT_READ_PERMISSION,
  ROLE_CHANGE_DECIDE_PERMISSION,
  USER_FIND_BY_EMAIL_PERMISSION,
  decisionsFor,
  shortId,
} from '../../lib/users/rules';
import {
  type UserFilter,
  type UsersResult,
  findUsers,
  readProposals,
  readRoles,
  readUsers,
} from '../../lib/users/users-api';
import { plainName } from '../../lib/plain';
import { useShell } from '../../lib/shell-context';
import type { Outcome } from '../common/command';
import { RefusalNotice } from '../common/refusal-notice';
import { Empty, Reading, ScreenHead } from '../common/screen';
import { DecisionForm, type UserFormContext, UserOutcomeView } from './forms';

/**
 * `/manage/access` (FIX-MGMT-012 D-1): find an account by exact email or list accounts by status and
 * role, and decide the staff role changes waiting for a second person. Every account is shown by its
 * identifiers, status and roles only (FIX-ID-009, OD-W8-06 A): no name or address is read here. Each
 * account opens on its own page, where its roles and its state are changed.
 */

interface AccessData {
  readonly roles: StaffRoleListResponse | undefined;
  readonly proposals: readonly RoleChangeRequestResponse[] | undefined;
  /** More waiting changes exist than the first page (G-MGMT-012-1). */
  readonly proposalsCut: boolean;
}

const REPORT = Object.freeze({ name: 'access_read', route: '/manage/access' });

function useAccess(canReadRoles: boolean) {
  const read = useCallback(
    async (deps: CommandDeps) => {
      if (!canReadRoles) {
        return {
          ok: true as const,
          replayed: false,
          data: { roles: undefined, proposals: undefined, proposalsCut: false },
        };
      }
      const [roles, proposals] = await Promise.all([readRoles(deps), readProposals(deps)]);
      if (!roles.ok) return roles;
      if (!proposals.ok) return proposals;
      return {
        ok: true as const,
        replayed: false,
        data: {
          roles: roles.data,
          proposals: proposals.data.role_change_requests,
          proposalsCut: proposals.data.next_after !== null,
        },
      };
    },
    [canReadRoles],
  );
  return useScreenRead<AccessData, UserRefusal>(read, REPORT);
}

export function UserRows({
  users,
  caption,
  none,
}: {
  readonly users: readonly StaffUserResponse[];
  readonly caption: string;
  /** What is said when there is no account to list. */
  readonly none: string;
}) {
  const { userId: me } = useShell();
  if (users.length === 0) {
    return (
      <div data-testid="no-users">
        <Empty icon="account" title={none} />
      </div>
    );
  }
  return (
    <ul className="rows" aria-label={caption}>
      {users.map((user) => (
        <li key={user.user_id} data-user={user.user_id}>
          <span className="icon-chip" data-icon="account" aria-hidden="true" />
          <div className="row-text">
            <Link
              className="row-title"
              href={`/manage/access/${user.user_id}`}
              title={user.user_id}
            >
              Account {shortId(user.user_id)}
              {user.user_id === me ? ' (you)' : ''}
            </Link>
            <span className="row-note">
              {user.role_assignments.length === 0
                ? 'No role'
                : user.role_assignments
                    .map((assignment) => plainName(assignment.role_key))
                    .join(', ')}
              . Created <When iso={user.created_at} day />.
            </span>
          </div>
          <span className="chip" data-tone={STATUS_TONE[user.status]}>
            {STATUS_TEXT[user.status]}
            {user.erased ? ' (erased)' : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The word says the state; the tint only helps. */
export const STATUS_TONE: Readonly<Record<StaffUserResponse['status'], string | undefined>> =
  Object.freeze({
    ACTIVE: 'good',
    SUSPENDED: 'stop',
    PENDING_VERIFICATION: 'wait',
    CLOSED: undefined,
  });

const STATUSES = ['', 'ACTIVE', 'SUSPENDED', 'PENDING_VERIFICATION', 'CLOSED'] as const;

/** One filtered list, read page by page; a new filter is a new list (the component is keyed by it). */
function UserList({
  status,
  roleKey,
}: {
  readonly status: UserFilter['status'];
  readonly roleKey: string;
}) {
  const deps = useCommandDeps();
  const { reporter } = useServices();
  const filter = useMemo(() => ({ status, roleKey }), [status, roleKey]);
  const [users, setUsers] = useState<readonly StaffUserResponse[]>([]);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [refusal, setRefusal] = useState<UserRefusal | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const show = useCallback(
    (result: UsersResult<StaffUserPageResponse>, after: string | undefined): void => {
      setBusy(false);
      if (!result.ok) {
        // reported as the screen's other reads are (FIX-MGMT-015 D-5; section 20)
        reporter.report({
          kind: 'error',
          name: REPORT.name,
          route: REPORT.route,
          state: result.refusal.id,
          correlationId: result.refusal.reference,
        });
        setRefusal(result.refusal);
        return;
      }
      setRefusal(undefined);
      setUsers((now) => (after === undefined ? result.data.users : [...now, ...result.data.users]));
      setNext(result.data.next_after);
    },
    [reporter],
  );
  useEffect(() => {
    if (deps === undefined) return;
    let live = true;
    void readUsers(deps, filter, undefined).then((result) => {
      if (live) show(result, undefined);
    });
    return () => {
      live = false;
    };
  }, [deps, filter, show]);
  const more = (after: string): void => {
    if (deps === undefined) return;
    setBusy(true);
    void readUsers(deps, filter, after).then((result) => {
      show(result, after);
    });
  };
  return (
    <div data-testid="user-list">
      {refusal === undefined ? null : (
        <RefusalNotice id={refusal.id} copy={userCopy(refusal.id)} reference={refusal.reference} />
      )}
      {next === undefined && refusal === undefined ? (
        <Reading>Reading the accounts.</Reading>
      ) : null}
      {next === undefined ? null : (
        <UserRows
          users={users}
          caption="Accounts, oldest identifier first"
          none="No account matches this choice."
        />
      )}
      <MoreButton
        more={typeof next === 'string'}
        reading={busy}
        failed={refusal !== undefined}
        onMore={() => {
          if (typeof next === 'string') more(next);
        }}
      >
        Show more accounts
      </MoreButton>
    </div>
  );
}

/**
 * The way on when the email lookup finds nobody. The lookup compares with the verified contact
 * addresses that people saved (FIX-ID-009 D-7, G-ID-009-6), so no match does not say that there is
 * no account. The number is the `user_id` of the person's own data copy (FIX-ID-006 Part C), the one
 * place that shows them the whole number.
 */
function FindByNumber() {
  return (
    <div className="help" data-testid="no-account-help">
      <p>
        The person can still have an account: this search may not know the email they sign in with.
        Check the address for a typing mistake; capital letters count too. If it is right, find the
        account by its number:
      </p>
      <ol>
        <li>
          Ask the person to sign in with that email to the Fixora app that customers use. Without an
          account they can create one there.
        </li>
        <li>
          Under Account, Privacy they press “Request a copy”, and download it when it is ready. The
          file “customer-identity.json” in it has their account number near the top, after
          “user_id”. They send you only that number, not the file.
        </li>
        <li>
          In the list “Accounts” on this page, choose “Any status” and “Any role or none”. The list
          is in the order of the numbers: press “Show more accounts” until you see the one that
          starts with the same eight characters. Open it and compare the whole number at the top of
          its page before you change anything.
        </li>
      </ol>
      <p>If no copy can be made there, ask an engineer to find the account.</p>
    </div>
  );
}

function FindByEmail() {
  const deps = useCommandDeps();
  // kept in this component only, never in the draft store: an address is not kept after the lookup
  const [email, setEmail] = useState('');
  const [answer, setAnswer] = useState<
    | { readonly ok: true; readonly users: readonly StaffUserResponse[] }
    | { readonly ok: false; readonly refusal: UserRefusal }
    | undefined
  >(undefined);
  const [busy, setBusy] = useState(false);
  const valid = email.trim().length >= 3 && email.length <= 254;
  const onSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    if (deps === undefined || !valid || busy) return;
    setBusy(true);
    void findUsers(deps, email).then((result) => {
      setBusy(false);
      setEmail('');
      setAnswer(
        result.ok ? { ok: true, users: result.data.users } : { ok: false, refusal: result.refusal },
      );
    });
  };
  return (
    <section className="card" aria-labelledby="find-heading">
      <h2 id="find-heading">Find an account by email</h2>
      <form onKeyDown={oncePerPress} onSubmit={onSubmit}>
        <label htmlFor="find-email">Email address</label>
        <input
          id="find-email"
          type="email"
          value={email}
          autoComplete="off"
          maxLength={254}
          onChange={(event) => {
            setEmail(event.target.value);
          }}
        />
        <div className="actions">
          {/* the field is empty again once it was answered: the button is then off, and keeps its place */}
          <ReadButton
            submit
            className=""
            reading={busy || (answer !== undefined && !valid)}
            off={answer === undefined && !valid}
          >
            {busy ? 'Finding' : 'Find'}
          </ReadButton>
        </div>
      </form>
      <details className="more" data-testid="add-colleague">
        <summary>How to add a colleague</summary>
        <ol>
          <li>
            Find their account. Search here by email first. If none is found, the way to find it by
            its account number is shown under the answer.
          </li>
          <li>
            Open the account and, under “Give a role”, choose the role. An Ops agent works in Fixora
            operations. A Platform admin also opens this application. Give a reason. The button then
            reads “Propose giving a staff role”: press it.
          </li>
          <li>
            Ask another administrator to approve it on this page, under “Staff role changes waiting
            for a second person”. You cannot approve your own.
          </li>
          <li>
            The colleague signs in with that email and sets up an authenticator app on their phone.
          </li>
        </ol>
      </details>
      <details className="more">
        <summary>How the address is used</summary>
        <p>
          Only an address that the person saved and that is verified is found, and it is compared
          exactly as stored (no change of case). It is sent in the request body, never in the
          address bar, and the lookup is recorded without it.
        </p>
      </details>
      {answer === undefined ? null : answer.ok ? (
        <>
          <Told answer={answer}>
            {answer.users.length === 0
              ? 'No account found with this email.'
              : answer.users.length === 1
                ? '1 account found.'
                : `${String(answer.users.length)} accounts found.`}
          </Told>
          <UserRows
            users={answer.users}
            caption="Accounts with this exact address"
            none="No account found with this email."
          />
          {answer.users.length > 0 ? null : <FindByNumber />}
        </>
      ) : (
        <RefusalNotice
          id={answer.refusal.id}
          copy={userCopy(answer.refusal.id)}
          reference={answer.refusal.reference}
        />
      )}
    </section>
  );
}

function Proposals({
  cut,
  proposals,
  context,
  canDecide,
  me,
}: {
  readonly cut: boolean;
  readonly proposals: readonly RoleChangeRequestResponse[];
  readonly context: UserFormContext | undefined;
  readonly canDecide: boolean;
  readonly me: string | undefined;
}) {
  return (
    <section aria-labelledby="proposals-heading" data-testid="proposals">
      <div className="section-title">
        <h2 id="proposals-heading">Staff role changes waiting for a second person</h2>
      </div>
      {cut ? (
        <p className="notice" data-testid="proposals-cut">
          More changes are waiting than are shown: the oldest are listed first. Decide these to see
          the rest.
        </p>
      ) : null}
      {proposals.length === 0 ? (
        <Empty icon="check" title="None is waiting." />
      ) : (
        proposals.map((request) => {
          const allowed = decisionsFor(request, me);
          return (
            <section
              key={request.role_change_request_id}
              className="card"
              data-request={request.role_change_request_id}
            >
              <h3>
                {request.kind === 'assign' ? 'Give' : 'Take away'} {plainName(request.role_key)}
              </h3>
              <p className="help">
                For{' '}
                <Link href={`/manage/access/${request.user_id}`} title={request.user_id}>
                  Account {shortId(request.user_id)}
                </Link>
                {request.user_id === me ? ' (you)' : ''}. Proposed by{' '}
                {request.proposed_by === me ? 'you' : `account ${shortId(request.proposed_by)}`} on{' '}
                <When iso={request.proposed_at} day />.
              </p>
              {context === undefined || !canDecide ? null : (
                <>
                  {allowed.approve ? (
                    <DecisionForm context={context} request={request} decision="approve" />
                  ) : (
                    <p
                      className="help"
                      data-testid={`approve-${request.role_change_request_id}-not-offered`}
                    >
                      You may not approve this change: another administrator must.
                    </p>
                  )}
                  {allowed.decline ? (
                    <DecisionForm context={context} request={request} decision="decline" />
                  ) : null}
                </>
              )}
            </section>
          );
        })
      )}
      <details className="more">
        <summary>How a staff role change is approved</summary>
        <p>
          A staff role is given or taken only when one administrator proposes it and another
          approves it. The proposer may not approve; the person who would receive a role may not
          approve it; the person a proposal is about may not decline one they did not make.
        </p>
      </details>
    </section>
  );
}

export function AccessScreen() {
  const deps = useCommandDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const canReadRoles = holds(shell.permissions, ROLE_ASSIGNMENT_READ_PERMISSION);
  const { state, refresh, reading } = useAccess(canReadRoles);
  const [outcome, setOutcome] = useState<Outcome<UserRefusal> | undefined>(undefined);
  const [blocked, setBlocked] = useState<UserRefusal | undefined>(undefined);
  const [status, setStatus] = useState<UserFilter['status']>('');
  const [roleKey, setRoleKey] = useState('');

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'access_opened', route: '/manage/access' });
  }, [reporter]);
  useReadWhenActionsReturn(shell.actionsAllowed, refresh);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (listRefusal?.effect === 'second_factor' ? listRefusal : undefined);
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
  const roles = state.phase === 'ready' ? state.data.roles?.roles : undefined;

  return (
    <>
      <ScreenHead
        title="Accounts and access"
        lead="Who has an account, which roles it holds, and the role changes waiting for approval."
        guard="Every lookup by email and every reveal of contact addresses is recorded."
        again={
          canReadRoles
            ? {
                what: 'the role changes',
                onClick: refresh,
                reading,
              }
            : undefined
        }
        aboutTitle="What is shown of a person"
        about={
          <p data-testid="identifiers-only">
            Accounts are shown by identifier, status and roles only. A person&apos;s contact
            addresses are shown only through a recorded reveal on the account&apos;s page.
          </p>
        }
      />
      {outcome === undefined ? null : (
        <UserOutcomeView
          outcome={outcome}
          reads={{ failed: listRefusal !== undefined, running: reading }}
        />
      )}
      <div className="split">
        <section aria-labelledby="list-heading">
          <h2 id="list-heading">Accounts</h2>
          <div className="fields">
            <div>
              <label htmlFor="filter-status">Status</label>
              <select
                id="filter-status"
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value as UserFilter['status']);
                }}
              >
                {STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {value === '' ? 'Any status' : STATUS_TEXT[value]}
                  </option>
                ))}
              </select>
            </div>
            {roles === undefined ? null : (
              <div>
                <label htmlFor="filter-role">Holding the role</label>
                <select
                  id="filter-role"
                  value={roleKey}
                  onChange={(event) => {
                    setRoleKey(event.target.value);
                  }}
                >
                  <option value="">Any role or none</option>
                  {roles.map((role) => (
                    <option key={role.role_key} value={role.role_key}>
                      {plainName(role.role_key)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <UserList key={`${status}|${roleKey}`} status={status} roleKey={roleKey} />
        </section>
        <div>
          {holds(shell.permissions, USER_FIND_BY_EMAIL_PERMISSION) ? <FindByEmail /> : null}
          {canReadRoles ? (
            <>
              {state.phase === 'loading' ? <Reading>Reading the role changes.</Reading> : null}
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
                    title: 'The role changes could not be read again',
                    body: 'What is shown may be out of date, so every decision is switched off until a read succeeds.',
                  }}
                  reference={state.stale.reference}
                />
              ) : null}
              {state.phase === 'ready' && state.data.proposals !== undefined ? (
                <Proposals
                  cut={state.data.proposalsCut}
                  proposals={state.data.proposals}
                  context={context}
                  canDecide={holds(shell.permissions, ROLE_CHANGE_DECIDE_PERMISSION)}
                  me={shell.userId}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}
