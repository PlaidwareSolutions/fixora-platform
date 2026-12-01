import {
  SERVICE_APPLICATION_ERRORS,
  SERVICE_ERRORS,
  type WorkOrderViewer,
} from '@fixora/domain-service-execution/application';
import { type ErrorDefinition, isAppError } from '@fixora/platform-errors';

import type {
  ProjectedHistoryEntry,
  ProjectedHistoryPage,
  ServiceHistoryEntryDto,
  ServiceHistoryPageDto,
  ServiceHistoryText,
} from '../routes/service-history-types.js';

/**
 * The service-history composition (FIX-HO-015 plan D-4, D-5, D-7; ADR-0011 R1, S4; FIX-HOME-008
 * hand-off H-2): Home Intelligence's projection stores no trade and no text, so the route reads the
 * trade of each entry's request from Marketplace Fulfillment and the text of each current record from
 * Service Execution, through their existing reads, by the ids the entry carries. Never from Home's
 * tables. This module imports one domain (Service Execution, for its error catalogue and viewer
 * type) and types the Fulfillment read by shape (`ARCH_ROUTE_SINGLE_APPLICATION`).
 *
 * Service Execution's household reads re-apply the owner's rules (FIX-HO-014 D-2, OD-W7-09
 * placeholder C): only the request's creator, only completed work, only current records. Its refusal
 * (`SERVICE_ACTOR_NOT_PERMITTED`) leaves that entry's text `null`; every other failure (a port that
 * cannot answer, the database) propagates, so the read fails closed with no partial body (S6).
 * Reads run one at a time on their own short transactions: the route holds none (P1).
 */

/** The Fulfillment read, by shape: the homeowner's view of a request carries its trade (F3). */
export interface HistoryRequestReads {
  getServiceRequest(id: string): Promise<{ readonly trade_code: string }>;
}

/** The three Service Execution household reads (F4), as the application entry declares them. */
export interface HistoryWorkOrderReads {
  getTechnicianFindings(
    viewer: WorkOrderViewer,
    id: string,
  ): Promise<{
    readonly findings: readonly { readonly id: string; readonly description: string }[];
  }>;
  getInstalledParts(
    viewer: WorkOrderViewer,
    id: string,
  ): Promise<{ readonly parts: readonly { readonly id: string; readonly description: string }[] }>;
  getServiceOutcome(
    viewer: WorkOrderViewer,
    id: string,
  ): Promise<{
    readonly outcome: { readonly id: string; readonly summary: string | null } | null;
  }>;
}

const REQUEST_NOT_FOUND = 'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND';
const NOT_PERMITTED = 'SERVICE_ACTOR_NOT_PERMITTED';

/** The owner codes this composition can answer: Service Execution could not ask who booked (503). */
function declaredErrors(): readonly ErrorDefinition[] {
  const found = [...SERVICE_ERRORS, ...SERVICE_APPLICATION_ERRORS].find(
    (definition) => definition.code === 'SERVICE_PORT_UNAVAILABLE',
  );
  if (found === undefined) {
    throw new TypeError('composeServiceHistoryText: no error SERVICE_PORT_UNAVAILABLE');
  }
  return Object.freeze([found]);
}

/** The owner's read, or `undefined` when the owner refuses this viewer (the text stays `null`). */
async function unlessRefused<T>(read: () => Promise<T>, refusal: string): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (isAppError(error) && error.code === refusal) return undefined;
    throw error;
  }
}

const hasCurrent = (records: readonly { readonly status: string }[]): boolean =>
  records.some((record) => record.status === 'CURRENT');

/** The text of one id in the owner's current rows, or `null` (superseded, or not returned). */
function textOf<R extends { readonly id: string }>(
  rows: readonly R[] | undefined,
  id: string,
  text: (row: R) => string | null,
): string | null {
  const row = rows?.find((candidate) => candidate.id === id);
  return row === undefined ? null : text(row);
}

