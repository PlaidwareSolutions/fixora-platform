import type { ApiResult, TechniciansResponse } from '@fixora/api-client';

/** More pages than any company has; it only stops a list that never ends. */
const MOST_PAGES = 50;

/** Every page of a company's technicians as one answer; a page that fails is the answer. */
export async function everyTechnician(
  read: (after: string | null) => Promise<ApiResult<TechniciansResponse>>,
): Promise<ApiResult<TechniciansResponse>> {
  const first = await read(null);
  if (!first.ok) return first;
  const technicians = [...first.data.technicians];
  let next = first.data.next_after;
  for (let page = 1; next !== null && page < MOST_PAGES; page += 1) {
    const more = await read(next);
    if (!more.ok) return more;
    technicians.push(...more.data.technicians);
    next = more.data.next_after;
  }
  return { ...first, data: { ...first.data, technicians, next_after: next } };
}
