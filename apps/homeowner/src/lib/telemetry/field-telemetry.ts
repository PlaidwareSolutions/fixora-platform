import { type ApiClient, classifyFailure } from '@fixora/api-client';

import { currentRoute } from './route-template';

/**
 * FIX-HO-020 D-7, D-8 (precedent FIX-TECH-019 D-7, D-8): the page-wide telemetry of the homeowner
 * app, composed once in `app-context.tsx`, outside every screen (Homeowner App Specification section
 * 20: API failures, correlation ids, runtime errors, feature-flag exposure). Each report goes through
 * the strict reporter (`reporting.ts`), which stamps the app, version and page-load session and turns
 * the route into its page template.
 *
 * Nothing here reads a message, a stack, a body, a server error code, a header other than the
 * correlation id the call already holds, a position or a timing (OD-W7-21 option A; FIX-OBS-002 D5).
 */

export type TelemetryReport = (fields: Readonly<Record<string, string>>) => void;

/**
 * The API client the screens use, observed: every failed call (an abort excepted: the screen was
 * left) reports `api_failed` with the operation id, the failure's KIND (`api`, `network`, `timeout`
 * or `malformed`; never the server's code), the client state and the correlation id THE CALL SENT
 * (the failure carries it). A success reports nothing. The answer is returned unchanged, and a
 * reporting fault never reaches the caller.
 */
export function observeApi(
  api: ApiClient,
  report: TelemetryReport,
  route: () => string = currentRoute,
): ApiClient {
  const call: ApiClient['call'] = async (operation, input) => {
    const answer = await api.call(operation, input);
    if (!answer.ok && answer.failure.kind !== 'aborted') {
      try {
        report({
          kind: 'error',
          name: 'api_failed',
          route: route(),
          operation,
          code: answer.failure.kind,
          state: classifyFailure(answer.failure),
          correlationId: answer.failure.correlationId,
        });
      } catch {
        // telemetry never fails the call it observes
      }
    }
    return answer;
  };
  return Object.freeze({ call });
}

/** The window events the page telemetry listens to. */
export interface TelemetryTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface PageTelemetryOptions {
  readonly report: TelemetryReport;
  /** The deploy switch of FIX-HO-018 (`SERVICE_WORKER_ENABLED`), the one feature flag of the app. */
  readonly serviceWorkerEnabled: boolean;
  readonly route?: () => string;
}

/**
 * Starts the page-wide reports: `feature_flag_exposed` once, and `runtime_error` for an uncaught
 * error or an unhandled rejection (the code only: never the message, stack, file or line). Network
 * transitions are FIX-HO-019's `network_offline` / `network_online` (`offline/network.ts`). Returns
 * the stop function.
 */
export function startPageTelemetry(
  target: TelemetryTarget,
  options: PageTelemetryOptions,
): () => void {
  const route = options.route ?? currentRoute;
  const send = (fields: Readonly<Record<string, string>>): void => {
    try {
      options.report({ ...fields, route: route() });
    } catch {
      // telemetry never breaks the page
    }
  };
  send({
    kind: 'funnel',
    name: 'feature_flag_exposed',
    code: options.serviceWorkerEnabled ? 'service_worker_on' : 'service_worker_off',
  });
  const listeners: readonly (readonly [string, () => void])[] = [
    [
      'error',
      () => {
        send({ kind: 'error', name: 'runtime_error', code: 'uncaught_error' });
      },
    ],
    [
      'unhandledrejection',
      () => {
        send({ kind: 'error', name: 'runtime_error', code: 'unhandled_rejection' });
      },
    ],
  ];
  for (const [type, listener] of listeners) target.addEventListener(type, listener);
  return () => {
    for (const [type, listener] of listeners) target.removeEventListener(type, listener);
  };
}
