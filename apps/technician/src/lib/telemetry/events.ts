/**
 * FIX-TECH-019 D-3: the catalog of every event the technician app may report. The reporter drops a
 * name that is not here, or a name reported with the other kind (fails closed: an unbuilt feature
 * cannot emit by accident). `telemetry-scan.test.ts` compares this catalog with every name the
 * source reports, both ways, and with the table of the plan (section 3).
 *
 * What NO event carries (enforced by the field grammar of `reporting.ts`, OD-W5-16 option A): any
 * words a person typed or Fixora stored, a price, a location, coordinate or arrival estimate, any id
 * of a person, job, work order, offer, appointment, photo or company, an email or phone number, a
 * credential, token, session or idempotency key, a signed link, an error message, stack or cause,
 * a duration, or a session or market id. Server canonical events, not these reports, decide
 * assignment, completion and payout truth.
 */

import { ABANDON_STAGES } from './abandonment';

export type EventKind = 'funnel' | 'error';

/**
 * The optional fields an event may carry beyond kind, name, route and the app's stamp. Enforced by
 * the reporter (review minor 3): a report with an optional field outside its row is dropped.
 */
export type EventField = 'correlationId' | 'state' | 'code' | 'operation';

export interface EventEntry {
  readonly kind: EventKind;
  /** What the event means, in one line. */
  readonly means: string;
  readonly fields: readonly EventField[];
  /**
   * FIX-TECH-019 Part 2 D-2: a closed list of codes this event must carry one of. A code listed by
   * any row is reserved: no other event may carry it (enforced by the reporter).
   */
  readonly codes?: readonly string[];
}

const funnel = (means: string, ...fields: EventField[]): EventEntry =>
  Object.freeze({ kind: 'funnel', means, fields: Object.freeze(fields) });
const funnelWithCodes = (means: string, codes: readonly string[]): EventEntry =>
  Object.freeze({
    kind: 'funnel',
    means,
    fields: Object.freeze(['code'] as EventField[]),
    codes: Object.freeze([...codes]),
  });
const error = (means: string, ...fields: EventField[]): EventEntry =>
  Object.freeze({ kind: 'error', means, fields: Object.freeze(fields) });

