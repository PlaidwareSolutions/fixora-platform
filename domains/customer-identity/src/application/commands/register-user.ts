import { type AuthIdentity, isAuthIdentity } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import type { User } from '../../domain/aggregates/user-account.js';
import {
  type CommandResult,
  type CommandRuntime,
  audit,
  observe,
  readBody,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `RegisterUser` (FIX-ID-002 decision D7; AC-02, AC-14): one transaction creates the `User`
 * (`PENDING_VERIFICATION`), its `AuthIdentityReference`, the minimal profile and one audit row.
 * Registration creates no household (`CreateHousehold` is a separate call). Since FIX-ID-005 (D8;
 * founder decision OD-ID-002-03 of 2026-11-03) the same transaction assigns the `homeowner` role in
 * `platform` scope through the FIX-ID-003 runner with the `system` actor, recorded in a second audit
 * row whose actor is the registered system actor `customer-identity.registration`, and returns the
 * `ROLE_ASSIGNED` facts in `additionalEvents` for FIX-ID-004. It calls no screening policy
 * (OD-0011-1). A transaction-scoped advisory lock on the
 * principal serialises concurrent registrations of one `(provider, subject)`, so a principal
 * already mapped gets its existing User and nothing is written.
 */

export const ACCOUNT_REGISTER = declareIdentityPermission({
  key: 'account.register',
  ownContext: true,
  description:
    'Register the authenticated principal as a Fixora user (RegisterUser). Allowed to a principal no user maps yet.',
});

/** The role every registered user holds (ADR-0012 R12; OD-ID-002-03). */
export const REGISTRATION_ROLE_KEY = 'homeowner';

/** The registry key of the system actor recorded on the automatic assignment (D8). */
export const REGISTRATION_SYSTEM_ACTOR_KEY = 'customer-identity.registration';

/** The fixed reason of the automatic assignment's audit row: an engineering value, not a founder one. */
export const REGISTRATION_ASSIGNMENT_REASON =
  'Automatic homeowner assignment at registration (OD-ID-002-03)';

export interface RegisterUserInput {
  /** The verified identity the pipeline authenticated; stored only in the identity reference. */
  readonly identity: AuthIdentity;
  /** The request body: empty. */
  readonly body?: unknown;
  /**
   * FIX-ENG-008 Part B (plan D-6): the opaque referral reference the sign-up carried, as received.
   * Any value: one of the wrong shape is treated exactly as none and never fails a sign-up.
   */
  readonly referralReference?: unknown;
}

/**
 * The shape of a referral reference (Engagement issues them: 20 random bytes as base64url).
 * Customer & Identity checks the shape only and never learns whose it is or whether it exists.
 */
export const REFERRAL_REFERENCE_SHAPE = /^[A-Za-z0-9_-]{27}$/;

/** The reference when it has the shape, otherwise `undefined`: never an error. */
export function referralReferenceOf(value: unknown): string | undefined {
  return typeof value === 'string' && REFERRAL_REFERENCE_SHAPE.test(value) ? value : undefined;
}

/** The registered User: internal id, account status and version. */
export interface UserAccountDto {
  readonly user_id: string;
  readonly account_status: string;
  readonly version: number;
}

export function userAccountDto(user: User): UserAccountDto {
  return Object.freeze({ user_id: user.id, account_status: user.status, version: user.version });
}

export function registerUser(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RegisterUserInput,
): Promise<CommandResult<UserAccountDto>> {
  return observe(runtime, { operation: 'RegisterUser', aggregateType: 'user' }, async () => {
    if (!isRecord(input) || !isAuthIdentity(input.identity)) {
      throw new TypeError('RegisterUser: input.identity must be a verified { provider, subject }');
    }
    readBody(input.body, []);
    const referralReference = referralReferenceOf(input.referralReference);
    const { store } = runtime;
    await store.lockRegistration(tx, input.identity);
    const lookup = await store.findUserIdByIdentity(tx, input.identity);
    if (lookup.mapped) {
      const existing = await store.loadAccount(tx, lookup.userId);
      if (existing === undefined) throw new Error('RegisterUser: a mapped user was not readable');
      return {
        outcome: 'unchanged',
        aggregateId: existing.user.id,
        data: userAccountDto(existing.user),
        event: null,
      };
    }
    // the recorded actor of the assignment must be registered before any row is written (fail closed)
    const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
    const assignmentActor = {
      type: 'system' as const,
      id: systemActorId(REGISTRATION_SYSTEM_ACTOR_KEY, registry),
    };
    const { user } = await store.createAccount(tx, { status: 'PENDING_VERIFICATION' });
    await store.addIdentityReference(tx, user.id, input.identity);
    await audit(runtime, tx, {
      actor: { type: 'user', id: user.id },
      action: 'identity.user.register',
      resource: { type: 'user', id: user.id },
      before: { user_id: null, status: null },
      after: { user_id: user.id, status: user.status },
    });
    // OD-ID-002-03: the homeowner role, through the runner (no status rule for the system actor;
    // the subject rule allows a PENDING_VERIFICATION subject), audited as the registration actor
    const role = await store.findRoleByKey(tx, REGISTRATION_ROLE_KEY);
    if (role === undefined) throw new Error('RegisterUser: the registration role is not seeded');
    const assigned = await store.runAssignRole(tx, {
      actor: { type: 'system' },
      userId: user.id,
      roleId: role.id,
      scope: { type: 'platform' },
    });
    if (assigned.outcome === 'refused') throw assigned.error;
    const assignmentId = assigned.state.id;
    await audit(runtime, tx, {
      actor: assignmentActor,
      action: 'identity.role_assignment.assign',
      resource: { type: 'role_assignment', id: assignmentId },
      reason: REGISTRATION_ASSIGNMENT_REASON,
      before: { ...assigned.audit.before },
      after: {
        ...assigned.audit.after,
        user_id: user.id,
        role_key: role.key,
        scope_type: 'platform',
        scope_id: null,
      },
    });
    // FIX-ID-004 D6: the registering user is the actor of USER_REGISTERED; ROLE_ASSIGNED is
    // recorded as the registered system actor, in the same transaction
    return appendCommandEvents(
      runtime,
      tx,
      { type: 'user', id: user.id },
      {
        outcome: 'created',
        aggregateId: user.id,
        data: userAccountDto(user),
        event: {
          eventType: 'USER_REGISTERED',
          aggregateType: 'user',
          aggregateId: user.id,
          // the reference is kept in this event and its outbox row only: no column, no audit
          // detail, no log line (FIX-ENG-008 D-6). The HTTP idempotency record holds a one-way
          // fingerprint of the whole request, the query included, for its lifetime (plan A-10)
          facts: {
            user_id: user.id,
            account_status: user.status,
            ...(referralReference === undefined ? {} : { referral_reference: referralReference }),
          },
        },
        additionalEvents: [
          {
            eventType: 'ROLE_ASSIGNED',
            aggregateType: 'role_assignment',
            aggregateId: assignmentId,
            facts: {
              role_assignment_id: assignmentId,
              user_id: user.id,
              role_key: role.key,
              scope_type: 'platform',
              scope_id: null,
            },
          },
        ],
      },
      assignmentActor,
    );
  });
}
