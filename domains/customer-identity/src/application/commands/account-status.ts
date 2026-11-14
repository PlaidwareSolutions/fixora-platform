import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type { HouseholdRole } from '../../domain/aggregates/household.js';
import type { User } from '../../domain/aggregates/user-account.js';
import type { IdentityActor } from '../../domain/state-machines/account.js';
import type { ClosureResult } from '../../infrastructure/repositories/account-transitions.js';
import type { TransitionResult } from '../../domain/state-machines/transition.js';
import type { AccountTransitionInput } from '../../infrastructure/repositories/account-transitions.js';
import {
  type CommandResult,
  type CommandRuntime,
  type SystemActor,
  type UserActor,
  assertSystemActor,
  assertUserActor,
  audit,
  observe,
  readBody,
  readExpectedVersion,
  readPathId,
  readReason,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';
import { appendCommandEvents } from './identity-events.js';
import { type UserAccountDto, userAccountDto } from './register-user.js';

/**
 * The Account commands (FIX-ID-002 decisions D6, D8 and D10; AC-05, AC-07, AC-08, AC-18, AC-19):
 * `VerifyUser` (a registered system actor, no route), `SuspendUser`, `ReinstateUser` and the
 * privileged `CloseAccount` (`platform_admin` through the matrix of FIX-ID-005), and the
 * self-service `CloseAccount`. Each calls its FIX-ID-003 runner at the `expected_version` the client
 * read; a stale version is FIX-API-004's `VERSION_CONFLICT`, any other refusal its FIX-ID-003 code,
 * a repeat included (`ReinstateUser` on `ACTIVE`, `CloseAccount` on `CLOSED`). Closure erases
 * nothing and, for a household's last owner, promotes the earliest remaining member in the same
 * transaction (ADR-0012 R20); the audit summary names both. Since FIX-ID-006 closing also opens a
 * deletion request (counsel round 14, OD-0011-2), erasing nothing.
 */

export const USER_SUSPEND = declareIdentityPermission({
  key: 'user.suspend',
  resourceType: 'user',
  description: 'Suspend a user account, with a reason (SuspendUser; privileged).',
});

export const USER_REINSTATE = declareIdentityPermission({
  key: 'user.reinstate',
  resourceType: 'user',
  description:
    'Return a suspended user account to active, with a reason (ReinstateUser; privileged).',
});

export const USER_CLOSE = declareIdentityPermission({
  key: 'user.close',
  resourceType: 'user',
  description:
    "Close another user's account, with a reason (CloseAccount; privileged). Not usable in a recovery flow.",
});

export const ACCOUNT_CLOSE = declareIdentityPermission({
  key: 'account.close',
  recoveryAllowed: true,
  description:
    "Close one's own account (CloseAccount). Carries the ADR-0012 R18 mark: open to a suspended account.",
});

/**
 * D10: the registry keys of the system actors that may invoke `VerifyUser`. Empty in FIX-ID-002;
 * FIX-HO-001 adds the one key of ADR-0014 decision 4 in the same change as its registry entry: the
 * API's email-verification step, which runs only on the provider's own report that the address is
 * verified.
 */
export const VERIFY_USER_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([
  'identity.email-verification',
]);

type AccountRunner = (
  tx: Transaction,
  input: AccountTransitionInput & { readonly reason: string },
) => Promise<TransitionResult<User>>;

interface AccountChange {
  readonly operation: 'VerifyUser' | 'SuspendUser' | 'ReinstateUser';
  readonly action: string;
  readonly eventType: string | null;
  readonly run: AccountRunner;
}

async function changeAccount(
  runtime: CommandRuntime,
  tx: Transaction,
  change: AccountChange,
  actor: IdentityActor,
  auditActor: { readonly type: 'user' | 'system'; readonly id: string },
  userId: string,
  expectedVersion: number,
  reason: string | undefined,
): Promise<CommandResult<UserAccountDto>> {
  const result = await change.run(tx, { actor, userId, expectedVersion, reason: reason ?? '' });
  if (result.outcome === 'refused') throw result.error;
  const user = result.state;
  await audit(runtime, tx, {
    actor: auditActor,
    action: change.action,
    resource: { type: 'user', id: userId },
    ...(reason === undefined ? {} : { reason }),
    before: { ...result.audit.before },
    after: { ...result.audit.after },
  });
  return appendCommandEvents(runtime, tx, auditActor, {
    outcome: 'changed',
    aggregateId: userId,
    data: userAccountDto(user),
    event: {
      eventType: change.eventType,
      aggregateType: 'user',
      aggregateId: userId,
      facts: { user_id: userId, account_status: user.status, version: user.version },
    },
  });
}

export interface VerifyUserInput {
  readonly actor: SystemActor;
  readonly userId: string;
  readonly expectedVersion: number;
}

/** `VerifyUser` (`PENDING_VERIFICATION -> ACTIVE`): a registered system actor the operation names. */
export function verifyUser(
  runtime: CommandRuntime,
  tx: Transaction,
  input: VerifyUserInput,
): Promise<CommandResult<UserAccountDto>> {
  const userId = isRecord(input) && typeof input.userId === 'string' ? input.userId : undefined;
  return observe(
    runtime,
    {
      operation: 'VerifyUser',
      aggregateType: 'user',
      ...(userId === undefined ? {} : { aggregateId: userId }),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('VerifyUser: input must be an object');
      const actor = assertSystemActor(
        runtime,
        'VerifyUser',
        VERIFY_USER_SYSTEM_ACTOR_KEYS,
        input.actor,
      );
      return changeAccount(
        runtime,
        tx,
        {
          operation: 'VerifyUser',
          action: 'identity.user.verify',
          eventType: 'USER_VERIFIED',
          run: (t, i) => runtime.store.runVerifyUser(t, i),
        },
        { type: 'system' },
        actor,
        readPathId(input.userId, 'user_id'),
        input.expectedVersion,
        undefined,
      );
    },
  );
}

/** A privileged account command: path user id, body `{ expected_version, reason }`. */
export interface PrivilegedAccountInput {
  readonly actor: UserActor;
  readonly userId: string;
  readonly body: unknown;
}

function privileged(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PrivilegedAccountInput,
  change: AccountChange,
): Promise<CommandResult<UserAccountDto>> {
  let expectedVersion: number | undefined;
  return observe(
    runtime,
    {
      operation: change.operation,
      aggregateType: 'user',
      ...(isRecord(input) && typeof input.userId === 'string' ? { aggregateId: input.userId } : {}),
      expectedVersion: () => expectedVersion,
    },
    async () => {
      if (!isRecord(input)) throw new TypeError(`${change.operation}: input must be an object`);
      const actor = assertUserActor(input.actor, change.operation);
      const userId = readPathId(input.userId, 'user_id');
      const body = readBody(input.body, ['expected_version', 'reason']);
      expectedVersion = readExpectedVersion(body);
      const reason = readReason(body);
      return changeAccount(
        runtime,
        tx,
        change,
        actor,
        { type: 'user', id: actor.userId },
        userId,
        expectedVersion,
        reason,
      );
    },
  );
}

/** `SuspendUser` (`ACTIVE -> SUSPENDED`), privileged, reason required. */
export function suspendUser(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PrivilegedAccountInput,
): Promise<CommandResult<UserAccountDto>> {
  return privileged(runtime, tx, input, {
    operation: 'SuspendUser',
    action: 'identity.user.suspend',
    eventType: 'USER_SUSPENDED',
    run: (t, i) => runtime.store.runSuspendUser(t, i),
  });
}

/** `ReinstateUser` (`SUSPENDED -> ACTIVE`), privileged, reason required (OD-ID-003-02; AC-18). */
export function reinstateUser(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PrivilegedAccountInput,
): Promise<CommandResult<UserAccountDto>> {
  return privileged(runtime, tx, input, {
    operation: 'ReinstateUser',
    action: 'identity.user.reinstate',
    // the specification amendment of 2026-11-02 (FIX-ID-004 D1)
    eventType: 'USER_REINSTATED',
    run: (t, i) => runtime.store.runReinstateUser(t, i),
  });
}

/** The closed account and what the closure did to the user's households (ADR-0012 R20). */
export interface ClosedAccountDto extends UserAccountDto {
  readonly ended_memberships: readonly {
    readonly household_id: string;
    readonly household_member_id: string;
  }[];
  readonly promotions: readonly {
    readonly household_id: string;
    readonly household_member_id: string;
    readonly user_id: string;
  }[];
  /** FIX-ID-007 AC-09: the organization memberships the closure ended. */
  readonly ended_organization_memberships: readonly {
    readonly organization_id: string;
    readonly organization_membership_id: string;
  }[];
}

function closedAccountDto(plan: ClosureResult): ClosedAccountDto {
  return Object.freeze({
    ...userAccountDto(plan.user),
    ended_memberships: Object.freeze(
      plan.endedMemberships.map((ended) =>
        Object.freeze({ household_id: ended.householdId, household_member_id: ended.memberId }),
      ),
    ),
    ended_organization_memberships: Object.freeze(
      plan.organizations.endedMemberships.map((ended) =>
        Object.freeze({
          organization_id: ended.organizationId,
          organization_membership_id: ended.id,
        }),
      ),
    ),
    promotions: Object.freeze(
      plan.promotions.map((promotion) =>
        Object.freeze({
          household_id: promotion.householdId,
          household_member_id: promotion.memberId,
          user_id: promotion.userId,
        }),
      ),
    ),
  });
}

/** The household role a promotion confers (ADR-0012 R20; the `PromoteMember` transition's target). */
const PROMOTED_HOUSEHOLD_ROLE: HouseholdRole = 'owner';

async function close(
  runtime: CommandRuntime,
  tx: Transaction,
  actor: UserActor,
  userId: string,
  expectedVersion: number,
  reason: string | undefined,
): Promise<CommandResult<ClosedAccountDto>> {
  const result = await runtime.store.runCloseAccount(tx, {
    actor,
    userId,
    expectedVersion,
    now: runtime.clock(),
  });
  if (result.outcome === 'refused') throw result.error;
  const dto = closedAccountDto(result.state);
  await audit(runtime, tx, {
    actor: { type: 'user', id: actor.userId },
    action: 'identity.user.close',
    resource: { type: 'user', id: userId },
    ...(reason === undefined ? {} : { reason }),
    before: { ...result.audit.before },
    after: {
      ...result.audit.after,
      ended_memberships: dto.ended_memberships,
      promotions: dto.promotions,
      ended_organization_memberships: dto.ended_organization_memberships,
      revoked_organization_roles: result.state.organizations.revokedRoles.length,
      revoked_organization_invitations: result.state.organizations.revokedInvitationIds.length,
    },
  });
  // Counsel round 14 (OD-0011-2): closing an account is a deletion request. The same transaction
  // opens one (origin CLOSURE) unless the user already has an open request; nothing is erased and
  // nothing is due while the delay is the governed placeholder (FIX-ID-006 plan D5, D7).
  const recorded = await runtime.store.recordDeletionRequest(tx, {
    userId,
    requestedAt: runtime.clock(),
    origin: 'CLOSURE',
  });
  if (recorded.created) {
    await audit(runtime, tx, {
      actor: { type: 'user', id: actor.userId },
      action: 'identity.deletion_request.request',
      resource: { type: 'deletion_request', id: recorded.request.id },
      before: { state: 'NONE' },
      after: { state: recorded.request.state, origin: 'CLOSURE' },
    });
  }
  const deletionRequestEvents = recorded.created
    ? [
        {
          eventType: 'ACCOUNT_DELETION_REQUESTED',
          aggregateType: 'deletion_request',
          aggregateId: recorded.request.id,
          facts: {
            deletion_request_id: recorded.request.id,
            user_id: userId,
            origin: 'CLOSURE',
            requested_at: recorded.request.requestedAt.toISOString(),
          },
        },
      ]
    : [];
  const organizationEvents = [
    ...result.state.organizations.revokedRoles.map((role) => ({
      eventType: 'ROLE_REVOKED',
      aggregateType: 'role_assignment',
      aggregateId: role.assignmentId,
      facts: {
        role_assignment_id: role.assignmentId,
        user_id: userId,
        role_key: role.roleKey,
        scope_type: 'organization',
        scope_id: role.organizationId,
      },
    })),
    ...result.state.organizations.endedMemberships.map((ended) => ({
      eventType: 'ORGANIZATION_MEMBERSHIP_ENDED',
      aggregateType: 'organization_membership',
      aggregateId: ended.id,
      facts: {
        organization_membership_id: ended.id,
        organization_id: ended.organizationId,
        user_id: userId,
        end_cause: 'account_closed',
      },
    })),
  ];
  const eventActor = { type: 'user' as const, id: actor.userId };
  return appendCommandEvents(
    runtime,
    tx,
    eventActor,
    {
      outcome: 'changed',
      aggregateId: userId,
      data: dto,
      // D1 (ADR-0012 R20): each promotion is the household's own state change, for the member's notice
      additionalEvents: [
        ...dto.promotions.map((promotion) => ({
          eventType: 'HOUSEHOLD_OWNER_PROMOTED',
          aggregateType: 'household',
          aggregateId: promotion.household_id,
          facts: {
            household_id: promotion.household_id,
            household_member_id: promotion.household_member_id,
            user_id: promotion.user_id,
            household_role: PROMOTED_HOUSEHOLD_ROLE,
            closed_user_id: userId,
          },
        })),
        // FIX-ID-007 AC-09: the roles end before the memberships, as the rows did
        ...organizationEvents,
        ...deletionRequestEvents,
      ],
      event: {
        eventType: 'USER_CLOSED',
        aggregateType: 'user',
        aggregateId: userId,
        facts: {
          user_id: userId,
          account_status: dto.account_status,
          version: dto.version,
          ended_memberships: dto.ended_memberships,
          promotions: dto.promotions,
        },
      },
    },
    eventActor,
  );
}

export interface CloseOwnAccountInput {
  readonly actor: UserActor;
  /** `{ expected_version }`. */
  readonly body: unknown;
}

/** `CloseAccount` of the acting user's own account (ADR-0012 R18: open to a suspended account). */
export function closeOwnAccount(
  runtime: CommandRuntime,
  tx: Transaction,
  input: CloseOwnAccountInput,
): Promise<CommandResult<ClosedAccountDto>> {
  let expectedVersion: number | undefined;
  return observe(
    runtime,
    { operation: 'CloseAccount', aggregateType: 'user', expectedVersion: () => expectedVersion },
    async () => {
      if (!isRecord(input)) throw new TypeError('CloseAccount: input must be an object');
      const actor = assertUserActor(input.actor, 'CloseAccount');
      const body = readBody(input.body, ['expected_version']);
      expectedVersion = readExpectedVersion(body);
      return close(runtime, tx, actor, actor.userId, expectedVersion, undefined);
    },
  );
}

/** `CloseAccount` of another user's account by a privileged user, reason required. */
export function closeUserAccount(
  runtime: CommandRuntime,
  tx: Transaction,
  input: PrivilegedAccountInput,
): Promise<CommandResult<ClosedAccountDto>> {
  let expectedVersion: number | undefined;
  return observe(
    runtime,
    {
      operation: 'CloseAccount',
      aggregateType: 'user',
      ...(isRecord(input) && typeof input.userId === 'string' ? { aggregateId: input.userId } : {}),
      expectedVersion: () => expectedVersion,
    },
    async () => {
      if (!isRecord(input)) throw new TypeError('CloseAccount: input must be an object');
      const actor = assertUserActor(input.actor, 'CloseAccount');
      const userId = readPathId(input.userId, 'user_id');
      const body = readBody(input.body, ['expected_version', 'reason']);
      expectedVersion = readExpectedVersion(body);
      const reason = readReason(body);
      return close(runtime, tx, actor, userId, expectedVersion, reason);
    },
  );
}
