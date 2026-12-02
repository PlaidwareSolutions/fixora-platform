import type { OpsCaseTimelineResponse } from '@fixora/api-client';

import { readCall } from '../dispatch/dispatch-api';
import type { CaseDeps, CaseResult } from './case-api';
import { caseRefusalOf } from './refusals';

/**
 * The case's unified timeline (FIX-OPSW-004 D-1 to D-4): the server's projection of the events of
 * other domains that name the case's subject, oldest first, a page at a time. The timeline is a
 * projection (Operations invariant 4): nothing here decides anything or enables an action. Each
 * entry is shown as the server sent it: event kind, version, producing domain, time and identifiers
 * (OD-W8-06 A); no payload, person or address reaches this screen.
 */

export type TimelinePage = OpsCaseTimelineResponse;
export type TimelineEntry = TimelinePage['entries'][number];

/** The server's page size (`TIMELINE_PAGE_LIMIT`, FIX-OPS-004 plan D-17). */
export const TIMELINE_PAGE_SIZE = 50;

/** GetUnifiedTimeline: one page, after the last entry already shown when `after` is given. */
export const readTimeline = (
  deps: CaseDeps,
  caseId: string,
  after?: string,
): Promise<CaseResult<TimelinePage>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('getOpsCaseTimeline', {
        params: { caseId },
        query:
          after === undefined
            ? { limit: TIMELINE_PAGE_SIZE }
            : { after, limit: TIMELINE_PAGE_SIZE },
        correlationId,
      }),
    caseRefusalOf,
  );

/** The producing domains' names (the registry's owners). An owner added later is shown as sent. */
export const PRODUCER_LABEL: Readonly<Record<string, string>> = Object.freeze({
  'customer-identity': 'Customer & Identity',
  'home-intelligence': 'Home Intelligence',
  'diagnosis-ai': 'Diagnosis AI',
  'marketplace-supply': 'Marketplace Supply',
  'trust-risk': 'Trust & Risk',
  'marketplace-fulfillment': 'Marketplace Fulfillment',
  'service-execution': 'Service Execution',
  commerce: 'Commerce',
  engagement: 'Engagement',
  ecosystem: 'Ecosystem',
  growth: 'Growth',
  intelligence: 'Intelligence',
  operations: 'Operations',
});

export const producerLabel = (producer: string): string => PRODUCER_LABEL[producer] ?? producer;

/**
 * A readable name for an event type, from its own last segment
 * (`fixora.service_execution.work_order_completed` is "Work order completed"). Presentation only;
 * the type itself is always shown beside it.
 */
export function eventLabel(eventType: string): string {
  const last = eventType.slice(eventType.lastIndexOf('.') + 1);
  const words = last.split('_').filter((w) => w.length > 0);
  if (words.length === 0) return eventType;
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Appends a later page to what is shown, keeping each entry once (by its id), in order. */
export function appendPage(
  shown: readonly TimelineEntry[],
  page: readonly TimelineEntry[],
): readonly TimelineEntry[] {
  const seen = new Set(shown.map((e) => e.entry_id));
  return Object.freeze([...shown, ...page.filter((e) => !seen.has(e.entry_id))]);
}
