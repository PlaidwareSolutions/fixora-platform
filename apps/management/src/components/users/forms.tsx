'use client';

import type { ScreenReads } from '@fixora/staff-shell';
import type {
  RevealedContactDetailsResponse,
  RoleChangeRequestResponse,
  StaffUserResponse,
} from '@fixora/api-client';
import type { ReactNode } from 'react';

import type { ActionReportNames } from '../../lib/commands/use-action';
import type { ManagementOperation } from '../../lib/commands/power-actions';
import { useDraft } from '../../lib/commands/use-draft';
import { STATUS_TEXT, type UserRefusal, userRefusalCopy } from '../../lib/users/refusals';
import {
  type AccountStep,
  type CatalogRole,
  MAX_REASON_LENGTH,
  pathOf,
  reasonProblem,
} from '../../lib/users/rules';
import {
  USERS_SCOPE,
  type UsersResult,
  assignRole,
  changeAccount,
  decideChange,
  proposeChange,
  revealContacts,
  revokeRole,
} from '../../lib/users/users-api';
import {
  Command,
  type FormContext as CommonFormContext,
  type Outcome,
  applied,
} from '../common/command';
import { OutcomeNotice } from '../common/outcome';
import { plainName } from '../../lib/plain';

/**
 * The confirmed commands of the access screens (FIX-MGMT-012 D-3 to D-6): each states what it will
 * change before "Confirm", takes a reason (one line, at most 500 characters, kept in the audit
 * record) and, except a decline, is a staff power action: the server asks for a sign-in from the last
 * 15 minutes and the shared command offers it in place, keeping what was typed and resending the same
 * request (the same key). A staff role is proposed by one person and approved by another; the screen
 * says so and the server enforces it.
 */

export const TWO_PERSON_TEXT =
  'A staff role is never given or taken by one person: this records a proposal, and nothing changes until another administrator, who is neither the proposer nor the person who would receive the role, approves it.';

/** The report names (OD-W8-26 A): closed action names, never an id, a name or a reason. */
export const USER_REPORTS: ActionReportNames = Object.freeze({
  ok: 'access_changed',
  failed: 'access_action',
  route: '/manage/access/[user]',
});

export const REQUEST_REPORTS: ActionReportNames = Object.freeze({
  ok: 'access_changed',
  failed: 'access_action',
  route: '/manage/access',
});

export type UserFormContext = CommonFormContext<UserRefusal>;

export function UserOutcomeView({
  outcome,
  reads,
}: {
  readonly outcome: Outcome<UserRefusal>;
  readonly reads: ScreenReads;
}) {
  return <OutcomeNotice outcome={outcome} reads={reads} copyOf={userRefusalCopy} />;
}

