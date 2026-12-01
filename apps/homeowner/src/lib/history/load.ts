import type { ApiClient } from '@fixora/api-client';

import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { type HistoryEntry, parseHistoryPage } from './read';

/**
 * The history screen's read (FIX-HO-015 plan D-11): the only caller of `listServiceHistory`, pinned
 * by the source scan. The property is read first for its time zone (the instants are shown in it,
 * FIX-HO-003 D5), then the history from its first page up to `pages` pages, following `next_after`,
 * on every load: "Show older work" raises `pages`, a new load key, so every page shown is read
 * afresh. This read stores nothing; FIX-HO-019 keeps the text the screen showed (`lib/offline/kept-reads.ts`, OD-W7-20 A).
 */
export type HistoryView =
  | {
      readonly kind: 'list';
      readonly zone: string | null;
      readonly entries: readonly HistoryEntry[];
      /** The server says there is a next page. */
      readonly more: boolean;
    }
  | { readonly kind: 'unreadable' };

export async function loadServiceHistory(
  api: Pick<ApiClient, 'call'>,
  propertyId: string,
  pages: number,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<HistoryView>> {
  const options = { correlationId, ...(signal === undefined ? {} : { signal }) };
  const property = await api.call('getProperty', { params: { propertyId }, ...options });
  if (!property.ok) return property;
  const entries: HistoryEntry[] = [];
  let after: string | null = null;
  for (let page = 0; page < Math.max(1, pages); page += 1) {
    const answer = await api.call('listServiceHistory', {
      params: { propertyId },
      query: after === null ? {} : { after },
      ...options,
    });
    if (!answer.ok) return answer;
    const parsed = parseHistoryPage(answer.data, propertyId);
    if (parsed.kind === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
    entries.push(...parsed.page.entries);
    after = parsed.page.nextAfter;
    if (after === null) break;
  }
  return {
    ok: true,
    data: {
      kind: 'list',
      zone: property.data.geography.time_zone,
      entries: Object.freeze(entries),
      more: after !== null,
    },
  };
}
