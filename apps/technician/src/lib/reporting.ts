/**
 * Client reporting (FIX-HO-001 D12, reused by FIX-TECH-001 D9; OD-HO-001-05 keeps the vendor open): a vendor-neutral port with
 * a redacting composer. Reports carry a kind, a name, the route, a stable code, the correlation id
 * and a state, never personal data or session material: a field whose name looks like a credential,
 * a key, an email address or a provider subject is refused before any sink sees it.
 */

export type ReportKind = 'error' | 'funnel';

/** The funnel events of FIX-TECH-001 (no personal data, no identifier). */
export const FUNNEL_EVENTS = Object.freeze([
  'sign_in_started',
  'sign_in_completed',
  'technician_context_viewed',
  'job_offers_viewed',
  'job_offer_opened',
  'job_offer_accept_confirmed',
  'job_offer_decline_confirmed',
  // FIX-TECH-015 (update): names and a closed code only (`offered`); never a version, build id or
  // person. Failures are `error` reports: `pwa_registration_failed`, `pwa_update_failed`,
  // `local_state_rejected`, `offline_replay_suspended`.
  'pwa_update_available',
  'pwa_update_applied',
] as const);

export interface ClientReport {
  readonly kind: ReportKind;
  readonly name: string;
  readonly route: string;
  readonly code?: string;
  readonly correlationId?: string;
  readonly state?: string;
}

export type ReportSink = (report: ClientReport) => void;

export interface ClientReporter {
  report(fields: Readonly<Record<string, unknown>>): void;
}

const ALLOWED = new Set(['kind', 'name', 'route', 'code', 'correlationId', 'state']);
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
