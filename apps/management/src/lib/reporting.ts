/**
 * Client reporting (FIX-OPSW-001 D12; vendor open as for the homeowner app, OD-HO-001-05): a
 * vendor-neutral port with a redacting composer. Reports carry a kind, a name, the first path
 * segment, a stable state, and the correlation id, never personal data or session material: a field
 * whose name looks like a credential, a key, an email address or a provider subject is refused
 * before any sink sees it. The shell has no funnel events (Management App Specification section 15
 * lists none for it; OD-W8-26 A).
 */

export type ReportKind = 'error' | 'funnel';

export interface ClientReport {
  readonly kind: ReportKind;
  readonly name: string;
  readonly route: string;
  readonly correlationId?: string;
  readonly state?: string;
}

export type ReportSink = (report: ClientReport) => void;

export interface ClientReporter {
  report(fields: Readonly<Record<string, unknown>>): void;
}

const ALLOWED = new Set(['kind', 'name', 'route', 'correlationId', 'state']);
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

/** Until a vendor is chosen: nothing is sent. */
export const silentSink: ReportSink = () => undefined;
