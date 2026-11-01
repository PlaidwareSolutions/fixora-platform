import {
  EDGE_ENVIRONMENTS,
  EDGE_ROLES,
  EDGE_SEGMENT,
  EDGE_TIERS,
  type EdgeBaseline,
  type EdgeFinding,
  type EdgeFindingCode,
  type EdgeRole,
  type EdgeSurface,
  type EdgeThreshold,
  type EdgeTier,
  edgePathSegments,
  edgePrefixCovers,
  parseEdgeBaseline,
} from './edge-baseline.js';

/**
 * The namespaces of the API host: the versioned API and the two unversioned namespaces (the
 * `API_PREFIX` and `UNVERSIONED_PREFIXES` of the API's router; the API's coverage test keeps the
 * two equal, decision D6). Every surface of the `api` role lies under one of them.
 */
export const EDGE_API_NAMESPACES = Object.freeze(['/api/v1', '/health', '/webhooks'] as const);

/**
 * The surfaces of the API host the sources require (decision D4): the protected surfaces of Initial
 * Deployment Specification section 23.2 (authentication, operations, management, partner, upload
 * initiation, the API itself), the provider webhooks and the health endpoints.
 */
export const EDGE_REQUIRED_API_SURFACES = Object.freeze([
  { id: 'api-auth', prefix: '/api/v1/auth' },
  { id: 'api-ops', prefix: '/api/v1/ops' },
  { id: 'api-manage', prefix: '/api/v1/manage' },
  { id: 'api-partner', prefix: '/api/v1/ecosystem' },
  { id: 'api-upload-initiation', prefix: '/api/v1', lastSegment: 'upload-requests' },
  { id: 'api-general', prefix: '/api/v1' },
  { id: 'webhooks', prefix: '/webhooks' },
  { id: 'health', prefix: '/health' },
] as const);

/** The lowest tier a surface of the API host may have, by surface (decision D4). */
const API_SURFACE_FLOOR: ReadonlyMap<string, EdgeTier> = new Map([
  ['api-ops', 'strict'],
  ['api-manage', 'strictest'],
]);

/** The lowest tier of every surface of a role with this access level (decision D4). */
const ACCESS_FLOOR: Readonly<Record<EdgeRole['access'], EdgeTier>> = Object.freeze({
  unrestricted: 'standard',
  restricted: 'strict',
  highly_restricted: 'strictest',
});

const rank = <T extends string>(order: readonly T[], value: T): number => order.indexOf(value);

/** True when a decided threshold resolves to an interactive challenge of any kind. */
function decidesChallenge(threshold: EdgeThreshold | undefined): boolean {
  return (
    threshold !== undefined &&
    'value' in threshold &&
    // a decided action may be a string or a structure: any mention of a challenge counts
    JSON.stringify(threshold.value).toLowerCase().includes('challenge')
  );
}

function validPath(path: string): boolean {
  return (
    path === '/' ||
    (path.startsWith('/') && edgePathSegments(path).every((s) => EDGE_SEGMENT.test(s)))
  );
}

class Findings {
  readonly list: EdgeFinding[] = [];

  add(code: EdgeFindingCode, path: string, message: string): void {
    this.list.push({ code, path, message });
  }
}

function checkSurface(out: Findings, role: EdgeRole, surface: EdgeSurface, at: string): void {
  const machine = role.kind === 'api';
  const { prefix, lastSegment } = surface.match;

  if (!validPath(prefix) || (lastSegment !== undefined && !EDGE_SEGMENT.test(lastSegment))) {
    out.add(
      'EDGE_BAD_PATH',
      `${at}/match`,
      'breaks the route grammar: absolute, lower-case segments, no trailing slash',
    );
  } else if (
    machine &&
    !EDGE_API_NAMESPACES.some((namespace) => edgePrefixCovers(namespace, prefix))
  ) {
    out.add(
      'EDGE_BAD_PATH',
      `${at}/match/prefix`,
      `lies outside the API namespaces ${EDGE_API_NAMESPACES.join(', ')}`,
    );
  }

  if (surface.waf.managed !== 'required') {
    out.add(
      'EDGE_POSTURE_WEAKER',
      `${at}/waf/managed`,
      'the managed WAF ruleset is required on every surface',
    );
  }
  const floors = [
    ACCESS_FLOOR[role.access],
    machine ? API_SURFACE_FLOOR.get(surface.id) : undefined,
  ];
  for (const floor of floors) {
    if (floor !== undefined && rank(EDGE_TIERS, surface.tier) < rank(EDGE_TIERS, floor)) {
      out.add('EDGE_POSTURE_WEAKER', `${at}/tier`, `must be at least ${floor}`);
    }
  }

  if (machine) {
    if (surface.cache !== 'bypass') {
      out.add(
        'EDGE_API_CACHED',
        `${at}/cache`,
        'an API-host response is never shared-cached (IDS 23.4)',
      );
    }
    if (surface.rateLimit === undefined && surface.authentication !== 'probe') {
      out.add(
        'EDGE_RATE_LIMIT_MISSING',
        `${at}/rateLimit`,
        'every API-host surface except the health probes has a rate-limit rule',
      );
    }
    if (surface.interactiveChallenge !== 'never') {
      out.add(
        'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
        `${at}/interactiveChallenge`,
        'a machine surface states "never"',
      );
    }
    if (decidesChallenge(surface.waf.action) || decidesChallenge(surface.rateLimit?.action)) {
      out.add(
        'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
        at,
        'a decided action challenges a machine caller',
      );
    }
  } else if (surface.cache === 'standard') {
    out.add(
      'EDGE_POSTURE_WEAKER',
      `${at}/cache`,
      'a web host caches static content only (IDS 23.4)',
    );
  }

  if (surface.turnstile !== undefined) {
    if (surface.authentication === 'authenticated') {
      out.add(
        'EDGE_TURNSTILE_ON_AUTHENTICATED',
        `${at}/turnstile`,
        'Turnstile serves unauthenticated flows only (IDS 23.3)',
      );
    } else if (surface.authentication === 'signature' || surface.authentication === 'probe') {
      out.add(
        'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
        `${at}/turnstile`,
        'providers and probes cannot answer a challenge',
      );
    }
  }
}

