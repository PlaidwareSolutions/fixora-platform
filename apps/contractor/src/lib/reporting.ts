/**
 * Client reporting (FIX-CON-001 D12; OD-HO-001-05 keeps the vendor open): a vendor-neutral port with
 * a redacting composer. Reports carry a kind, a name, the route, a stable code, the correlation id
 * and a state, never personal data or session material: a field whose name looks like a credential,
 * a key, an email address or a provider subject is refused before any sink sees it.
 */

export type ReportKind = 'error' | 'funnel';

/** The funnel events of FIX-CON-001 (no personal data; the app README lists them). */
export const FUNNEL_EVENTS = Object.freeze([
  'sign_in_started',
  'sign_in_completed',
  // FIX-CON-001: names only, never an organization, a name, a role or an identifier
  'organization_context_viewed',
  'no_organization_viewed',
  // FIX-CON-003: names only, never a technician, a status or an identifier
  'roster_viewed',
  'technician_detail_viewed',
  // FIX-CON-008: the name only, never a technician, a window or an identifier
  'availability_viewed',
  // FIX-CON-004: names only, never a link, a member, a technician, a role or an identifier
  'technician_invited',
  'members_viewed',
  'member_removed',
  // FIX-CON-002: names only, never a company name, a version label or an identifier
  'profile_viewed',
  'profile_saved',
  'agreement_accepted',
  // FIX-CON-007: names only, never a region, a ZIP code, a trade or an identifier
  'service_zones_viewed',
  'service_zones_saved',
  // FIX-CON-011: names only, never a member, a role, a reference or an identifier
  'team_viewed',
  'member_roles_changed',
  // FIX-CON-005: names only, never a credential code, a status, a file or an identifier
  'credentials_viewed',
  'credential_submitted',
  'credential_document_uploaded',
  // FIX-CON-006: names only, never a carrier, a policy number, a date, a file or an identifier
  'insurance_viewed',
  'insurance_recorded',
  'insurance_document_uploaded',
  // FIX-CON-009: the name only, never a count, a status or an identifier
  'job_report_viewed',
  // FIX-CON-010: names only, never an amount, a status, a file or an identifier
  'payout_report_viewed',
  'payout_report_exported',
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
