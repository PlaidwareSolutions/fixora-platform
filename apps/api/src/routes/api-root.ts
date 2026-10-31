import type { ServiceIdentity } from '@fixora/platform-observability';

import { API_PREFIX, type RouteDefinition, defineRoute } from '../http/router.js';

/** The version segment every route of the transactional API carries (API & Contract Specification section 2). */
export const API_VERSION = 'v1';

/**
 * `GET /api/v1`: the API identity (FIX-API-001, decision D4). It proves the versioned prefix, the
 * envelope and the identifiers end to end (AC-01) and tells an operator which build answers. It is
 * anonymous, reads nothing and carries no business meaning; every business endpoint belongs to a
 * domain module (API & Contract Specification section 33). The identity is the same triple every
 * log line carries (Initial Deployment Specification section 45).
 */
export function apiRootRoute(identity: ServiceIdentity): RouteDefinition {
  const data = Object.freeze({
    service_name: identity.service_name,
    service_version: identity.service_version,
    environment: identity.environment,
    api_version: API_VERSION,
  });
  return defineRoute({
    method: 'GET',
    path: API_PREFIX,
    operationId: 'getApiRoot',
    auth: 'anonymous',
    handle: () => Promise.resolve({ data }),
  });
}
