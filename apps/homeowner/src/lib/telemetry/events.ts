/**
 * FIX-HO-020 D-3 (precedent FIX-TECH-019 D-3): the catalog of every event the homeowner app may
 * report. The reporter drops a name that is not here, a name reported with the other kind, and a
 * report carrying an optional field outside its row (fails closed: an unbuilt feature cannot emit by
 * accident). `telemetry-scan.test.ts` compares this catalog with every name the source reports, both
 * ways, and with the event catalogue document (`docs/implementation/FIX-HO-020-event-catalogue.md`).
 *
 * What NO event carries (OD-W7-21 option A, enforced by the field checks of `reporting.ts`): an
 * address, ZIP code or any location; any words a person typed or Fixora stored (answers, findings,
 * scope, a statement of a problem, feedback answers, notice text, names); any id of a person,
 * household, property, case, request, work order, change, review, equipment item, upload or market;
 * an email, phone number, credential, token, sign-in session, provider subject, idempotency key or
 * signed link; an error message, stack or cause; a price or amount; a time or duration. Server
 * canonical events, not these reports, decide booking, approval, sign-off and payment truth
 * (Homeowner App Specification section 15).
 */

export type EventKind = 'funnel' | 'error';

/**
 * The optional fields an event may carry beyond kind, name, route and the app's stamp (app,
 * version, session). Enforced by the reporter.
 */
export type EventField = 'correlationId' | 'state' | 'code' | 'operation';

export interface EventEntry {
  readonly kind: EventKind;
  /** What the event means, in one line. */
  readonly means: string;
  readonly fields: readonly EventField[];
}

const funnel = (means: string, ...fields: EventField[]): EventEntry =>
  Object.freeze({ kind: 'funnel', means, fields: Object.freeze(fields) });
const error = (means: string, ...fields: EventField[]): EventEntry =>
  Object.freeze({ kind: 'error', means, fields: Object.freeze(fields) });

