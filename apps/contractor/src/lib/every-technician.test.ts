import type { ApiResult, TechniciansResponse } from '@fixora/api-client';
import { describe, expect, it, vi } from 'vitest';

import { everyTechnician } from './every-technician';

const page = (ids: readonly string[], next: string | null) =>
  ({
    ok: true,
    data: { contractor_id: 'c', technicians: ids.map((id) => ({ id })), next_after: next },
  }) as unknown as ApiResult<TechniciansResponse>;
const ids = (answer: ApiResult<TechniciansResponse>) =>
  answer.ok ? answer.data.technicians.map(({ id }) => id) : undefined;

describe('every technician of a company', () => {
  it('reads page after page, in order, until there is no next one', async () => {
    const read = vi
      .fn<(after: string | null) => Promise<ApiResult<TechniciansResponse>>>()
      .mockResolvedValueOnce(page(['a', 'b'], 'b'))
      .mockResolvedValueOnce(page(['c'], null));
    expect(ids(await everyTechnician(read))).toEqual(['a', 'b', 'c']);
    expect(read.mock.calls).toEqual([[null], ['b']]);
  });

  it('is a failed read when one page fails: no list that looks complete and is not', async () => {
    const failed = {
      ok: false,
      failure: { kind: 'network' },
    } as unknown as ApiResult<TechniciansResponse>;
    const read = vi
      .fn<(after: string | null) => Promise<ApiResult<TechniciansResponse>>>()
      .mockResolvedValueOnce(page(['a'], 'a'))
      .mockResolvedValueOnce(failed);
    expect(await everyTechnician(read)).toBe(failed);
  });
});
