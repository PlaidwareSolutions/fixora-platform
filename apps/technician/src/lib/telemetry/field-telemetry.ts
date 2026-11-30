import { type ApiClient, type ApiFailure, classifyFailure } from '@fixora/api-client';

import { routeTemplate } from './route-template';
import { isServerCode } from './vocabulary';

/**
 * FIX-TECH-019 D-7, D-8: the field telemetry of the technician app, composed once in `app-context`,
 * outside every screen. Each report goes through the strict reporter (`reporting.ts`), which adds
 * the app, the build id and the network state, and turns the route into its page template.
 *
 * Nothing here reads a message, a stack, a body, a header other than the correlation id the call
 * already holds, a position or a timing (OD-W5-16 option A; FIX-OBS-002 D5).
 */

export type FieldReport = (fields: Readonly<Record<string, string>>) => void;

/** The route of the page now, as a template (the reporter would template it anyway). */
export function currentRoute(): string {
  if (typeof window === 'undefined') return '/';
  return routeTemplate(window.location.pathname) ?? 'unmatched';
}

/** The stable code of a failure: the server's own code, or the failure's kind when none came back. */
function codeOf(failure: ApiFailure, operation: string): string {
  if (failure.kind !== 'api') return failure.kind;
  // review M-1: only a code the contract declares for this operation; any other is named as such
  return isServerCode(failure.code, operation) ? failure.code : 'undeclared_code';
}

/**
 * The API client the screens use, observed: every failed call (an abort excepted: the screen was
 * left) reports `api_failed` with the operation id, the code, the client state and the correlation
 * id THE CALL SENT (the failure carries it, F4). A success reports nothing. The answer is returned
 * unchanged, and a reporting fault never reaches the caller.
 */
export function observeApi(
  api: ApiClient,
  report: FieldReport,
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
          code: codeOf(answer.failure, operation),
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

/** The window events the field telemetry listens to. */
export interface TelemetryTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface FieldTelemetryOptions {
  readonly report: FieldReport;
  /** The deploy switch of FIX-TECH-015 D10, the one feature flag of the app (D-8). */
  readonly serviceWorkerEnabled: boolean;
  readonly route?: () => string;
}

/**
 * Starts the page-wide reports: `feature_flag_exposed` once, `runtime_error` for an uncaught error
 * or an unhandled rejection (the code only: never the message, stack, file or line), and
 * `offline_entered` / `online_restored` on the browser's own events. Returns the stop function.
 */
export function startFieldTelemetry(
  target: TelemetryTarget,
  options: FieldTelemetryOptions,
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
    [
      'offline',
      () => {
        send({ kind: 'funnel', name: 'offline_entered' });
      },
    ],
    [
      'online',
      () => {
        send({ kind: 'funnel', name: 'online_restored' });
      },
    ],
  ];
  for (const [type, listener] of listeners) target.addEventListener(type, listener);
  return () => {
    for (const [type, listener] of listeners) target.removeEventListener(type, listener);
  };
}