function checkRole(out: Findings, role: EdgeRole, at: string): void {
  if (role.access !== 'unrestricted' && role.accessMechanism === undefined) {
    out.add(
      'EDGE_POSTURE_WEAKER',
      `${at}/accessMechanism`,
      'a restricted role states how access is gated (OD-SEC-002-06)',
    );
  }
  const matchers = new Set<string>();
  role.surfaces.forEach((surface, index) => {
    const where = `${at}/surfaces/${String(index)}`;
    const key = `${surface.match.prefix}#${surface.match.lastSegment ?? ''}`;
    if (matchers.has(key)) {
      out.add(
        'EDGE_SURFACE_DUPLICATE',
        `${where}/match`,
        'another surface of the role has the same matcher',
      );
    }
    matchers.add(key);
    checkSurface(out, role, surface, where);
  });

  if (role.kind === 'api') {
    for (const required of EDGE_REQUIRED_API_SURFACES) {
      const surface = role.surfaces.find((candidate) => candidate.id === required.id);
      const lastSegment = 'lastSegment' in required ? required.lastSegment : undefined;
      if (surface === undefined) {
        out.add('EDGE_SURFACE_MISSING', `${at}/surfaces`, `no surface ${required.id}`);
      } else if (
        surface.match.prefix !== required.prefix ||
        surface.match.lastSegment !== lastSegment
      ) {
        out.add(
          'EDGE_SURFACE_MISSING',
          `${at}/surfaces`,
          `${required.id} does not match ${required.prefix}${lastSegment === undefined ? '' : ` ending in ${lastSegment}`}`,
        );
      }
    }
  } else if (
    !role.surfaces.some(
      (surface) => surface.match.prefix === '/' && surface.match.lastSegment === undefined,
    )
  ) {
    out.add(
      'EDGE_SURFACE_MISSING',
      `${at}/surfaces`,
      'a web role has a surface covering the whole host (prefix "/")',
    );
  }
}

function checkBaseline(out: Findings, baseline: EdgeBaseline): void {
  const environments = new Set<string>();
  baseline.environments.forEach((environment, index) => {
    if (
      !(EDGE_ENVIRONMENTS as readonly string[]).includes(environment) ||
      environments.has(environment)
    ) {
      out.add(
        'EDGE_ENVIRONMENT_NOT_ALLOWED',
        `#/environments/${String(index)}`,
        `only ${EDGE_ENVIRONMENTS.join(' and ')}, each once; production is FIX-DEP-003's and the owner's`,
      );
    }
    environments.add(environment);
  });

  const roles = new Set<string>();
  const surfaceIds = new Set<string>();
  baseline.roles.forEach((role, index) => {
    const at = `#/roles/${String(index)}`;
    if (roles.has(role.role))
      out.add('EDGE_SURFACE_DUPLICATE', `${at}/role`, `${role.role} is declared twice`);
    roles.add(role.role);
    role.surfaces.forEach((surface, surfaceIndex) => {
      if (surfaceIds.has(surface.id)) {
        out.add(
          'EDGE_SURFACE_DUPLICATE',
          `${at}/surfaces/${String(surfaceIndex)}/id`,
          `${surface.id} is declared twice`,
        );
      }
      surfaceIds.add(surface.id);
    });
    checkRole(out, role, at);
  });
  for (const role of Object.keys(EDGE_ROLES)) {
    if (!roles.has(role))
      out.add('EDGE_SURFACE_MISSING', '#/roles', `the public role ${role} has no entry`);
  }
}

/**
 * Validates a parsed `baseline.json` (decision D5): the shape of `parseEdgeBaseline`, then the rules
 * of the sources. Returns every finding; the real baseline yields none. A finding never repeats a
 * value of the document beyond the role and surface identifiers.
 */
export function validateEdgeBaseline(value: unknown): readonly EdgeFinding[] {
  const parsed = parseEdgeBaseline(value);
  if (parsed.baseline === undefined) return parsed.findings;
  const out = new Findings();
  checkBaseline(out, parsed.baseline);
  return out.list;
}