function ReasonField({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const problem = value === '' ? undefined : reasonProblem(value);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        maxLength={MAX_REASON_LENGTH}
        autoComplete="off"
        aria-invalid={problem === undefined ? undefined : true}
        aria-describedby={problem === undefined ? undefined : `${id}-problem`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {problem === undefined ? null : (
        <p className="field-error" id={`${id}-problem`}>
          {problem}
        </p>
      )}
    </>
  );
}

/** One command with a reason: the reason is kept in the draft store until the command succeeds. */
function ReasonCommand<T>({
  context,
  reports,
  id,
  reportAs,
  title,
  level = 3,
  operation,
  statement,
  ready = true,
  send,
  done,
  reasonLabel,
  children,
}: {
  readonly context: UserFormContext;
  readonly reports: ActionReportNames;
  readonly id: string;
  readonly reportAs: string;
  readonly title: string;
  /** The heading level of its title: under a section of the account's page. */
  readonly level?: 3 | 4;
  readonly operation: ManagementOperation;
  readonly statement: (reason: string) => ReactNode;
  /** The command's other fields are complete. */
  readonly ready?: boolean;
  readonly send: (reason: string) => Promise<UsersResult<T>>;
  readonly done: (data: T) => { readonly title: string; readonly detail: ReactNode };
  readonly reasonLabel: string;
  readonly children?: ReactNode;
}) {
  const [reason, setReason, resetReason] = useDraft(`${USERS_SCOPE}:${id}:reason`);
  return (
    <Command<T, UserRefusal>
      context={context}
      reports={reports}
      id={id}
      reportAs={reportAs}
      operation={operation}
      reason={reason}
      title={title}
      level={level}
      statement={statement(reason)}
      valid={ready && reasonProblem(reason) === undefined}
      send={() => send(reason)}
      done={(data, replayed) => {
        resetReason();
        const shown = done(data);
        return {
          title: shown.title,
          detail:
            typeof shown.detail === 'string' ? `${shown.detail}${applied(replayed)}` : shown.detail,
        };
      }}
    >
      {children}
      <ReasonField id={`${id}-reason`} label={reasonLabel} value={reason} onChange={setReason} />
    </Command>
  );
}

const Quoted = ({ id, reason }: { readonly id: string; readonly reason: string }) => (
  <q data-testid={`${id}-reason-text`}>{reason}</q>
);

const ACCOUNT_STEP: Readonly<
  Record<AccountStep, { readonly verb: string; readonly effect: string; readonly done: string }>
> = Object.freeze({
  suspend: {
    verb: 'Suspend',
    effect:
      'The account becomes suspended: from its next request the person can do nothing but close their account or withdraw a consent, until an administrator reinstates it. Nothing is deleted.',
    done: 'The account was suspended',
  },
  reinstate: {
    verb: 'Reinstate',
    effect:
      'The account becomes active again: the person can use everything their roles and memberships allow.',
    done: 'The account was reinstated',
  },
  close: {
    verb: 'Close',
    effect:
      'The account is closed for good: it cannot be reopened, and from its next request it can do nothing. Nothing is erased now, but closing opens a request to delete the person\u2019s data. Its organization roles and memberships end; its household memberships end, and a household it owned passes to another member, or is left with no member if none remains. Its platform and market role assignments stay on record, give no access while the account is closed, and can still be taken away here.',
    done: 'The account was closed',
  },
});

const ACCOUNT_OPERATION: Readonly<Record<AccountStep, ManagementOperation>> = Object.freeze({
  suspend: 'suspendUser',
  reinstate: 'reinstateUser',
  close: 'closeUserAccount',
});

export function AccountStepForm({
  context,
  user,
  step,
}: {
  readonly context: UserFormContext;
  readonly user: StaffUserResponse;
  readonly step: AccountStep;
}) {
  const id = `${step}-${user.user_id}`;
  const text = ACCOUNT_STEP[step];
  return (
    <ReasonCommand
      context={context}
      reports={USER_REPORTS}
      id={id}
      reportAs={`${step}_user`}
      title={`${text.verb} this account`}
      operation={ACCOUNT_OPERATION[step]}
      reasonLabel={`Reason to ${step} this account`}
      statement={(reason) => (
        <p>
          This changes the account from <strong>{STATUS_TEXT[user.status]}</strong>, at the version
          you read, with the reason <Quoted id={id} reason={reason} />. {text.effect}
        </p>
      )}
      send={(reason) => changeAccount(context.deps, step, user.user_id, user.version, reason)}
      done={(data) => ({
        title: text.done,
        detail:
          'ended_organization_memberships' in data
            ? `The account is closed. Ended: ${String(data.ended_memberships.length)} household membership(s) and ${String(data.ended_organization_memberships.length)} organization membership(s); ${String(data.promotions.length)} household owner(s) promoted.`
            : `The account is ${STATUS_TEXT[data.account_status]}.`,
      })}
    />
  );
}

type Assignment = StaffUserResponse['role_assignments'][number];

const scopeText = (
  scope: { readonly type: string; readonly id?: string },
  markets: ReadonlyMap<string, string>,
): string =>
  scope.type === 'platform'
    ? 'the whole platform'
    : `${scope.type} ${scope.id === undefined ? '' : (markets.get(scope.id) ?? scope.id)}`.trim();

export { scopeText as assignmentScopeText };

export function RevokeForm({
  context,
  assignment,
  markets,
}: {
  readonly context: UserFormContext;
  readonly assignment: Assignment;
  readonly markets: ReadonlyMap<string, string>;
}) {
  const twoPerson = pathOf(assignment.role_kind) === 'two_person';
  const id = `revoke-${assignment.role_assignment_id}`;
  const where = scopeText(assignment.scope, markets);
  return (
    <ReasonCommand<unknown>
      context={context}
      reports={USER_REPORTS}
      id={id}
      reportAs={twoPerson ? 'propose_role_revocation' : 'revoke_role'}
      operation={twoPerson ? 'proposeRoleChange' : 'revokeRole'}
      title={`${twoPerson ? 'Propose taking' : 'Take'} the role ${plainName(assignment.role_key)} away`}
      reasonLabel={`Reason to take ${plainName(assignment.role_key)} away`}
      statement={(reason) =>
        twoPerson ? (
          <>
            <p>
              This proposes that the role <strong>{plainName(assignment.role_key)}</strong>, held
              for <strong>{where}</strong>, is taken away, with the reason{' '}
              <Quoted id={id} reason={reason} />.
            </p>
            <p>{TWO_PERSON_TEXT}</p>
          </>
        ) : (
          <p>
            This takes the role <strong>{plainName(assignment.role_key)}</strong>, held for{' '}
            <strong>{where}</strong>, away from the next request on, with the reason{' '}
            <Quoted id={id} reason={reason} />. The assignment is kept as history.
          </p>
        )
      }
      send={(reason) =>
        twoPerson
          ? proposeChange(
              context.deps,
              { kind: 'revoke', assignmentId: assignment.role_assignment_id },
              reason,
            )
          : revokeRole(context.deps, assignment.role_assignment_id, reason)
      }
      done={() =>
        twoPerson
          ? {
              title: 'The change was proposed',
              detail: `Taking the role ${plainName(assignment.role_key)} away waits for another administrator's approval. Nothing has changed yet.`,
            }
          : {
              title: 'The role was taken away',
              detail: `The role ${plainName(assignment.role_key)} is revoked.`,
            }
      }
    />
  );
}

export interface MarketOption {
  readonly id: string;
  readonly label: string;
}

export function AssignForm({
  context,
  user,
  roles,
  markets,
}: {
  readonly context: UserFormContext;
  readonly user: StaffUserResponse;
  readonly roles: readonly CatalogRole[];
  readonly markets: readonly MarketOption[];
}) {
  const id = `assign-${user.user_id}`;
  const [roleKey, setRoleKey] = useDraft(`${USERS_SCOPE}:${id}:role`);
  const [marketId, setMarketId] = useDraft(`${USERS_SCOPE}:${id}:market`);
  const role = roles.find((candidate) => candidate.role_key === roleKey);
  const market = markets.find((candidate) => candidate.id === marketId);
  const needsMarket = role?.scope_type === 'market';
  const twoPerson = role !== undefined && pathOf(role.role_kind) === 'two_person';
  const where = needsMarket ? `the market ${market?.label ?? ''}` : 'the whole platform';
  return (
    <ReasonCommand<unknown>
      context={context}
      reports={USER_REPORTS}
      id={id}
      reportAs={twoPerson ? 'propose_role_assignment' : 'assign_role'}
      operation={twoPerson ? 'proposeRoleChange' : 'assignRole'}
      title={twoPerson ? 'Propose giving a staff role' : 'Give a role'}
      ready={role !== undefined && (!needsMarket || market !== undefined)}
      reasonLabel="Reason to give this role"
      statement={(reason) => (
        <>
          <p>
            {twoPerson ? 'This proposes giving' : 'This gives'} the role{' '}
            <strong>{plainName(roleKey)}</strong> to this account for <strong>{where}</strong>, with
            the reason <Quoted id={id} reason={reason} />.
            {twoPerson ? null : ' It applies from the next request on.'}
          </p>
          {twoPerson ? <p>{TWO_PERSON_TEXT}</p> : null}
        </>
      )}
      send={(reason) =>
        twoPerson
          ? proposeChange(context.deps, { kind: 'assign', userId: user.user_id, roleKey }, reason)
          : assignRole(context.deps, user.user_id, {
              role_key: roleKey,
              scope:
                needsMarket && market !== undefined
                  ? { type: 'market', id: market.id }
                  : { type: 'platform' },
              reason,
            })
      }
      done={() => {
        setRoleKey('');
        setMarketId('');
        return twoPerson
          ? {
              title: 'The change was proposed',
              detail: `Giving the role ${plainName(roleKey)} waits for another administrator's approval. Nothing has changed yet.`,
            }
          : {
              title: 'The role was given',
              detail: `The role ${plainName(roleKey)} is assigned for ${where}.`,
            };
      }}
    >
      <label htmlFor={`${id}-role`}>Role (only the roles the server lists)</label>
      <select
        id={`${id}-role`}
        value={role === undefined ? '' : roleKey}
        onChange={(event) => {
          setRoleKey(event.target.value);
        }}
      >
        <option value="">Choose a role</option>
        {roles.map((option) => (
          <option key={option.role_key} value={option.role_key}>
            {plainName(option.role_key)} ({option.role_kind}
            {pathOf(option.role_kind) === 'two_person' ? ', needs a second person' : ''})
          </option>
        ))}
      </select>
      {needsMarket ? (
        <>
          <label htmlFor={`${id}-market`}>Market</label>
          <select
            id={`${id}-market`}
            value={market === undefined ? '' : marketId}
            onChange={(event) => {
              setMarketId(event.target.value);
            }}
          >
            <option value="">Choose a market</option>
            {markets.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </>
      ) : null}
    </ReasonCommand>
  );
}

/**
 * The reveal (FIX-ID-009 D-8; founder round 33, OD-ID-009-02): a power action with a reason, logged.
 * The addresses are shown once in the answer and kept nowhere: not in the draft store, not in the
 * page's read, not in a report.
 */
export function RevealForm({
  context,
  userId,
}: {
  readonly context: UserFormContext;
  readonly userId: string;
}) {
  const id = `reveal-${userId}`;
  return (
    <ReasonCommand<RevealedContactDetailsResponse>
      context={context}
      reports={USER_REPORTS}
      id={id}
      reportAs="reveal_contact_details"
      operation="revealUserContactDetails"
      title="Reveal the contact addresses"
      reasonLabel="Reason to see this person's contact addresses"
      statement={(reason) => (
        <p>
          This shows this person&apos;s email and phone addresses, with the reason{' '}
          <Quoted id={id} reason={reason} />. The reveal is recorded with your name and the reason.
          The addresses are shown once here and kept nowhere.
        </p>
      )}
      send={(reason) => revealContacts(context.deps, userId, reason)}
      done={(data) => ({
        title: 'Contact addresses',
        detail:
          data.contact_addresses.length === 0 ? (
            <p>This person has no contact address.</p>
          ) : (
            <dl className="pairs" data-testid="revealed">
              {data.contact_addresses.map((entry) => (
                <div key={entry.channel}>
                  <dt>{entry.channel}</dt>
                  <dd>
                    {entry.address} ({entry.verified_at === null ? 'not verified' : 'verified'})
                  </dd>
                </div>
              ))}
            </dl>
          ),
      })}
    />
  );
}

export function DecisionForm({
  context,
  request,
  decision,
}: {
  readonly context: UserFormContext;
  readonly request: RoleChangeRequestResponse;
  readonly decision: 'approve' | 'decline';
}) {
  const id = `${decision}-${request.role_change_request_id}`;
  const change =
    request.kind === 'assign'
      ? `giving the role ${plainName(request.role_key)} to the account ${request.user_id}`
      : `taking the role ${plainName(request.role_key)} away from the account ${request.user_id}`;
  return (
    <ReasonCommand
      context={context}
      reports={REQUEST_REPORTS}
      id={id}
      reportAs={`${decision}_role_change`}
      title={decision === 'approve' ? 'Approve this change' : 'Decline this change'}
      level={4}
      operation={decision === 'approve' ? 'approveRoleChange' : 'declineRoleChange'}
      reasonLabel={`Reason to ${decision} this change`}
      statement={(reason) =>
        decision === 'approve' ? (
          <p>
            This approves and applies {change} now, with you as the person who applied it and the
            reason <Quoted id={id} reason={reason} />.
          </p>
        ) : (
          <p>
            This declines {change}, with the reason <Quoted id={id} reason={reason} />. Nothing
            changes; the proposal is kept as history.
          </p>
        )
      }
      send={(reason) =>
        decideChange(context.deps, decision, request.role_change_request_id, reason)
      }
      done={() =>
        decision === 'approve'
          ? { title: 'The change was approved and applied', detail: `Applied: ${change}.` }
          : { title: 'The change was declined', detail: `Declined: ${change}. Nothing changed.` }
      }
    />
  );
}
