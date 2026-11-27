import type { ApiClient, ApiFailure } from '@fixora/api-client';

import { ROUTES } from '../routes';
import type { LoadAnswer } from '../property-dashboard/use-revalidating-load';
import type { RecordTarget } from './links';
import { type ParsedPage, parseInboxPage, parseUnreadCount } from './read';

/**
 * The inbox's reads (FIX-HO-017 D-5, D-7, D-8): the one module that calls `listNotifications`,
 * `getUnreadNotificationCount` and the two record reads of an "Open". Each is one function of the
 * API client so its calls are pinned by `load.test.ts`. Nothing here decides anything the server
 * did not say.
 */
type Caller = Pick<ApiClient, 'call'>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One page: page one sends no `after` and no `limit` (the server's 50); an older page sends `after`. */
export async function loadInboxPage(
  api: Caller,
  after: string | null,
  correlationId: string,
  signal?: AbortSignal,
): Promise<LoadAnswer<ParsedPage>> {
  const answer = await api.call('listNotifications', {
    query: after === null ? {} : { after },
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  });
  if (!answer.ok) return answer;
  return { ok: true, data: parseInboxPage(answer.data) };
}

/** The badge's read: the count, or undefined when it failed or cannot be read (D-7: no number). */
export async function loadUnreadCount(
  api: Caller,
  correlationId: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const answer = await api.call('getUnreadNotificationCount', {
    correlationId,
    ...(signal === undefined ? {} : { signal }),
  });
  return answer.ok ? parseUnreadCount(answer.data) : undefined;
}

/**
 * Where "Open" goes for a notice (D-5): a direct route, or the request page of the appointment or
 * work order after one read. A failed read is returned as it is (the screen shows the shared
 * failure); an answer without a readable service request is `undefined` (nowhere to go).
 */
export type Resolved =
  | { readonly ok: true; readonly data: string | undefined }
  | { readonly ok: false; readonly failure: ApiFailure };

export async function resolveTarget(
  api: Caller,
  target: RecordTarget,
  correlationId: string,
  signal?: AbortSignal,
): Promise<Resolved> {
  if (target.kind === 'none') return { ok: true, data: undefined };
  if (target.kind === 'route') return { ok: true, data: target.href };
  const extra = signal === undefined ? {} : { signal };
  const answer =
    target.kind === 'appointment'
      ? await api.call('getAppointment', {
          params: { appointmentId: target.id },
          correlationId,
          ...extra,
        })
      : await api.call('getWorkOrder', {
          params: { workOrderId: target.id },
          correlationId,
          ...extra,
        });
  if (!answer.ok) return answer;
  const data = answer.data as unknown;
  const id =
    typeof data === 'object' && data !== null && Object.hasOwn(data, 'id')
      ? (data as { id: unknown }).id
      : undefined;
  const requestId =
    typeof data === 'object' && data !== null && Object.hasOwn(data, 'service_request_id')
      ? (data as { service_request_id: unknown }).service_request_id
      : undefined;
  // the answer must be the record that was asked for, naming a service request
  if (typeof id !== 'string' || id.toLowerCase() !== target.id.toLowerCase()) {
    return { ok: true, data: undefined };
  }
  if (typeof requestId !== 'string' || !UUID.test(requestId)) return { ok: true, data: undefined };
  return { ok: true, data: ROUTES.diagnoseRequest(requestId) };
}
