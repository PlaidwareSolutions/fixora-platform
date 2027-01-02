import { CLIENT_STATES } from '@fixora/api-client';

import type { ViewState } from '../../components/state-view';
import type { NextStep } from '../../components/result/result-views';
import type { Outcome as RequestOutcome } from '../booking/request-view';
import type { FailureReason } from '../capture/flow';
import type { OutcomeView } from '../diagnose/outcome';
import type { KeptRejection } from '../offline/kept-reads';
import type { KeptMode } from '../offline/kept-state';
import type { ReportToken } from '../property-dashboard/provenance';
import type { Rejection as LocalStateRejection } from '../pwa/local-state';
import type { InstallOffer } from '../pwa/install-controller';
import type { ResultKind } from '../result/use-result';
import type { StatusStep } from '../status/steps';

/**
 * FIX-HO-020 D-5 (precedent FIX-TECH-019 D-5): the closed vocabularies of the `state` and `code`
 * fields. A value outside them drops the whole report, so no word a person typed, no address and no
 * identifier can ride in either field, whatever a call site passes. Each list that mirrors a type of
 * the app is checked against that type at compile time (`Exhaustive`), so a new state or code of the
 * app cannot be forgotten here without the typecheck failing.
 *
 * No server error code is a value here (unlike the technician app): `api_failed` names the failure's
 * KIND and the client state only (D-7), so no upper-case string the server or a person could shape
 * ever needs to pass.
 */

type Exhaustive<T, L extends readonly unknown[]> = [Exclude<T, L[number]>] extends [never]
  ? true
  : false;

const VIEW_ONLY = [
  'loading',
  'empty',
  'sign_in_unavailable',
  'code_expired',
  'code_wrong',
  'password_refused',
] as const;
const viewComplete: Exhaustive<ViewState, [...typeof CLIENT_STATES, ...typeof VIEW_ONLY]> = true;

/** FIX-HO-005: why an upload failed (`upload_failed`). */
const UPLOAD_FAILURES = [
  'consent_required',
  'safety_denied',
  'limit',
  'not_editable',
  'offline',
  'unavailable',
  'session',
  'storage',
  'mismatch',
  'attempts_exhausted',
  'cancelled',
  'unconfirmed',
  'unexpected',
] as const satisfies readonly FailureReason[];
const uploadComplete: Exhaustive<FailureReason, typeof UPLOAD_FAILURES> = true;

/** FIX-HO-005: which consent was granted, which permission was refused. */
const CAPTURE = ['media_capture', 'audio_narration', 'camera', 'microphone'] as const;

/** FIX-HO-004: the safety outcome shown (`diagnostic_safety_shown`), never the notice words. */
type SafetyOutcome = Exclude<OutcomeView, { kind: 'neutral' }>['outcome'];
const SAFETY = ['allow', 'review', 'deny'] as const satisfies readonly SafetyOutcome[];
const safetyComplete: Exhaustive<SafetyOutcome, typeof SAFETY> = true;

/** FIX-HO-006: the analysis step the server stated (the contract's closed enum). */
const STEPS = [
  'NOT_SENT',
  'MORE_EVIDENCE',
  'RECEIVED',
  'PROCESSING',
  'ANALYSING',
  'WAITING_FOR_PERSON',
  'WITH_A_PERSON',
  'PREPARING_RESULT',
  'READY',
  'STOPPED',
  'CANCELLED',
] as const satisfies readonly StatusStep[];
const stepsComplete: Exhaustive<StatusStep, typeof STEPS> = true;

/** FIX-HO-007: the result screen's kind, the safety text shown, the next step chosen. */
const RESULT = ['ready', 'not_ready', 'stopped'] as const satisfies readonly ResultKind[];
const resultComplete: Exhaustive<ResultKind, typeof RESULT> = true;
const RESULT_SAFETY = ['standing', 'stop'] as const;
const NEXT = ['support', 'progress', 'capture'] as const satisfies readonly NextStep[];
const nextComplete: Exhaustive<NextStep, typeof NEXT> = true;

