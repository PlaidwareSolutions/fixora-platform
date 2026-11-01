import type { ServiceIdentity } from '@fixora/platform-observability';

import type { RouteDefinition } from '../http/router.js';
import { apiRootRoute } from './api-root.js';
import { type HealthRoutesOptions, healthRoutes } from './health.js';

/**
 * Every route the API composes, in one place: the bootstrap mounts them and the contract test
 * compares them with `contracts/api/openapi.yaml` (FIX-API-002), so the running API and the
 * published contract cannot drift apart. A domain module adds its routes here when its requirement
 * arrives, together with the operations in the contract.
 */
export function apiRoutes(
  identity: ServiceIdentity,
  health: HealthRoutesOptions,
): RouteDefinition[] {
  return [apiRootRoute(identity), ...healthRoutes(health)];
}
