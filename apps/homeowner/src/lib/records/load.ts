import type { ApiClient, PropertyTwinResponse } from '@fixora/api-client';

import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import { type RecordEntry, type RecordKind, parsePage } from './read';

/**
 * The record screens' reads (FIX-HO-016 plan D-6): the only caller of `listWarranties` and
 * `listMaintenanceRecords`, pinned by the source scan. A list is read from its first page up to
 * `pages` pages, following `next_after`, on every load: "Show older entries" raises `pages`, which
 * is a new load key, so every page shown is read afresh. Nothing is cached or stored.
 */
export type RecordList =
  | {
      readonly kind: 'list';
      readonly entries: readonly RecordEntry[];
      /** The server says there is a next page. */
      readonly more: boolean;
    }
  | { readonly kind: 'unreadable' };

export async function loadRecordList(
  api: Pick<ApiClient, 'call'>,
  propertyId: string,
  kind: RecordKind,
  pages: number,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<RecordList>> {
  const entries: RecordEntry[] = [];
  let after: string | null = null;
  for (let page = 0; page < Math.max(1, pages); page += 1) {
    const input = {
      params: { propertyId },
      query: after === null ? {} : { after },
      correlationId,
      ...(signal === undefined ? {} : { signal }),
    };
    const answer =
      kind === 'warranty'
        ? await api.call('listWarranties', input)
        : await api.call('listMaintenanceRecords', input);
    if (!answer.ok) return answer;
    const parsed = parsePage(answer.data, kind, propertyId);
    if (parsed.kind === 'unreadable') return { ok: true, data: { kind: 'unreadable' } };
    entries.push(...parsed.page.entries);
    after = parsed.page.nextAfter;
    if (after === null) break;
  }
  return {
    ok: true,
    data: { kind: 'list', entries: Object.freeze(entries), more: after !== null },
  };
}

/** The center's own read: the twin, for the subject names and the property's time zone. */
export async function loadTwin(
  api: Pick<ApiClient, 'call'>,
  propertyId: string,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<PropertyTwinResponse>> {
  return api.call('getPropertyTwin', {
    params: { propertyId },
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  });
}
