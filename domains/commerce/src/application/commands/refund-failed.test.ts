import type { ClosedCallRead } from '@fixora/platform-payments';
import { describe, expect, test } from 'vitest';

import type { Refund } from '../../domain/aggregates/model.js';
import { showsRecordedFailed } from './refund-failed.js';

/** G-COM-005-37: only a read of exactly the recorded refund says that it failed. */
describe('a read that shows a recorded refund as failed', () => {
  const recorded = { status: 'COMPLETED', providerReference: 're_1' } as Refund;
  const read = (finding: ClosedCallRead['finding'], providerReference: string | null) =>
    ({
      finding,
      fact: providerReference === null ? null : { providerReference },
    }) as ClosedCallRead;

  test('that refund, declined', () => {
    expect(showsRecordedFailed(read('DECLINED', 're_1'), recorded)).toBe(true);
  });

  test.each([
    ['another refund', read('DECLINED', 're_2'), recorded],
    ['paid', read('SUCCEEDED', 're_1'), recorded],
    ['nothing', read('NOTHING', null), recorded],
    ['no read', undefined, recorded],
    [
      'a refund that is not recorded as paid',
      read('DECLINED', 're_1'),
      { ...recorded, status: 'REQUESTED' as const },
    ],
    [
      'a record without a reference',
      read('DECLINED', null),
      { ...recorded, providerReference: null },
    ],
  ])('not: %s', (_name, shown, refund) => {
    expect(showsRecordedFailed(shown, refund)).toBe(false);
  });
});
