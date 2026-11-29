import type { ApiClient, ApiFailure, ApiResult } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { isExpiredAnswer } from './use-load';

/**
 * The OWNER of this device's unresolved sends (FIX-TECH-OWNER-BIND; FIX-TECH-007 review M1): the
 * signed-in person as the server names them, `user_id` of the self read `getOrganizationMemberships`
 * (already one of the context operations, `lib/context.ts`). Never the provider's own id, never a
 * value the device made up. An answer without a person is not an owner: it is returned as a failure,
 * so a screen shows its error and nothing stored is shown or sent (fail closed).
 */
export async function loadOwner(
  api: Pick<ApiClient, 'call'>,
  correlationId: string,
): Promise<ApiResult<string>> {
  const answer = await api.call('getOrganizationMemberships', { correlationId });
  if (!answer.ok) return answer;
  const id: unknown = answer.data.user_id;
  if (typeof id !== 'string' || id === '') {
    return { ok: false, failure: { kind: 'malformed', status: answer.status, correlationId } };
  }
  return { ...answer, data: id };
}

/** What a re-read of the owner says about a stored send, just before it is sent. */
export type OwnerCheck =
  /** The server names the person who made the stored send: it may go out. */
  | { readonly kind: 'same' }
  /** The server names someone else: nothing is sent, the screen reads again for that person. */
  | { readonly kind: 'other'; readonly ownerId: string }
  /** The server did not say who is signed in: nothing is sent, the screen shows the error. */
  | { readonly kind: 'failed'; readonly failure: ApiFailure };

/**
 * FIX-TECH-OWNER-BIND review MINOR-1: the owner is read AGAIN immediately before every send of a
 * stored key, because the person signed in can change under a mounted screen without a sign-out
 * the app sees (an expired session renewed by someone else while the provider cannot name either
 * person). Only `same` lets the send go out (fail closed).
 */
export async function checkOwner(
  api: Pick<ApiClient, 'call'>,
  session: Pick<SessionController, 'withRenewal'>,
  ownerId: string,
  correlationId: string,
): Promise<OwnerCheck> {
  const answer = await session.withRenewal(() => loadOwner(api, correlationId), isExpiredAnswer);
  if (!answer.ok) return { kind: 'failed', failure: answer.failure };
  return answer.data === ownerId ? { kind: 'same' } : { kind: 'other', ownerId: answer.data };
}

/** What a screen does when the owner check stops a send (review: neither branch can fall through to it). */
export interface OwnerRefusal {
  /** The server names someone else: read the screen again for them. */
  readonly other: (ownerId: string) => void;
  /** The server did not say who is signed in: the screen's ordinary error. */
  readonly failed: (failure: ApiFailure) => void;
}

/**
 * The gate every send of a stored key goes through: `true` only when the server names the stored
 * entry's owner right now; otherwise the matching refusal runs and `false` is returned, so the
 * caller's only move is to return (nothing is sent).
 */
export async function ownerAllows(
  api: Pick<ApiClient, 'call'>,
  session: Pick<SessionController, 'withRenewal'>,
  ownerId: string,
  correlationId: string,
  refuse: OwnerRefusal,
): Promise<boolean> {
  const who = await checkOwner(api, session, ownerId, correlationId);
  if (who.kind === 'same') return true;
  if (who.kind === 'other') refuse.other(who.ownerId);
  else refuse.failed(who.failure);
  return false;
}
