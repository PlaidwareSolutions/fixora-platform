import type { ApiClient, ApiResult } from '@fixora/api-client';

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
