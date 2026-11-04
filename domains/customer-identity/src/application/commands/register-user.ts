import { type AuthIdentity, isAuthIdentity } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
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
 * Registration creates no household (`CreateHousehold` is a separate call) and writes no role
 * assignment (OD-ID-002-03 is open; the amendment of 2026-11-02 creates assignments through
 * `AssignRole`). It calls no screening policy (OD-0011-1). A transaction-scoped advisory lock on the
 * principal serialises concurrent registrations of one `(provider, subject)`, so a principal
 * already mapped gets its existing User and nothing is written.
 */

export const ACCOUNT_REGISTER = declareIdentityPermission({
  key: 'account.register',
  description:
    'Register the authenticated principal as a Fixora user (RegisterUser). Allowed to a principal no user maps yet.',
});

export interface RegisterUserInput {
  /** The verified identity the pipeline authenticated; stored only in the identity reference. */
  readonly identity: AuthIdentity;
  /** The request body: empty. */
  readonly body?: unknown;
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
    const { user } = await store.createAccount(tx, { status: 'PENDING_VERIFICATION' });
    await store.addIdentityReference(tx, user.id, input.identity);
    await audit(runtime, tx, {
      actor: { type: 'user', id: user.id },
      action: 'identity.user.register',
      resource: { type: 'user', id: user.id },
      before: { user_id: null, status: null },
      after: { user_id: user.id, status: user.status },
    });
    // FIX-ID-004 D6: the registering user is the actor (FIX-ID-005 passes the additional actor)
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
          facts: { user_id: user.id, account_status: user.status },
        },
      },
    );
  });
}
