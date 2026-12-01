import { CLIENT_STATES } from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import type { CompletionSettled } from '../completion';
import type { Problem } from '../evidence';
import type { LocalStateRejection } from '../pwa/local-state';
import { ABANDON_STAGES } from './abandonment';
import { SERVER_CODES_BY_OPERATION } from './server-codes';

/**
 * FIX-TECH-019 D-5: the closed vocabularies of the `state` and `code` fields. A value outside them
 * drops the report, so no word a person typed can ride in either field. Each list is checked
 * against its source type at compile time (`Exhaustive`), so a new state or code of the app cannot
 * be forgotten here without the typecheck failing, and `telemetry-scan.test.ts` checks the codes
 * the FIX-TECH-015 modules report.
 */

type Exhaustive<T, L extends readonly unknown[]> = [Exclude<T, L[number]>] extends [never]
  ? true
  : false;

const VIEW_ONLY = ['loading', 'empty', 'sign_in_unavailable', 'code_expired'] as const;
const viewComplete: Exhaustive<ViewState, [...typeof CLIENT_STATES, ...typeof VIEW_ONLY]> = true;

/** The evidence upload problems (`lib/evidence.ts`), the state of `evidence_upload_failed`. */
const UPLOAD_PROBLEMS = [
  'not_accepted',
  'not_set_up',
  'file_refused',
  'not_now',
  'forbidden',
  'refused',
  'not_stored',
  'start_over',
  'not_taken',
  'unknown',
  'upload_failed',
  'offline',
  'failed',
] as const satisfies readonly Problem[];
const problemsComplete: Exhaustive<Problem, typeof UPLOAD_PROBLEMS> = true;

/** The completion answers (`lib/completion.ts`), the state of `completion_confirmed` and `_refused`. */
const COMPLETION = [
  'completed',
  'not_met',
  'unconfigured',
  'changed',
  'forbidden',
  'key_reused',
  'invalid',
  'not_taken',
  'unconfirmed',
  'refused',
  'failed',
] as const satisfies readonly CompletionSettled['kind'][];
const completionComplete: Exhaustive<CompletionSettled['kind'], typeof COMPLETION> = true;

const LOCAL_STATE = [
  'unknown_version',
  'malformed',
  'unreadable_operation',
  'unknown_key',
  'storage_refused',
] as const satisfies readonly LocalStateRejection[];
const localStateComplete: Exhaustive<LocalStateRejection, typeof LOCAL_STATE> = true;

/** Every `state` a report may carry: client and view states, upload problems, completion answers. */
export const REPORT_STATES: ReadonlySet<string> = new Set<string>([
  ...CLIENT_STATES,
  ...VIEW_ONLY,
  ...UPLOAD_PROBLEMS,
  ...COMPLETION,
]);

/** The FIX-TECH-015 update codes (`lib/pwa/update-controller.ts`, `replay-gate.ts`). */
const PWA_CODES = [
  'offered',
  'register_rejected',
  'no_registration',
  'update_check_failed',
  'worker_redundant',
  'takeover_timeout',
  'reload_retried',
  'message_failed',
  'unregister_failed',
  'stale_build',
] as const;

/** The FIX-TECH-019 codes (`telemetry/field-telemetry.ts`) and the failure kinds of `api_failed`. */
const FIELD_CODES = [
  'uncaught_error',
  'unhandled_rejection',
  'service_worker_on',
  'service_worker_off',
  'network',
  'timeout',
  'malformed',
  // a server code the contract does not declare for the operation (review M-1): reported as this
  'undeclared_code',
] as const;

/** Every app-defined `code` a report may carry. */
export const REPORT_CODES: ReadonlySet<string> = new Set<string>([
  ...PWA_CODES,
  ...LOCAL_STATE,
  ...FIELD_CODES,
  // FIX-TECH-019 Part 2 D-2: the abandonment stages (reserved to `workflow_abandoned`)
  ...ABANDON_STAGES,
]);

const SERVER_CODES: ReadonlySet<string> = new Set(Object.values(SERVER_CODES_BY_OPERATION).flat());

/**
 * Review M-1: a server error code passes only when the contract declares it: for the operation the
 * report names, from that operation's own list; with no operation, from the union of the lists of
 * the operations this app calls. Any other upper-case string (a ZIP, a name, a serial number) fails.
 */
export function isServerCode(code: string, operation?: string): boolean {
  if (operation === undefined) return SERVER_CODES.has(code);
  return Object.prototype.hasOwnProperty.call(SERVER_CODES_BY_OPERATION, operation)
    ? (SERVER_CODES_BY_OPERATION[operation] ?? []).includes(code)
    : false;
}

// the compile-time checks above are values only so that the type checker evaluates them
export const VOCABULARY_CHECKED = Object.freeze([
  viewComplete,
  problemsComplete,
  completionComplete,
  localStateComplete,
]);