export const TELEMETRY_EVENTS = Object.freeze({
  // FIX-TECH-000, FIX-TECH-001: sign-in, invitation, profile
  sign_in_started: funnel('the sign-in ceremony began'),
  sign_in_completed: funnel('the sign-in ceremony ended signed in'),
  sign_in_failed: error('the sign-in ceremony failed', 'state'),
  invitation_registered: funnel('an organization invitation was registered for this sign-in'),
  invitation_accepted: funnel('Fixora accepted the invitation: the technician joined'),
  invitation_not_accepted: funnel(
    'Fixora did not accept the invitation (not valid, or already a member)',
  ),
  invitation_accept_failed: error('accepting an invitation failed', 'state', 'correlationId'),
  technician_context_viewed: funnel('the profile and eligibility screen loaded'),
  technician_profile_started: funnel("the technician's own profile was started"),
  technician_profile_submitted: funnel("the technician's own profile was submitted"),
  technician_profile_step_failed: error('a profile step failed', 'state', 'correlationId'),
  // FIX-TECH-002, 003: offers
  job_offers_viewed: funnel('the offer list loaded'),
  job_offer_opened: funnel('one offer loaded'),
  job_offer_accept_confirmed: funnel('Fixora confirmed accepting an offer'),
  job_offer_decline_confirmed: funnel('Fixora confirmed declining an offer'),
  // FIX-TECH-004, 005, 020: jobs, schedule, appointment, availability, visit time
  jobs_viewed: funnel('my jobs loaded'),
  schedule_viewed: funnel('the schedule loaded'),
  calendar_viewed: funnel('the week calendar loaded'),
  appointment_opened: funnel('one appointment loaded'),
  appointment_reschedule_confirmed: funnel('Fixora confirmed a reschedule'),
  appointment_cancel_confirmed: funnel('Fixora confirmed a cancellation'),
  availability_saved: funnel("Fixora saved the technician's availability"),
  visit_time_opened: funnel('the visit-time screen loaded'),
  visit_time_confirmed: funnel('Fixora confirmed the visit time'),
  // FIX-TECH-007: findings
  findings_viewed: funnel('the findings screen loaded'),
  work_order_accepted: funnel('Fixora accepted the work order'),
  technician_finding_saved: funnel('Fixora confirmed a finding', 'correlationId'),
  // FIX-TECH-008, 021: scope
  scope_viewed: funnel('the scope screen loaded'),
  scope_confirmation_started: funnel('the scope confirmation step opened'),
  scope_confirmation_completed: funnel('Fixora confirmed the scope'),
  work_started: funnel('Fixora started the work'),
  // FIX-TECH-009, 021: scope change
  scope_change_viewed: funnel('the scope-change screen loaded'),
  scope_change_started: funnel('the scope-change proposal step opened'),
  scope_change_requested: funnel('Fixora recorded the scope-change request'),
  rejection_path_recorded: funnel('Fixora recorded the rejection path'),
  // FIX-TECH-010: evidence (media)
  evidence_viewed: funnel('the evidence screen loaded'),
  evidence_captured: funnel('a photo was chosen and its upload started'),
  evidence_attached: funnel('Fixora attached a photo'),
  evidence_upload_recovered: funnel('Fixora attached a photo after an earlier try failed'),
  evidence_upload_failed: error('a photo upload did not complete (media failure)', 'state'),
  // FIX-TECH-011: parts
  parts_viewed: funnel('the parts screen loaded'),
  installed_part_recorded: funnel('Fixora recorded a part'),
  // FIX-TECH-022: work tasks
  tasks_viewed: funnel('the tasks screen loaded'),
  work_task_recorded: funnel('Fixora recorded a work task'),
  // FIX-TECH-012: completion
  completion_viewed: funnel('the completion screen loaded'),
  completion_attempted: funnel('the completion was sent'),
  completion_confirmed: funnel('Fixora completed the work', 'state'),
  completion_refused: error('Fixora did not complete the work', 'state'),
  // FIX-TECH-016: the offline queue (one type: service.record_finding)
  offline_operation_queued: funnel('a finding was kept on the device, not sent', 'correlationId'),
  offline_operation_committed: funnel('the replay of a kept finding was saved', 'correlationId'),
  offline_operation_conflict: funnel('the replay of a kept finding conflicted', 'correlationId'),
  offline_operation_rejected: funnel('the replay of a kept finding was refused', 'correlationId'),
  // FIX-TECH-017: the Sync Center
  sync_center_viewed: funnel('the Sync Center loaded'),
  sync_send_now: funnel('Send now was tapped in the Sync Center'),
  sync_review_reapply: funnel('a reapply was reviewed in the Sync Center'),
  sync_answer_removed: funnel('an answer was removed in the Sync Center'),
  sync_unconfirmed_forgotten: funnel('a kept send was forgotten in the Sync Center'),
  // FIX-TECH-015: install and update
  pwa_update_available: funnel('a new build is ready', 'code'),
  pwa_update_applied: funnel('the person applied a new build', 'code'),
  pwa_registration_failed: error('the service worker did not register', 'code'),
  pwa_update_failed: error('an update check or takeover failed', 'code'),
  local_state_rejected: error('device state of another build was rejected', 'code'),
  offline_replay_suspended: error('a replaced build stopped replaying the queue', 'code'),
  // FIX-TECH-001 and every screen: reads
  load_failed: error("a screen's server read failed", 'state', 'correlationId'),
  // FIX-TECH-019: field telemetry (lib/telemetry/field-telemetry.ts)
  api_failed: error(
    'an API call failed (not an abort)',
    'operation',
    'code',
    'state',
    'correlationId',
  ),
  runtime_error: error('an uncaught error or unhandled rejection in the page', 'code'),
  offline_entered: funnel('the browser reported the device offline'),
  online_restored: funnel('the browser reported the device online'),
  feature_flag_exposed: funnel('the page loaded with the service worker switch on or off', 'code'),
  // FIX-TECH-019 Part 2: critical workflow abandonment (lib/telemetry/abandonment.ts)
  workflow_abandoned: funnelWithCodes(
    'a person left a form screen while it held work not sent (route change or page hidden)',
    ABANDON_STAGES,
  ),
} satisfies Record<string, EventEntry>);

export type EventName = keyof typeof TELEMETRY_EVENTS;

/** The catalog entry of a name, or undefined (an own key only: `toString` is not an event). */
export function eventOf(name: string): EventEntry | undefined {
  return Object.prototype.hasOwnProperty.call(TELEMETRY_EVENTS, name)
    ? (TELEMETRY_EVENTS as Readonly<Record<string, EventEntry>>)[name]
    : undefined;
}

/** Every code a row's closed list reserves (D-2): only that row may carry it. */
export const RESERVED_CODES: ReadonlySet<string> = new Set(
  Object.values(TELEMETRY_EVENTS as Readonly<Record<string, EventEntry>>).flatMap(
    (entry) => entry.codes ?? [],
  ),
);
