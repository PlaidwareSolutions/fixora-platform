import { defineCounter, defineHistogram } from '@fixora/platform-observability';

/**
 * The API's request instruments (FIX-OBS-002, decision D7; Initial Deployment Specification section
 * 47: request count, latency, error rate and status codes). Their labels are bounded by construction:
 * the route's operation, the method and the status class, never a path, an identifier or a token.
 */
export const HTTP_SERVER_REQUESTS = defineCounter({
  name: 'http.server.requests',
  unit: '1',
  description: 'Requests the API answered, by operation, method and status class',
  labels: ['operation', 'method', 'status_class'],
});

/**
 * Requests refused as unauthenticated or forbidden, by operation and stable code (FIX-DIAG-005): the
 * status class of `http.server.requests` cannot tell a 403 from a 409. Codes are defined errors.
 */
export const HTTP_SERVER_DENIED = defineCounter({
  name: 'http.server.denied',
  unit: '1',
  description: 'Requests refused with a 401 or 403, by operation and error code',
  labels: ['operation', 'error_code'],
});

export const HTTP_SERVER_DURATION = defineHistogram({
  name: 'http.server.duration',
  unit: 'ms',
  description: 'Time from receiving a request to its log line, by operation and status class',
  labels: ['operation', 'status_class'],
});

const KNOWN_METHODS: ReadonlySet<string> = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);
const LABEL_SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The labels of one request: unmatched routes, unknown methods and odd operation ids are folded. */
export function requestLabels(
  operationId: string | undefined,
  method: string,
  status: number,
): { operation: string; method: string; status_class: string } {
  return {
    operation:
      operationId !== undefined && LABEL_SAFE.test(operationId) ? operationId : 'unmatched',
    method: KNOWN_METHODS.has(method) ? method : 'other',
    status_class: status === 0 ? 'none' : `${String(Math.floor(status / 100))}xx`,
  };
}
