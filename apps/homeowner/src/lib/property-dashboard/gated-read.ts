import type { ApiResult } from '@fixora/api-client';

import { waitForPropertyAccess } from '../property/grant-wait';
import type { GrantWaitOptions } from '../property/grant-wait';
import type { RecentCreationStore } from '../property/recent-creation';
import type { LoadAnswer } from './use-revalidating-load';

/**
 * One read of a property resource through the bounded 404 wait (FIX-HO-003 D7, D8). The wait is
 * only for an id this tab created. Once the property has been read, the grant has arrived, so the id
 * leaves the recent-creation store: a later 404 (access revoked) is final at once and drops the data
 * instead of waiting and ending at "pending".
 */
export async function gatedRead<T>(options: {
  readonly propertyId: string;
  readonly store: Pick<RecentCreationStore, 'has' | 'remove'>;
  readonly read: () => Promise<ApiResult<T>>;
  readonly signal: AbortSignal;
  /** Called once the first read answered "not yet" for a just-created property and a retry is due. */
  readonly onRetrying?: () => void;
  readonly schedule?: GrantWaitOptions['schedule'];
}): Promise<LoadAnswer<T> | ApiResult<T>> {
  const expectGrant = options.store.has(options.propertyId);
  const outcome = await waitForPropertyAccess(
    async () => {
      const result = await options.read();
      if (
        !result.ok &&
        expectGrant &&
        result.failure.kind === 'api' &&
        result.failure.status === 404
      ) {
        options.onRetrying?.();
      }
      return result;
    },
    {
      expectGrant,
      signal: options.signal,
      ...(options.schedule === undefined ? {} : { schedule: options.schedule }),
    },
  );
  switch (outcome.kind) {
    case 'ready':
      options.store.remove(options.propertyId);
      return { ok: true, data: outcome.data };
    case 'pending':
    case 'aborted':
      return 'pending';
    default:
      return outcome.result;
  }
}