export function composeServiceHistoryText(deps: {
  readonly requests: HistoryRequestReads;
  readonly workOrders: HistoryWorkOrderReads;
}): ServiceHistoryText {
  const errors = declaredErrors();

  async function tradeOf(serviceRequestId: string): Promise<string | null> {
    const request = await unlessRefused(
      () => deps.requests.getServiceRequest(serviceRequestId),
      REQUEST_NOT_FOUND,
    );
    return request?.trade_code ?? null;
  }

  async function entryWithText(
    entry: ProjectedHistoryEntry,
    viewer: WorkOrderViewer,
    tradeCode: string | null,
  ): Promise<ServiceHistoryEntryDto> {
    const id = entry.work_order_id;
    // D-5: each owner read only when the entry lists a current record of that kind
    const findings = hasCurrent(entry.findings)
      ? (
          await unlessRefused(
            () => deps.workOrders.getTechnicianFindings(viewer, id),
            NOT_PERMITTED,
          )
        )?.findings
      : undefined;
    const parts = hasCurrent(entry.installed_parts)
      ? (await unlessRefused(() => deps.workOrders.getInstalledParts(viewer, id), NOT_PERMITTED))
          ?.parts
      : undefined;
    const outcome = hasCurrent(entry.outcomes)
      ? (await unlessRefused(() => deps.workOrders.getServiceOutcome(viewer, id), NOT_PERMITTED))
          ?.outcome
      : undefined;
    const outcomes = outcome === undefined || outcome === null ? [] : [outcome];
    return Object.freeze({
      work_order_id: entry.work_order_id,
      service_request_id: entry.service_request_id,
      completed_at: entry.completed_at,
      source_type: entry.source_type,
      trade_code: tradeCode,
      findings: Object.freeze(
        entry.findings.map((finding) =>
          Object.freeze({
            finding_id: finding.finding_id,
            observed_at: finding.observed_at,
            source_type: finding.source_type,
            status: finding.status,
            superseded_by_finding_id: finding.superseded_by_finding_id,
            description: textOf(findings, finding.finding_id, (row) => row.description),
          }),
        ),
      ),
      installed_parts: Object.freeze(
        entry.installed_parts.map((part) =>
          Object.freeze({
            installed_part_id: part.installed_part_id,
            work_task_id: part.work_task_id,
            quantity: part.quantity,
            installed_at: part.installed_at,
            source_type: part.source_type,
            status: part.status,
            superseded_by_installed_part_id: part.superseded_by_installed_part_id,
            description: textOf(parts, part.installed_part_id, (row) => row.description),
          }),
        ),
      ),
      outcomes: Object.freeze(
        entry.outcomes.map((recorded) =>
          Object.freeze({
            service_outcome_id: recorded.service_outcome_id,
            outcome_code: recorded.outcome_code,
            recorded_at: recorded.recorded_at,
            status: recorded.status,
            superseded_by_outcome_id: recorded.superseded_by_outcome_id,
            summary: textOf(outcomes, recorded.service_outcome_id, (row) => row.summary),
          }),
        ),
      ),
    });
  }

  return Object.freeze({
    errors,
    compose: async (
      page: ProjectedHistoryPage,
      requestingUserId: string,
    ): Promise<ServiceHistoryPageDto> => {
      // the caller's own principal (A-1 (1)): Service Execution answers it as a household viewer
      const viewer: WorkOrderViewer = Object.freeze({
        kind: 'HOMEOWNER',
        userId: requestingUserId,
      });
      const trades = new Map<string, string | null>();
      const entries: ServiceHistoryEntryDto[] = [];
      // one at a time (D-7): a page is at most 50 entries, each read on its own short transaction
      for (const entry of page.entries) {
        let trade = trades.get(entry.service_request_id);
        if (trade === undefined && !trades.has(entry.service_request_id)) {
          trade = await tradeOf(entry.service_request_id);
          trades.set(entry.service_request_id, trade);
        }
        entries.push(await entryWithText(entry, viewer, trade ?? null));
      }
      return Object.freeze({
        property_id: page.property_id,
        entries: Object.freeze(entries),
        next_after: page.next_after,
      });
    },
  });
}