/** FIX-HO-008, FIX-HO-009: the booking offer, the send, the request's outcome. */
const BOOKING = ['offered', 'sent'] as const;
const REQUEST = [
  'matching',
  'manual',
  'none',
  'cancelled',
  'assigned',
  'scheduled',
  'neutral',
] as const satisfies readonly RequestOutcome[];
const requestComplete: Exhaustive<RequestOutcome, typeof REQUEST> = true;

/** FIX-HO-003: a fact's drift token (`provenance_unknown`), never the fact. */
const PROVENANCE = [
  'category',
  'status',
  'source_type',
  'mismatch',
] as const satisfies readonly ReportToken[];
const provenanceComplete: Exhaustive<ReportToken, typeof PROVENANCE> = true;

/** FIX-HO-002: the zone check's outcome; FIX-HO-015: the history list; FIX-HO-019: the kept kinds. */
const ZONE = ['in_area', 'out_of_area', 'unavailable'] as const;
const HISTORY = ['entries', 'empty'] as const;
const KEPT_KINDS = ['property', 'history'] as const;

/** Every `state` a report may carry. */
export const REPORT_STATES: ReadonlySet<string> = new Set<string>([
  ...CLIENT_STATES,
  ...VIEW_ONLY,
  ...UPLOAD_FAILURES,
  ...CAPTURE,
  ...SAFETY,
  ...STEPS,
  ...RESULT,
  ...RESULT_SAFETY,
  ...NEXT,
  ...BOOKING,
  ...REQUEST,
  ...PROVENANCE,
  ...ZONE,
  ...HISTORY,
  ...KEPT_KINDS,
]);

/** FIX-HO-018: the install offer shown or dismissed, and the update flow's codes. */
type ShownOffer = Exclude<InstallOffer, 'none'>;
const INSTALL = ['prompt', 'ios_instructions', 'offer', 'browser_prompt', 'prompt_failed'] as const;
const installComplete: Exhaustive<ShownOffer, typeof INSTALL> = true;
const UPDATE = [
  'offered',
  'register_rejected',
  'no_registration',
  'update_check_failed',
  'worker_redundant',
  'takeover_timeout',
  'reload_retried',
  'message_failed',
  'unregister_failed',
] as const;
const LOCAL_STATE = [
  'unknown_version',
  'malformed',
] as const satisfies readonly LocalStateRejection[];
const localComplete: Exhaustive<LocalStateRejection, typeof LOCAL_STATE> = true;

/** FIX-HO-019: a kept record refused, the panel's mode, a clear the browser refused. */
const KEPT = [
  'unknown_version',
  'malformed',
  'another_person',
  'checking',
  'offline',
  'refused',
] as const satisfies readonly (KeptRejection | KeptMode | 'refused')[];
const keptComplete: Exhaustive<KeptRejection | KeptMode, typeof KEPT> = true;

/** FIX-HO-020 (`telemetry/field-telemetry.ts`): runtime errors, the switch, the failure kinds. */
const FIELD = [
  'uncaught_error',
  'unhandled_rejection',
  'service_worker_on',
  'service_worker_off',
  'api',
  'network',
  'timeout',
  'malformed',
] as const;

/** Every `code` a report may carry. */
export const REPORT_CODES: ReadonlySet<string> = new Set<string>([
  ...INSTALL,
  ...UPDATE,
  ...LOCAL_STATE,
  ...KEPT,
  ...FIELD,
]);

// the compile-time checks above are values only so that the type checker evaluates them
export const VOCABULARY_CHECKED = Object.freeze([
  viewComplete,
  uploadComplete,
  safetyComplete,
  stepsComplete,
  resultComplete,
  nextComplete,
  requestComplete,
  provenanceComplete,
  installComplete,
  localComplete,
  keptComplete,
]);
