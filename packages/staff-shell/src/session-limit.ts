import { type ApiClient, type StreamingApiClient, canOpenStreams } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { SESSION_TOO_OLD_CODE } from './access.js';
import type { NoticeStore } from './notices.js';
import type { ClientReporter } from './reporting.js';

/**
 * FIX-SEC-004 D16: when any call answers `AUTH_SESSION_TOO_OLD` (the staff session is past its 8
 * hours, ADR-0014 amendment of 2026-11-07), the app ends the session at the provider and tells the
 * person why. Nothing is kept from the old session: the sign-out cleanups drop what was typed, and
 * the next sign-in starts a new provider session, which a sign-in over the old one would not (the
 * provider adds a factor to the session it holds, and the start time stays). The answer itself is
 * returned unchanged; the server decided, this only follows it.
 *
 * A client that opens status streams keeps that (FIX-OPSW-014 D-5): a stream carries no answer to
 * judge, and a refused one is followed by the screen's own read, which this guard sees.
 */
const routeSegment = (): string =>
  typeof window === 'undefined' ? '/' : `/${window.location.pathname.split('/')[1] ?? ''}`;

export function guardSessionLimit(
  api: ApiClient,
  session: Pick<SessionController, 'signOut'>,
  notices: Pick<NoticeStore, 'raise'>,
  reporter: Pick<ClientReporter, 'report'>,
): ApiClient {
  let ending = false;
  const streams: Partial<Pick<StreamingApiClient, 'openStatusStream'>> = canOpenStreams(api)
    ? { openStatusStream: (operation, input) => api.openStatusStream(operation, input) }
    : {};
  return Object.freeze({
    ...streams,
    async call(...args: Parameters<ApiClient['call']>) {
      const result = await api.call(...args);
      if (
        !result.ok &&
        result.failure.kind === 'api' &&
        result.failure.code === SESSION_TOO_OLD_CODE &&
        !ending
      ) {
        ending = true;
        notices.raise('staff_session_limit');
        reporter.report({
          kind: 'error',
          name: 'session_limit_reached',
          route: routeSegment(),
          correlationId: result.failure.correlationId,
        });
        void session.signOut().finally(() => {
          ending = false;
        });
      }
      return result;
    },
  } as ApiClient);
}
