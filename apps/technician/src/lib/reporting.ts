import { OPERATIONS, isUuid } from '@fixora/api-client';

import { RESERVED_CODES, TELEMETRY_EVENTS, eventOf } from './telemetry/events';
import { UNMATCHED_ROUTE, routeTemplate } from './telemetry/route-template';
import { REPORT_CODES, REPORT_STATES, isServerCode } from './telemetry/vocabulary';

/**
 * Client reporting (FIX-HO-001 D12, reused by FIX-TECH-001 D9; OD-HO-001-05 keeps the vendor open): a
 * vendor-neutral port with a redacting composer. FIX-TECH-019 (OD-W5-16 option A) makes it strict:
 *
 * - a report names an event of the catalog (`telemetry/events.ts`) with its kind, or it is dropped;
 * - the route is always the page's TEMPLATE (`telemetry/route-template.ts`), never the address bar;
 * - exactly the fields of `REPORT_FIELDS` exist, each with its own check (a closed vocabulary, a
 *   UUID, an operation id of the contract, a server code the contract declares for that operation),
 *   and an event carries only the optional fields of its catalog row, so free text, an address, an
 *   email, a phone number, a coordinate or an identifier cannot pass in any field; any other field
 *   or value drops the WHOLE report (never a partial report);
 * - `app`, `build` and `network` are stamped by the app's reporter only (FIX-OBS-002 D2); a call
 *   site that passes one drops its report.
 */

export type ReportKind = 'error' | 'funnel';

/** The funnel events (the catalog's funnel names). */
export const FUNNEL_EVENTS: readonly string[] = Object.freeze(
  Object.entries(TELEMETRY_EVENTS)
    .filter(([, entry]) => entry.kind === 'funnel')
    .map(([name]) => name),
);

export interface ClientReport {
  readonly kind: ReportKind;
  readonly name: string;
  readonly route: string;
  readonly code?: string;
  readonly correlationId?: string;
  readonly state?: string;
  readonly operation?: string;
  readonly app?: string;
  readonly build?: string;
  readonly network?: 'online' | 'offline';
}

export type ReportSink = (report: ClientReport) => void;

export interface ClientReporter {
  report(fields: Readonly<Record<string, unknown>>): void;
}

/** What the app's reporter stamps on every report (never passed by a call site). */
export interface ReportStamp {
  readonly app: 'technician';
  readonly build: string;
  readonly network: 'online' | 'offline';
}

/** The API's build id grammar (`API_VERSION_TOKEN` of `pwa/identity.ts`). */
const BUILD = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

const own = (record: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

/**
 * The allowed field list (AC-3 scans it): each field and the check its value must pass. Nothing
 * else may appear in a report.
 */
export const REPORT_FIELDS = Object.freeze({
  kind: (value: string) => value === 'funnel' || value === 'error',
  name: (value: string) => eventOf(value) !== undefined,
  route: (value: string) => value === UNMATCHED_ROUTE || routeTemplate(value) !== undefined,
  code: (value: string) => REPORT_CODES.has(value) || isServerCode(value),
  state: (value: string) => REPORT_STATES.has(value),
  correlationId: (value: string) => isUuid(value),
  operation: (value: string) => own(OPERATIONS, value),
  network: (value: string) => value === 'online' || value === 'offline',
  app: (value: string) => value === 'technician',
  build: (value: string) => BUILD.test(value),
} satisfies Record<string, (value: string) => boolean>);

type Field = keyof typeof REPORT_FIELDS;

const OPTIONAL = ['code', 'state', 'correlationId', 'operation'] as const;

const STAMPED: ReadonlySet<string> = new Set<Field>(['app', 'build', 'network']);

/**
 * Builds a reporter over a sink. An unknown field, a value outside its grammar, a name outside the
 * catalog or of the other kind, or a stamped field passed by the caller drops the report.
 */
export function createReporter(sink: ReportSink, stamp?: () => ReportStamp): ClientReporter {
  return Object.freeze({
    report(fields: Readonly<Record<string, unknown>>) {
      try {
        const out: Record<string, string> = {};
        for (const [field, value] of Object.entries(fields)) {
          if (STAMPED.has(field) || !own(REPORT_FIELDS, field)) return;
          if (typeof value !== 'string' || !REPORT_FIELDS[field as Field](value)) return;
          out[field] = value;
        }
        const { kind, name, route } = out;
        if (kind === undefined || name === undefined || route === undefined) return;
        const entry = eventOf(name);
        if (entry?.kind !== kind) return;
        // review minor 3: an optional field outside the event's catalog row drops the report
        for (const field of OPTIONAL) {
          if (out[field] !== undefined && !entry.fields.includes(field)) return;
        }
        // Part 2 D-2: an event with a closed code list carries one of them; a reserved code no other
        const listed = entry.codes;
        if (listed !== undefined && (out.code === undefined || !listed.includes(out.code))) return;
        if (listed === undefined && out.code !== undefined && RESERVED_CODES.has(out.code)) return;
        // review M-1: a server code must be one the contract declares for the named operation
        const { code } = out;
        if (code !== undefined && !REPORT_CODES.has(code) && !isServerCode(code, out.operation)) {
          return;
        }
        const template = route === UNMATCHED_ROUTE ? UNMATCHED_ROUTE : routeTemplate(route);
        if (template === undefined) return;
        out.route = template;
        if (stamp !== undefined) {
          const stamped = stamp();
          if (!REPORT_FIELDS.build(stamped.build) || !REPORT_FIELDS.network(stamped.network))
            return;
          out.app = stamped.app;
          out.build = stamped.build;
          out.network = stamped.network;
        }
        sink(Object.freeze(out) as unknown as ClientReport);
      } catch {
        // reporting never breaks a screen
      }
    },
  });
}

/** The app's stamp: the app, its build id (as sent on every API request) and the network state. */
export function appStamp(buildId: string): () => ReportStamp {
  const build = BUILD.test(buildId) ? buildId : 'unknown';
  return () => ({
    app: 'technician',
    build,
    network: typeof navigator === 'undefined' || navigator.onLine ? 'online' : 'offline',
  });
}

/** Development only: the browser console, nothing leaves the device. */
export const consoleSink: ReportSink = (report) => {
  // eslint-disable-next-line no-console -- the development sink is the console by design
  console.info('[fixora report]', report);
};

/** Production until OD-HO-001-05 picks a vendor: nothing is sent. */
export const silentSink: ReportSink = () => undefined;
