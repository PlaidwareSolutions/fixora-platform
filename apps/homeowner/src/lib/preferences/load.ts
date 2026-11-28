import type { ApiClient } from '@fixora/api-client';

import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { type ParsedChoices, parseChoices } from './read';

/**
 * The preference screen's one read (FIX-HO-017 Part 2, plan D-19, D-22): the only caller of
 * `getCommunicationPreferences`, pinned by `load.test.ts`. Nothing is cached or stored.
 */
export async function loadChoices(
  api: Pick<ApiClient, 'call'>,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<ParsedChoices>> {
  const answer = await api.call('getCommunicationPreferences', {
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!answer.ok) return answer;
  return { ok: true, data: parseChoices(answer.data) };
}
