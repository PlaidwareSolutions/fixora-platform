/**
 * FIX-DEP-002 (D7): the Staging binding the owner approved (OD-DEP-002-01 option A, 2026-11-01), as a
 * test fixture: `fixora-staging-<role>.nawazcoded.me` on the four public roles Development binds
 * and, since FIX-SEC-005 Part 3b (OD-W8-13, 2026-12-03), on Operations and Management behind
 * Cloudflare Access (OD-SEC-002-06 decided), and the interim acceptance under Staging's own
 * decision. The committed `deploy/cloudflare/staging.json` and `deploy/railway/staging.json` hold
 * that binding, applied live before PR #130 merges; the tests prove the committed files are exactly
 * it, and cover the unbound state (before the binding) through `unboundStagingEdge` and
 * `unboundStagingManifest`, derived from the committed files.
 */

/** The approved Staging hostnames, by role, in the configuration's order. */
export const STAGING_HOSTS = Object.freeze({
  'homeowner-web': 'fixora-staging-homeowner.nawazcoded.me',
  'technician-web': 'fixora-staging-technician.nawazcoded.me',
  'operations-web': 'fixora-staging-operations.nawazcoded.me',
  'contractor-web': 'fixora-staging-contractor.nawazcoded.me',
  'management-web': 'fixora-staging-management.nawazcoded.me',
  'fixora-api': 'fixora-staging-api.nawazcoded.me',
});

/**
 * `staging` (a copy of `deploy/cloudflare/staging.json`) with the approved hosts bound, the API's
 * cache bypass, and an acceptance naming OD-DEP-002-01 with the controls and surfaces of
 * `development`'s (the same six roles are bound).
 */
export function boundStagingEdge(staging, development) {
  const config = structuredClone(staging);
  for (const [role, host] of Object.entries(STAGING_HOSTS)) config.hosts[role] = host;
  config.cache = [{ role: 'fixora-api', mode: 'bypass' }];
  config.interimAcceptance = {
    decision: 'OD-DEP-002-01',
    environment: 'staging',
    controls: [...development.interimAcceptance.controls],
    surfaces: [...development.interimAcceptance.surfaces],
  };
  return config;
}

/**
 * `manifest` (a copy of `deploy/railway/staging.json`) as it becomes once those hosts are bound:
 * each bound public service with its custom domain on port 8080 and `PORT` 8080, and the API's
 * CORS origins the three bound unrestricted web roles (a staff role has none, FIX-SEC-005 Part 3b).
 */
export function boundStagingManifest(manifest) {
  const bound = structuredClone(manifest);
  for (const service of bound.services) {
    const host = STAGING_HOSTS[service.name];
    if (host === undefined) continue;
    service.customDomains = [{ hostname: host, targetPort: 8080 }];
    service.variables.PORT = '8080';
  }
  bound.services.find(
    (service) => service.name === 'fixora-api',
  ).variables.API_CORS_ALLOWED_ORIGINS = ['homeowner-web', 'technician-web', 'contractor-web']
    .map((role) => `https://${STAGING_HOSTS[role]}`)
    .join(',');
  return bound;
}

/**
 * `staging` (a copy of the bound `deploy/cloudflare/staging.json`) as it was before the binding:
 * every host null, no cache rule and no interim acceptance.
 */
export function unboundStagingEdge(staging) {
  const config = structuredClone(staging);
  for (const role of Object.keys(config.hosts)) config.hosts[role] = null;
  config.cache = [];
  delete config.interimAcceptance;
  return config;
}

/**
 * `manifest` (a copy of the bound `deploy/railway/staging.json`) as it was before the binding: no
 * custom domain, no `PORT` on a public service (the worker keeps its own) and the API's CORS none.
 */
export function unboundStagingManifest(manifest) {
  const unbound = structuredClone(manifest);
  for (const service of unbound.services) {
    if (service.customDomains === undefined) continue;
    delete service.customDomains;
    delete service.variables.PORT;
  }
  unbound.services.find(
    (service) => service.name === 'fixora-api',
  ).variables.API_CORS_ALLOWED_ORIGINS = 'none';
  return unbound;
}
