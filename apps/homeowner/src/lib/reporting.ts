/**
 * Client reporting (FIX-HO-001 D12; OD-HO-001-05 keeps the vendor open): a vendor-neutral port with
 * a redacting composer. Reports carry a kind, a name, the route, a stable code, the correlation id
 * and a state, never personal data or session material: a field whose name looks like a credential,
 * a key, an email address or a provider subject is refused before any sink sees it.
 */

export type ReportKind = 'error' | 'funnel';

/**
 * FIX-HO-018 (review m8): the three funnel events reported only after the SERVER confirmed a task.
 * The emitters use these constants and the install offer listens for them (OD-W7-20 A: offered
 * after a completed first task); `reporting.test.ts` pins them to `FUNNEL_EVENTS`.
 */
export const FIRST_TASK_EVENTS = Object.freeze({
  propertyCreated: 'property_created_viewed',
  diagnosisSent: 'capture_submitted',
  serviceRequestSent: 'booking_request_sent',
} as const);

/** The funnel events of FIX-HO-001 (no personal data; the app README lists them). */
export const FUNNEL_EVENTS = Object.freeze([
  'sign_in_started',
  'sign_in_completed',
  // FIX-HO-021 (password sign-up, reset and passkeys): names only, never an address, code, token or credential id
  'sign_up_started',
  'verification_sent',
  'email_verification_completed',
  'reset_requested',
  'reset_completed',
  'passkey_registered',
  'passkey_removed',
  'terms_accepted_viewed',
  'household_created_viewed',
  // FIX-HO-002 (property onboarding)
  'property_onboarding_started',
  'zone_check_completed',
  'property_created_viewed',
  'equipment_step_completed',
  'equipment_step_skipped',
  'waitlist_offer_viewed',
  'waitlist_joined_viewed',
  // FIX-HO-003 (property dashboard)
  'property_dashboard_viewed',
  'equipment_list_viewed',
  'fact_provenance_viewed',
  // FIX-HO-004 (diagnostic intake): names only, never a question key, an answer or a case id
  'diagnostic_started',
  'diagnostic_question_answered',
  'diagnostic_safety_shown',
  // FIX-HO-005 (capture and upload): names and closed reasons only, never a link, key, file name or case id
  'capture_consent_granted',
  'capture_permission_denied',
  'upload_started',
  'upload_retried',
  'upload_confirmed',
  'upload_failed',
  'capture_submitted',
  // FIX-HO-006 (progress): names and a closed step only, never a case id, wording or time
  'diagnostic_status_viewed',
  'diagnostic_status_recovered',
  // FIX-HO-007 (result): names and a closed state only, never a case id, a code, wording or a time
  'diagnostic_result_viewed',
  'diagnostic_result_safety_shown',
  'diagnostic_result_next_step',
  // FIX-HO-008 (service request): names and a closed state only, never an id, a window, a code or wording
  'booking_offer_viewed',
  'booking_request_sent',
  'booking_outcome_viewed',
  // FIX-HO-018 (install and update): names and a closed code only (`offer`, `browser_prompt`, `prompt`,
  // `ios_instructions`, `offered`); never a version, build id or person. Failures are `error`
  // reports: `pwa_registration_failed`, `pwa_update_failed`, `local_state_rejected`.
  'pwa_install_prompt_shown',
  'pwa_install_prompt_accepted',
  'pwa_install_prompt_dismissed',
  'pwa_update_available',
  'pwa_update_applied',
  // FIX-HO-015 (service history): a name and a closed state only (`entries` or `empty`), never a
  // property, request or work-order id, a trade, a date or any text
  'service_history_viewed',
  // FIX-HO-019 (offline): names, the route and closed values only (`property` or `history`;
  // `checking` or `offline`); never an id, an address, a time or any text. A rejected kept record is
  // an `error` report: `kept_read_rejected` (`unknown_version`, `malformed`).
  'network_offline',
  'network_online',
  'kept_read_shown',
] as const);

export interface ClientReport {
  readonly kind: ReportKind;
  readonly name: string;
  readonly route: string;
  readonly code?: string;
  readonly correlationId?: string;
  readonly state?: string;
  /** The market the server named for the property (uuid only; K1, FIX-HO-002 D12). */
  readonly marketId?: string;
}

export type ReportSink = (report: ClientReport) => void;

export interface ClientReporter {
  report(fields: Readonly<Record<string, unknown>>): void;
}

const ALLOWED = new Set(['kind', 'name', 'route', 'code', 'correlationId', 'state', 'marketId']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FORBIDDEN =
  /token|credential|secret|password|authorization|cookie|session|key|email|subject|code_value/i;
const SAFE_VALUE = /^[A-Za-z0-9._:/\-[\]]{0,200}$/;

/** Builds a reporter over a sink; an unknown or forbidden field, or an unsafe value, drops the report. */
export function createReporter(sink: ReportSink): ClientReporter {
  return Object.freeze({
    report(fields: Readonly<Record<string, unknown>>) {
      for (const [name, value] of Object.entries(fields)) {
        if (!ALLOWED.has(name) || FORBIDDEN.test(name)) return;
        if (typeof value !== 'string' || !SAFE_VALUE.test(value)) return;
        // the market is an identifier: only a uuid may travel in its field
        if (name === 'marketId' && !UUID.test(value)) return;
      }
      if (fields.kind !== 'error' && fields.kind !== 'funnel') return;
      if (typeof fields.name !== 'string' || typeof fields.route !== 'string') return;
      try {
        sink(fields as unknown as ClientReport);
      } catch {
        // reporting never breaks a screen
      }
    },
  });
}

/** Development only: the browser console, nothing leaves the device. */
export const consoleSink: ReportSink = (report) => {
  // eslint-disable-next-line no-console -- the development sink is the console by design
  console.info('[fixora report]', report);
};

/** Production until OD-HO-001-05 picks a vendor: nothing is sent. */
export const silentSink: ReportSink = () => undefined;
