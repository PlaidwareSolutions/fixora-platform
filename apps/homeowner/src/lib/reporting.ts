import { OPERATIONS, isUuid, randomId } from '@fixora/api-client';

import { TELEMETRY_EVENTS, eventOf } from './telemetry/events';
import { UNMATCHED_ROUTE, routeTemplate } from './telemetry/route-template';
import { REPORT_CODES, REPORT_STATES } from './telemetry/vocabulary';

/**
 * Client reporting (FIX-HO-001 D12; OD-HO-001-05 keeps the vendor open): a vendor-neutral port with a
 * strict composer. FIX-HO-020 (OD-W7-21 option A; precedent FIX-TECH-019) makes it an allow-list:
 *
 * - a report names an event of the catalog (`telemetry/events.ts`) with its kind, or it is dropped;
 * - the route is always the page's TEMPLATE (`telemetry/route-template.ts`), never the address bar;
 * - exactly the fields of `REPORT_FIELDS` exist, each with its own check (a closed vocabulary, a
 *   UUID, an operation id of the contract), and an event carries only the optional fields of its
 *   catalog row, so free text, an address, an email, a phone number or an identifier cannot pass
 *   in any field; any other field or value drops the WHOLE report (never a partial report);
 * - `app`, `version` and `sessionId` (OD-W7-21 A: "app, version, session"; Client Experience
 *   Standard section 28) are stamped by the app's reporter only; a call site that passes one drops
 *   its report. The session id is a random id made for this page load and held in memory: never the
 *   sign-in session, a token or the provider's subject, never stored, never sent to the API.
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

/** The funnel events (the catalog's funnel names; the event catalogue document lists them). */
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
  readonly version?: string;
  readonly sessionId?: string;
}

export type ReportSink = (report: ClientReport) => void;

export interface ClientReporter {
  report(fields: Readonly<Record<string, unknown>>): void;
}

/** What the app's reporter stamps on every report (never passed by a call site). */
export interface ReportStamp {
  readonly app: 'homeowner';
  readonly version: string;
  readonly sessionId: string;
}

/** The client version grammar of `settings.ts` (`SERVICE_VERSION`, else `unknown`). */
const VERSION = /^[A-Za-z0-9._:+/-]{1,128}$/;

const own = (record: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

/**
 * The allowed field list (the allow-list schema; `telemetry-fields.test.ts` scans it): each field
 * and the check its value must pass. Nothing else may appear in a report.
 */
export const REPORT_FIELDS = Object.freeze({
  kind: (value: string) => value === 'funnel' || value === 'error',
  name: (value: string) => eventOf(value) !== undefined,
  route: (value: string) => value === UNMATCHED_ROUTE || routeTemplate(value) !== undefined,
  code: (value: string) => REPORT_CODES.has(value),
  state: (value: string) => REPORT_STATES.has(value),
  correlationId: (value: string) => isUuid(value),
  operation: (value: string) => own(OPERATIONS, value),
  app: (value: string) => value === 'homeowner',
  version: (value: string) => VERSION.test(value),
  sessionId: (value: string) => isUuid(value),
} satisfies Record<string, (value: string) => boolean>);

type Field = keyof typeof REPORT_FIELDS;

const OPTIONAL = ['code', 'state', 'correlationId', 'operation'] as const;

/** The fields only the app's stamp writes. */
export const STAMPED_FIELDS: ReadonlySet<string> = new Set<Field>(['app', 'version', 'sessionId']);

/**
 * Builds a reporter over a sink. An unknown field, a value outside its check, a name outside the
 * catalog or of the other kind, an optional field outside the event's row, or a stamped field passed
 * by the caller drops the report.
 */
export function createReporter(sink: ReportSink, stamp?: () => ReportStamp): ClientReporter {
  return Object.freeze({
    report(fields: Readonly<Record<string, unknown>>) {
      try {
        const out: Record<string, string> = {};
        for (const [field, value] of Object.entries(fields)) {
          if (STAMPED_FIELDS.has(field) || !own(REPORT_FIELDS, field)) return;
          if (typeof value !== 'string' || !REPORT_FIELDS[field as Field](value)) return;
          out[field] = value;
        }
        const { kind, name, route } = out;
        if (kind === undefined || name === undefined || route === undefined) return;
        const entry = eventOf(name);
        if (entry?.kind !== kind) return;
        for (const field of OPTIONAL) {
          if (out[field] !== undefined && !entry.fields.includes(field)) return;
        }
        const template = route === UNMATCHED_ROUTE ? UNMATCHED_ROUTE : routeTemplate(route);
        if (template === undefined) return;
        out.route = template;
        if (stamp !== undefined) {
          const stamped = stamp();
          if (
            !REPORT_FIELDS.app(stamped.app) ||
            !REPORT_FIELDS.version(stamped.version) ||
            !REPORT_FIELDS.sessionId(stamped.sessionId)
          )
            return;
          out.app = stamped.app;
          out.version = stamped.version;
          out.sessionId = stamped.sessionId;
        }
        sink(Object.freeze(out) as unknown as ClientReport);
      } catch {
        // reporting never breaks a screen
      }
    },
  });
}

/**
 * The app's stamp: the app, its client version (as sent on every API request) and one random id for
 * this page load (OD-W7-21 A "session"), made here and kept only in this closure.
 */
export function appStamp(version: string, generateId: () => string = randomId): () => ReportStamp {
  const stamped = Object.freeze({
    app: 'homeowner' as const,
    version: VERSION.test(version) ? version : 'unknown',
    sessionId: generateId(),
  });
  return () => stamped;
}

/** Development only: the browser console, nothing leaves the device. */
export const consoleSink: ReportSink = (report) => {
  // eslint-disable-next-line no-console -- the development sink is the console by design
  console.info('[fixora report]', report);
};

/** Production until OD-HO-001-05 picks a vendor: nothing is sent. */
export const silentSink: ReportSink = () => undefined;