export const TELEMETRY_EVENTS = Object.freeze({
  // FIX-HO-001, FIX-HO-021: sign-in, sign-up, reset, passkeys
  sign_in_started: funnel('the sign-in ceremony began'),
  sign_in_completed: funnel('the sign-in ceremony ended signed in'),
  sign_in_failed: error('the sign-in ceremony failed', 'state'),
  sign_up_started: funnel('a sign-up began'),
  verification_sent: funnel('Fixora sent a verification code'),
  email_verification_completed: funnel('Fixora verified the account'),
  reset_requested: funnel('a password reset was requested'),
  reset_completed: funnel('Fixora completed a password reset'),
  passkey_registered: funnel('Fixora registered a passkey'),
  passkey_removed: funnel('Fixora removed a passkey'),
  terms_accepted_viewed: funnel('Fixora recorded the terms acceptance'),
  household_created_viewed: funnel('Fixora created the household', 'correlationId'),
  // FIX-HO-002: property onboarding
  property_onboarding_started: funnel('the property onboarding began'),
  zone_check_completed: funnel('the service-area check answered', 'state'),
  property_created_viewed: funnel('Fixora created the property', 'correlationId'),
  equipment_step_completed: funnel('the equipment step ended with equipment added'),
  equipment_step_skipped: funnel('the equipment step ended with nothing added'),
  waitlist_offer_viewed: funnel('the waitlist was offered (out of area)'),
  waitlist_joined_viewed: funnel('Fixora recorded the waitlist entry'),
  // FIX-HO-003: property dashboard
  property_dashboard_viewed: funnel('the property dashboard loaded'),
  equipment_list_viewed: funnel('the equipment list loaded'),
  fact_provenance_viewed: funnel("a fact's provenance was opened"),
  provenance_unknown: error('a fact carried a provenance value the app does not know', 'state'),
  // FIX-HO-004: diagnostic intake (spec section 15 `diagnosis_started`)
  diagnostic_started: funnel('Fixora created a diagnostic case', 'correlationId'),
  diagnostic_question_answered: funnel('Fixora saved an intake answer'),
  diagnostic_safety_shown: funnel('the safety outcome was shown', 'state'),
  // FIX-HO-005: capture and upload (spec `media_capture_started/completed`, `upload_failed`)
  capture_consent_granted: funnel('Fixora recorded a media consent', 'state'),
  capture_permission_denied: funnel('the browser refused the camera or microphone', 'state'),
  upload_started: funnel('an upload began'),
  upload_retried: funnel('an upload was tried again'),
  upload_confirmed: funnel('Fixora confirmed an upload'),
  upload_failed: funnel('an upload did not complete (media failure)', 'state'),
  capture_submitted: funnel('Fixora accepted the case for analysis', 'correlationId'),
  // FIX-HO-006: progress
  diagnostic_status_viewed: funnel('the analysis step was shown', 'state'),
  diagnostic_status_recovered: funnel('the status read recovered after a failure', 'state'),
  // FIX-HO-007: result (spec `diagnosis_result_viewed`)
  diagnostic_result_viewed: funnel('the result screen was shown', 'state'),
  diagnostic_result_safety_shown: funnel('the safety text of the result was shown', 'state'),
  diagnostic_result_next_step: funnel('a next step was chosen on the result', 'state'),
  // FIX-HO-008, FIX-HO-009: service request (spec `service_request_started/completed`)
  booking_offer_viewed: funnel('the booking offer was shown', 'state'),
  booking_request_sent: funnel('Fixora created the service request', 'state', 'correlationId'),
  booking_outcome_viewed: funnel("the request's outcome was shown", 'state'),
  // FIX-HO-010: reschedule and cancel on the tracking page (the id of the command Fixora answered)
  appointment_rescheduled: funnel('Fixora recorded a reschedule', 'correlationId'),
  appointment_cancelled: funnel('Fixora recorded a cancellation', 'correlationId'),
  request_cancelled: funnel('Fixora cancelled a whole request', 'correlationId'),
  // FIX-HO-012 (emitted by FIX-HO-020): scope change (spec `scope_change_viewed/approved/rejected`)
  scope_change_viewed: funnel('the scope-change page showed a change waiting'),
  scope_change_approved: funnel('Fixora recorded the approval of a change', 'correlationId'),
  scope_change_rejected: funnel('Fixora recorded that a change was declined', 'correlationId'),
  // FIX-HO-014 (emitted by FIX-HO-020): sign-off and feedback (spec `service_signed_off`, `review_submitted`)
  service_signed_off: funnel("Fixora recorded the homeowner's sign-off", 'correlationId'),
  review_submitted: funnel('Fixora recorded the feedback answers', 'correlationId'),
  // FIX-HO-013: the payment page (spec `payment_ui_opened`); never a payment outcome, no field
  payment_ui_opened: funnel('the payment page showed the payment of a work order'),
  // FIX-HO-015: service history
  service_history_viewed: funnel('the service history loaded', 'state'),
  // FIX-HO-018: install and update (spec `pwa_install_prompt_shown/accepted`)
  pwa_install_prompt_shown: funnel('the install offer was shown', 'code'),
  pwa_install_prompt_accepted: funnel('the person accepted the browser install prompt'),
  pwa_install_prompt_dismissed: funnel('the install offer or prompt was dismissed', 'code'),
  pwa_install_prompt_failed: error('the browser install prompt failed', 'code'),
  pwa_update_available: funnel('a new build is ready'),
  pwa_update_applied: funnel('the person applied a new build', 'code'),
  pwa_registration_failed: error('the service worker did not register', 'code'),
  pwa_update_failed: error('an update check or takeover failed', 'code'),
  local_state_rejected: error('device state of another build was rejected', 'code'),
  // FIX-HO-019: offline
  network_offline: funnel('the browser reported the device offline'),
  network_online: funnel('the browser reported the device online'),
  kept_read_shown: funnel('a kept read was shown', 'state', 'code'),
  kept_read_rejected: error('a kept record was refused', 'code'),
  kept_read_clear_failed: error('the browser refused to clear the kept reads', 'code'),
  // every screen: reads
  load_failed: error("a screen's server read failed", 'state', 'correlationId'),
  // FIX-HO-020: observability (Homeowner App Specification section 20; `field-telemetry.ts`)
  api_failed: error(
    'an API call failed (not an abort)',
    'operation',
    'code',
    'state',
    'correlationId',
  ),
  runtime_error: error('an uncaught error or unhandled rejection in the page', 'code'),
  feature_flag_exposed: funnel('the page loaded with the service worker switch on or off', 'code'),
} satisfies Record<string, EventEntry>);

export type EventName = keyof typeof TELEMETRY_EVENTS;

/** The catalog entry of a name, or undefined (an own key only: `toString` is not an event). */
export function eventOf(name: string): EventEntry | undefined {
  return Object.prototype.hasOwnProperty.call(TELEMETRY_EVENTS, name)
    ? (TELEMETRY_EVENTS as Readonly<Record<string, EventEntry>>)[name]
    : undefined;
}
