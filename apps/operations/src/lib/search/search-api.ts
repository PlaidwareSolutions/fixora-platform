import type { ApiFailure, OperationalSearchResponse } from '@fixora/api-client';

import type { CaseDeps, CaseResult } from '../cases/case-api';
import { type CaseRefusal, caseRefusalOf } from '../cases/refusals';
import { readCall } from '../dispatch/dispatch-api';

/**
 * The operational search (FIX-OPSW-003 D-1, D-2, D-7). One POST: the text goes in the body only, so
 * it is never in a URL, the browser history or a request log line, and nothing here stores it. The
 * server decides which keys are allowed and which kinds the caller may see; the client never
 * classifies the text and never filters the results.
 */

/** A search refusal: the server's key refusal by its `details.key`, a malformed body, or the case mapping. */
export function searchRefusalOf(failure: ApiFailure): CaseRefusal {
  if (failure.kind === 'api') {
    const reference = failure.correlationId;
    if (failure.code === 'OPERATIONS_SEARCH_KEY_REFUSED') {
      const id =
        failure.details.key === 'email_not_permitted'
          ? 'search_email_not_permitted'
          : 'search_key_unsupported';
      return { id, effect: 'keep', reference };
    }
    if (failure.code === 'OPERATIONS_REQUEST_INVALID') {
      return { id: 'search_invalid', effect: 'keep', reference };
    }
  }
  return caseRefusalOf(failure);
}

/** Sends one search; the text is passed through as typed (the server trims and decides). */
export const runSearch = (
  deps: CaseDeps,
  text: string,
): Promise<CaseResult<OperationalSearchResponse>> =>
  readCall(
    deps,
    (correlationId) =>
      deps.api.call('searchOperationalEntities', { body: { query: text }, correlationId }),
    searchRefusalOf,
  );

export type SearchResult = OperationalSearchResponse['results'][number];

/** Plain kind labels; a kind the server adds later is shown as it sent it. */
export const KIND_LABEL: Readonly<Record<string, string>> = Object.freeze({
  OPS_CASE: 'Operations case',
  CUSTOMER: 'Customer',
  WORK_ORDER: 'Work order',
  PAYMENT: 'Payment',
});

/** Where a result opens (D-7): a case its workspace, a work order its request's dispatch workbench. */
export function resultLink(result: SearchResult): string | null {
  if (result.kind === 'OPS_CASE') return `/ops/cases/${result.id}`;
  if (result.kind === 'WORK_ORDER' && result.service_request_id !== null) {
    return `/ops/dispatch/${result.service_request_id}`;
  }
  // FIX-OPSW-008 D-1: a route, no call; the payment page checks its own key
  if (result.kind === 'PAYMENT') return `/ops/payments/${result.id}`;
  return null;
}
