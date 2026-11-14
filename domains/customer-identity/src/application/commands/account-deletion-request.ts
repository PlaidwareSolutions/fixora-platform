import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  IDENTITY_ACCOUNT_RESTRICTED,
  IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE,
  IDENTITY_DELETION_REQUEST_NOT_FOUND,
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
} from '../../domain/errors/identity-errors.js';
import type { DeletionRequest } from '../../infrastructure/repositories/deletion-request-repository.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  iso,
  observe,
  readBody,
} from './command-support.js';
import { appendCommandEvents } from './identity-events.js';
import { declareIdentityPermission } from './permission.js';

/**
 * `RequestAccountDeletion` and `CancelAccountDeletion` (FIX-ID-006 Part A; plan D2 and D4 to D8;
 * ADR-0011 "Account deletion"; proposed amendment A-5). The acting user records, or cancels, their
 * own request to have their account deleted. The request erases nothing and does not close the
 * account (D5): it feeds `AccountDeletionWorkflow`, whose selection predicate names an open request
 * (D7), and Part B's two-phase protocol (ADR-0017) decides, through Trust & Risk's veto window,
 * whether a hold stops the erasure. The delay before a request is due is the governed placeholder
 * `unresolved('OD-0011-2')`: in every real environment no request is ever due.
 *
 * Request: recent sign-in is enforced by the route (ADR-0014). A repeat while a request is open
 * returns the earlier one and writes nothing (D8). Cancel: only a `REQUESTED` request can be
 * cancelled; one that is due or held is refused. Both lock the user row `FOR SHARE` so a racing
 * erasure is refused, and neither writes any content: the audit rows hold the request id and the
 * state only (AC-09).
 */

export const ACCOUNT_DELETION_REQUEST = declareIdentityPermission({
  key: 'account.deletion.request',
  recoveryAllowed: true,
  description:
    "Ask for one's own account to be deleted (RequestAccountDeletion). Carries the ADR-0012 R18 mark: open to a suspended account.",
});

export const ACCOUNT_DELETION_CANCEL = declareIdentityPermission({
  key: 'account.deletion.cancel',
  ownContext: true,
  recoveryAllowed: true,
  description:
    "Cancel one's own deletion request while it is still only requested (CancelAccountDeletion). Own-context (the Authorizer allows it to the acting user in every account status): closing an account opens a request, so a CLOSED holder must be able to cancel it.",
});

export const ACCOUNT_DELETION_READ = declareIdentityPermission({
  key: 'account.deletion.read',
  ownContext: true,
  description:
    "Read the state of one's own deletion request (GetAccountDeletionStatus). Own-context: a CLOSED holder must see the request their closure opened.",
});

/**
 * What the person sees. A request held by Trust & Risk (Part B) is shown as `DUE`: "pending", with
 * no sign of why (requirement, Failure Flows: the reason of a legal hold is never disclosed).
 */
export type DeletionRequestDtoState = 'REQUESTED' | 'CANCELLED' | 'DUE' | 'COMPLETED';

export interface DeletionRequestDto {
  readonly deletion_request_id: string;
  readonly state: DeletionRequestDtoState;
  readonly requested_at: string;
  readonly version: number;
}

export function deletionRequestDto(request: DeletionRequest): DeletionRequestDto {
  return Object.freeze({
    deletion_request_id: request.id,
    state: request.state === 'HELD' ? 'DUE' : request.state,
    requested_at: iso(request.requestedAt),
    version: request.version,
  });
}

export interface AccountDeletionInput {
  readonly actor: UserActor;
  /** An absent or empty body only: the request carries no field. */
  readonly body?: unknown;
}

async function lockedUser(runtime: CommandRuntime, tx: Transaction, userId: string): Promise<void> {
  const locked = await runtime.store.lockUserForDeletionRequest(tx, userId);
  if (locked === 'not-found') throw new AppError(IDENTITY_USER_NOT_FOUND);
  if (locked === 'erased') throw new AppError(IDENTITY_USER_ERASED);
}

export function requestAccountDeletion(
  runtime: CommandRuntime,
  tx: Transaction,
  input: AccountDeletionInput,
): Promise<CommandResult<DeletionRequestDto>> {
  return observe(
    runtime,
    { operation: 'RequestAccountDeletion', aggregateType: 'deletion_request' },
    async () => {
      if (!isRecord(input)) throw new TypeError('RequestAccountDeletion: input must be an object');
      const actor = assertUserActor(input.actor, 'RequestAccountDeletion');
      readBody(input.body, []);
      await lockedUser(runtime, tx, actor.userId);
      const account = await runtime.store.loadAccount(tx, actor.userId);
      // the authorizer denies a closed account first; this is the backstop (plan D6)
      if (account === undefined) throw new AppError(IDENTITY_USER_NOT_FOUND);
      if (account.user.status === 'CLOSED') {
        throw new AppError(IDENTITY_ACCOUNT_RESTRICTED, {
          details: { operation: 'RequestAccountDeletion', account_status: 'CLOSED' },
        });
      }
      const now = runtime.clock();
      const { request, created } = await runtime.store.recordDeletionRequest(tx, {
        userId: actor.userId,
        requestedAt: now,
      });
      const data = deletionRequestDto(request);
      if (!created) {
        return { outcome: 'unchanged', aggregateId: request.id, data, event: null };
      }
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.deletion_request.request',
        resource: { type: 'deletion_request', id: request.id },
        before: { state: 'NONE' },
        after: { state: request.state },
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'created',
          aggregateId: request.id,
          data,
          event: {
            eventType: 'ACCOUNT_DELETION_REQUESTED',
            aggregateType: 'deletion_request',
            aggregateId: request.id,
            facts: {
              deletion_request_id: request.id,
              user_id: actor.userId,
              requested_at: iso(request.requestedAt),
            },
          },
        },
      );
    },
  );
}

export function cancelAccountDeletion(
  runtime: CommandRuntime,
  tx: Transaction,
  input: AccountDeletionInput,
): Promise<CommandResult<DeletionRequestDto>> {
  return observe(
    runtime,
    { operation: 'CancelAccountDeletion', aggregateType: 'deletion_request' },
    async () => {
      if (!isRecord(input)) throw new TypeError('CancelAccountDeletion: input must be an object');
      const actor = assertUserActor(input.actor, 'CancelAccountDeletion');
      readBody(input.body, []);
      await lockedUser(runtime, tx, actor.userId);
      const open = await runtime.store.findOpenDeletionRequest(tx, actor.userId, true);
      if (open === undefined) throw new AppError(IDENTITY_DELETION_REQUEST_NOT_FOUND);
      if (open.state !== 'REQUESTED') throw new AppError(IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE);
      const cancelled = await runtime.store.cancelDeletionRequest(tx, {
        id: open.id,
        cancelledAt: runtime.clock(),
      });
      if (cancelled === undefined) throw new AppError(IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE);
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.deletion_request.cancel',
        resource: { type: 'deletion_request', id: cancelled.id },
        before: { state: open.state },
        after: { state: cancelled.state },
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'changed',
          aggregateId: cancelled.id,
          data: deletionRequestDto(cancelled),
          event: {
            eventType: 'ACCOUNT_DELETION_CANCELLED',
            aggregateType: 'deletion_request',
            aggregateId: cancelled.id,
            facts: {
              deletion_request_id: cancelled.id,
              user_id: actor.userId,
              cancelled_at: iso(cancelled.cancelledAt ?? runtime.clock()),
            },
          },
        },
      );
    },
  );
}
