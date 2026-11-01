import { type JsonValue, isRecord } from '@fixora/shared-types';

/**
 * The edge baseline of FIX-SEC-002 (decisions D3 and D4): the source-controlled declaration of the
 * Cloudflare controls for development and staging, `platform/security/edge/baseline.json`, which
 * FIX-DEP-004 applies. This module holds its closed shape, its vocabulary and the owner decisions a
 * threshold may name; `edge-validate.ts` holds the rules over a parsed baseline.
 *
 * A baseline names hosts by Deployment Manifest service role, never by hostname, and carries no
 * number of its own: every threshold is `{ "unresolved": "OD-SEC-002-NN" }` until the owner decides
 * it, then `{ "value": ..., "decided": "OD-SEC-002-NN" }` (plan section 1.6). Edge controls never
 * replace server authentication or authorisation (Architecture Constitution section 20.10), so the
 * shape is closed: a field such as `skipServerAuth` cannot exist.
 */

/** Every finding code of the edge baseline (decision D5, plus `EDGE_SHAPE_INVALID`). */
export const EDGE_FINDING_CODES = Object.freeze([
  /** A threshold is a bare value, or a value without the owner decision that fixed it. */
  'EDGE_THRESHOLD_INVENTED',
  /** A threshold names a decision that does not exist, or one that does not govern that field. */
  'EDGE_DECISION_UNKNOWN',
  /** A required surface (IDS 23.2, `/webhooks`, `/health`) or a public role is absent. */
  'EDGE_SURFACE_MISSING',
  /** A rate-limited API-host surface has no rate-limit rule. */
  'EDGE_RATE_LIMIT_MISSING',
  /** A posture is weaker than the sources allow (managed WAF off, tier or access too low). */
  'EDGE_POSTURE_WEAKER',
  /** An API-host surface may be shared-cached (IDS 23.4). */
  'EDGE_API_CACHED',
  /** An interactive challenge could reach a machine caller: API clients, providers, probes. */
  'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
  /** Turnstile on a surface that serves authenticated callers only (IDS 23.3). */
  'EDGE_TURNSTILE_ON_AUTHENTICATED',
  /** A field outside the closed shape. */
  'EDGE_UNKNOWN_FIELD',
  /** A role, a surface identifier or a matcher is declared twice. */
  'EDGE_SURFACE_DUPLICATE',
  /** An environment other than development or staging (production is FIX-DEP-003's and the owner's). */
  'EDGE_ENVIRONMENT_NOT_ALLOWED',
  /** A path outside the API's namespaces, or one that breaks the route grammar. */
  'EDGE_BAD_PATH',
  /** A required field is missing or has the wrong type or vocabulary. */
  'EDGE_SHAPE_INVALID',
] as const);

export type EdgeFindingCode = (typeof EDGE_FINDING_CODES)[number];

/** One finding: a stable code, a JSON pointer into the baseline and a message that repeats no value. */
export interface EdgeFinding {
  readonly code: EdgeFindingCode;
  readonly path: string;
  readonly message: string;
}

/**
 * The owner decisions a threshold may name (plan section 1.6) and the fields each governs. A
 * decision that governs no field is listed so that naming it is recognised and refused precisely.
 */
export const EDGE_DECISIONS = Object.freeze({
  'OD-SEC-002-01': {
    topic: 'edge rate-limit requests, period, counting characteristic and action per surface',
    governs: [
      'rateLimit.requests',
      'rateLimit.period',
      'rateLimit.characteristic',
      'rateLimit.action',
    ],
  },
  'OD-SEC-002-02': {
    topic: 'WAF ruleset sensitivity and action per role; what stricter and strictest mean',
    governs: ['waf.sensitivity', 'waf.action'],
  },
  'OD-SEC-002-03': { topic: 'Cloudflare plan and spend', governs: ['plan'] },
  'OD-SEC-002-04': { topic: 'hostnames per environment, and therefore the origins', governs: [] },
  'OD-SEC-002-05': {
    topic: 'edge exposure of /health/live and /health/ready',
    governs: ['exposure'],
  },
  'OD-SEC-002-06': {
    topic: 'Operations and Management access mechanism',
    governs: ['accessMechanism'],
  },
  'OD-SEC-002-07': {
    topic: 'origin lock-down and trust of a proxy client address',
    governs: ['originLock'],
  },
  'OD-SEC-002-08': { topic: 'the error category of 429', governs: [] },
  'OD-SEC-002-09': { topic: 'fail closed for limited and challenged routes', governs: [] },
  'OD-SEC-002-10': {
    topic: 'rate-limit numbers: security configuration or governed Policy values',
    governs: [],
  },
  'OD-SEC-002-11': {
    topic: 'Turnstile flows, widget mode and key provisioning',
    governs: ['turnstile.enabled'],
  },
  'OD-SEC-002-12': { topic: 'the specification additions for Turnstile', governs: [] },
  'OD-SEC-002-13': {
    topic: 'what FIX-DEP-004 applies beyond DNS, TLS, routing and WAF',
    governs: [],
  },
  'OD-SEC-002-14': {
    topic: 'the edge request-body limit relative to API_BODY_LIMIT_BYTES',
    governs: ['bodyLimit'],
  },
  'OD-SEC-002-15': {
    topic: 'basic secure headers and HSTS for the API',
    governs: ['secureHeaders'],
  },
} as const satisfies Record<string, { topic: string; governs: readonly string[] }>);

export type EdgeDecisionId = keyof typeof EDGE_DECISIONS;

/** A value the owner has not fixed yet, or one the owner fixed by the named decision. */
export type EdgeThreshold =
  | { readonly unresolved: EdgeDecisionId }
  | { readonly value: JsonValue; readonly decided: EdgeDecisionId };

/** The only environments a baseline may target (decision D1). */
export const EDGE_ENVIRONMENTS = Object.freeze(['development', 'staging'] as const);

/**
 * The public service roles of the Deployment Manifest and their service type: the API and the five
 * web clients. `scripts/edge-baseline-mirror.test.mjs` keeps this list equal to the manifest YAML.
 */
export const EDGE_ROLES = Object.freeze({
  'fixora-api': 'api',
  'homeowner-web': 'web',
  'technician-web': 'web',
  'operations-web': 'web',
  'contractor-web': 'web',
  'management-web': 'web',
} as const);

export type EdgeRoleName = keyof typeof EDGE_ROLES;
export type EdgeRoleKind = (typeof EDGE_ROLES)[EdgeRoleName];

/** Access levels in increasing order; `unrestricted` is a role the manifest gives no `access`. */
export const EDGE_ACCESS_LEVELS = Object.freeze([
  'unrestricted',
  'restricted',
  'highly_restricted',
] as const);
export type EdgeAccess = (typeof EDGE_ACCESS_LEVELS)[number];

/** Relative WAF postures in increasing order; what each means concretely is OD-SEC-002-02. */
export const EDGE_TIERS = Object.freeze(['standard', 'strict', 'strictest'] as const);
export type EdgeTier = (typeof EDGE_TIERS)[number];

export const EDGE_CACHE_MODES = Object.freeze(['bypass', 'static-only', 'standard'] as const);
export type EdgeCacheMode = (typeof EDGE_CACHE_MODES)[number];

/**
 * Who reaches a surface, as the server authenticates it: anonymous requests are served, only
 * authenticated principals (users, staff, partners), signed provider webhooks, or health probes.
 */
export const EDGE_AUTHENTICATION = Object.freeze([
  'anonymous-allowed',
  'authenticated',
  'signature',
  'probe',
] as const);
export type EdgeAuthentication = (typeof EDGE_AUTHENTICATION)[number];

/** The flow kinds Initial Deployment Specification section 23.3 names as suitable for Turnstile. */
export const TURNSTILE_ELIGIBLE_FLOWS = Object.freeze([
  'signup',
  'password-recovery',
  'public-lead-form',
  'suspicious-unauthenticated',
] as const);
export type TurnstileEligibleFlow = (typeof TURNSTILE_ELIGIBLE_FLOWS)[number];

/** `active`, or `pending`: the matcher anticipates a route shape the API does not serve yet. */
export const EDGE_SURFACE_STATUSES = Object.freeze(['active', 'pending'] as const);
export type EdgeSurfaceStatus = (typeof EDGE_SURFACE_STATUSES)[number];

/**
 * Segment matching: `prefix` covers itself and every path below it (`/api/v1` covers `GET /api/v1`
 * and `/api/v1/x`, never `/api/v1x`; `/` covers the whole host). With `lastSegment`, only the paths
 * below `prefix` whose last segment is that literal.
 */
export interface EdgeMatch {
  readonly prefix: string;
  readonly lastSegment?: string;
}

export interface EdgeWaf {
  /** The provider's managed ruleset: `required`; anything else is a weaker posture. */
  readonly managed: 'required' | 'off';
  readonly sensitivity: EdgeThreshold;
  readonly action: EdgeThreshold;
}

export interface EdgeRateLimit {
  readonly requests: EdgeThreshold;
  readonly period: EdgeThreshold;
  /** What is counted (an address, a header, a token): not fixed here, see OD-SEC-002-07. */
  readonly characteristic: EdgeThreshold;
  readonly action: EdgeThreshold;
}

export interface EdgeTurnstile {
  /** The IDS 23.3 flow kinds that may be challenged on this surface; which are is OD-SEC-002-11. */
  readonly eligibleFlows: readonly TurnstileEligibleFlow[];
  /** The token is verified by the server; the edge never decides a pass. */
  readonly verification: 'server';
  readonly enabled: EdgeThreshold;
}

export interface EdgeSurface {
  readonly id: string;
  readonly status: EdgeSurfaceStatus;
  readonly match: EdgeMatch;
  readonly authentication: EdgeAuthentication;
  readonly waf: EdgeWaf;
  readonly rateLimit?: EdgeRateLimit;
  readonly cache: EdgeCacheMode;
  /** `never` on a machine surface; absent where the WAF action (OD-SEC-002-02) decides. */
  readonly interactiveChallenge?: 'never' | 'permitted';
  readonly tier: EdgeTier;
  /** Whether the surface is reachable through the edge at all (the health endpoints, OD-SEC-002-05). */
  readonly exposure?: EdgeThreshold;
  readonly turnstile?: EdgeTurnstile;
}

export interface EdgeRole {
  readonly role: EdgeRoleName;
  readonly kind: EdgeRoleKind;
  readonly access: EdgeAccess;
  /** Whether the origin accepts traffic that did not pass the edge (OD-SEC-002-07). */
  readonly originLock: EdgeThreshold;
  /** Required on an `api` role: the edge request-body limit (OD-SEC-002-14). */
  readonly bodyLimit?: EdgeThreshold;
  /** Required on a restricted role: how access is gated (OD-SEC-002-06). */
  readonly accessMechanism?: EdgeThreshold;
  readonly secureHeaders?: EdgeThreshold;
  readonly surfaces: readonly EdgeSurface[];
}

export interface EdgeBaseline {
  readonly version: 1;
  readonly requirement: 'FIX-SEC-002';
  readonly description?: string;
  readonly environments: readonly string[];
  readonly plan: EdgeThreshold;
  readonly roles: readonly EdgeRole[];
}

/** The parsed baseline when the shape holds, and every shape finding otherwise. */
export interface EdgeBaselineParse {
  readonly baseline: EdgeBaseline | undefined;
  readonly findings: readonly EdgeFinding[];
}

const KEBAB = /^[a-z0-9][a-z0-9-]*$/;

/** The literal-segment grammar of a route path (`ROUTE_GRAMMAR.literalSegment` of the API). */
export const EDGE_SEGMENT = KEBAB;

/** The segments of a path: `/` has none. */
export function edgePathSegments(path: string): readonly string[] {
  return path === '/' ? [] : path.slice(1).split('/');
}

/** True when `prefix` covers `path` by whole segments. */
export function edgePrefixCovers(prefix: string, path: string): boolean {
  return prefix === '/' || path === prefix || path.startsWith(`${prefix}/`);
}

function matches(match: EdgeMatch, requested: string): boolean {
  // the router serves a path with one trailing slash as the path without it; so does the edge
  const path = requested.length > 1 && requested.endsWith('/') ? requested.slice(0, -1) : requested;
  if (!edgePrefixCovers(match.prefix, path)) return false;
  if (match.lastSegment === undefined) return true;
  const segments = edgePathSegments(path);
  return (
    segments.length > edgePathSegments(match.prefix).length &&
    segments[segments.length - 1] === match.lastSegment
  );
}

/** A `lastSegment` matcher names one operation, so it outranks any prefix; then the deeper prefix. */
function specificity(match: EdgeMatch): number {
  return (match.lastSegment === undefined ? 0 : 1_000) + edgePathSegments(match.prefix).length;
}

/**
 * The most specific surfaces of `role` that cover `path` (a route pattern such as
 * `/api/v1/ops/cases/:id` or a request path). A well-formed baseline answers exactly one surface for
 * every route; none means the route is uncovered and more than one means the matchers are ambiguous.
 */
export function matchEdgeSurfaces(role: EdgeRole, path: string): readonly EdgeSurface[] {
  const covering = role.surfaces.filter((surface) => matches(surface.match, path));
  const best = Math.max(-1, ...covering.map((surface) => specificity(surface.match)));
  return covering.filter((surface) => specificity(surface.match) === best);
}

class ShapeReader {
  readonly findings: EdgeFinding[] = [];

  add(code: EdgeFindingCode, path: string, message: string): void {
    this.findings.push({ code, path, message });
  }

  /** Reports every key outside `allowed`; returns false when the value is not an object. */
  object(
    value: unknown,
    path: string,
    allowed: readonly string[],
  ): value is Record<string, unknown> {
    if (!isRecord(value) || Array.isArray(value)) {
      this.add('EDGE_SHAPE_INVALID', path, 'must be an object');
      return false;
    }
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) {
        this.add(
          'EDGE_UNKNOWN_FIELD',
          `${path}/${key}`,
          `"${key}" is not a field of the closed shape`,
        );
      }
    }
    return true;
  }

  oneOf<T extends string>(value: unknown, path: string, vocabulary: readonly T[]): T | undefined {
    if (typeof value === 'string' && (vocabulary as readonly string[]).includes(value)) {
      return value as T;
    }
    this.add('EDGE_SHAPE_INVALID', path, `must be one of ${vocabulary.join(', ')}`);
    return undefined;
  }

  string(value: unknown, path: string): string | undefined {
    if (typeof value === 'string' && value.length > 0) return value;
    this.add('EDGE_SHAPE_INVALID', path, 'must be a non-empty string');
    return undefined;
  }

  /** A threshold for `field`: an unresolved or decided reference to a decision governing it. */
  threshold(value: unknown, path: string, field: string): void {
    if (!isRecord(value) || Array.isArray(value)) {
      this.add(
        'EDGE_THRESHOLD_INVENTED',
        path,
        'a threshold is {"unresolved": decision} or {"value": ..., "decided": decision}, never a bare value',
      );
      return;
    }
    const keys = Object.keys(value);
    let id: unknown;
    if ('value' in value) {
      if (!('decided' in value) || value.value === null) {
        this.add('EDGE_THRESHOLD_INVENTED', path, 'a value needs the owner decision that fixed it');
        return;
      }
      id = value.decided;
      for (const key of keys.filter((k) => k !== 'value' && k !== 'decided')) {
        this.add('EDGE_UNKNOWN_FIELD', `${path}/${key}`, `"${key}" is not a field of a threshold`);
      }
    } else if ('unresolved' in value) {
      id = value.unresolved;
      for (const key of keys.filter((k) => k !== 'unresolved')) {
        this.add(
          key === 'decided' ? 'EDGE_THRESHOLD_INVENTED' : 'EDGE_UNKNOWN_FIELD',
          `${path}/${key}`,
          `"${key}" is not a field of an unresolved threshold`,
        );
      }
    } else {
      this.add('EDGE_THRESHOLD_INVENTED', path, 'a threshold names "unresolved" or "decided"');
      return;
    }
    const decision =
      typeof id === 'string' && Object.hasOwn(EDGE_DECISIONS, id)
        ? EDGE_DECISIONS[id as EdgeDecisionId]
        : undefined;
    if (decision === undefined) {
      this.add('EDGE_DECISION_UNKNOWN', path, 'names no owner decision of FIX-SEC-002');
    } else if (!(decision.governs as readonly string[]).includes(field)) {
      this.add('EDGE_DECISION_UNKNOWN', path, `names a decision that does not govern ${field}`);
    }
  }

  optionalThreshold(
    record: Record<string, unknown>,
    key: string,
    path: string,
    field: string,
  ): void {
    if (key in record) this.threshold(record[key], `${path}/${key}`, field);
  }
}

const TOP_FIELDS = ['version', 'requirement', 'description', 'environments', 'plan', 'roles'];
const ROLE_FIELDS = [
  'role',
  'kind',
  'access',
  'originLock',
  'bodyLimit',
  'accessMechanism',
  'secureHeaders',
  'surfaces',
];
const SURFACE_FIELDS = [
  'id',
  'status',
  'match',
  'authentication',
  'waf',
  'rateLimit',
  'cache',
  'interactiveChallenge',
  'tier',
  'exposure',
  'turnstile',
];

function readSurface(reader: ShapeReader, value: unknown, path: string, kind: EdgeRoleKind): void {
  if (!reader.object(value, path, SURFACE_FIELDS)) return;
  const id = reader.string(value.id, `${path}/id`);
  if (id !== undefined && !KEBAB.test(id)) {
    reader.add(
      'EDGE_SHAPE_INVALID',
      `${path}/id`,
      'must be lower-case letters, digits and hyphens',
    );
  }
  reader.oneOf(value.status, `${path}/status`, EDGE_SURFACE_STATUSES);
  if (reader.object(value.match, `${path}/match`, ['prefix', 'lastSegment'])) {
    reader.string(value.match.prefix, `${path}/match/prefix`);
    if ('lastSegment' in value.match)
      reader.string(value.match.lastSegment, `${path}/match/lastSegment`);
  }
  const authentication = reader.oneOf(
    value.authentication,
    `${path}/authentication`,
    EDGE_AUTHENTICATION,
  );
  if (reader.object(value.waf, `${path}/waf`, ['managed', 'sensitivity', 'action'])) {
    reader.oneOf(value.waf.managed, `${path}/waf/managed`, ['required', 'off'] as const);
    reader.threshold(value.waf.sensitivity, `${path}/waf/sensitivity`, 'waf.sensitivity');
    reader.threshold(value.waf.action, `${path}/waf/action`, 'waf.action');
  }
  if ('rateLimit' in value) {
    const fields = ['requests', 'period', 'characteristic', 'action'];
    if (reader.object(value.rateLimit, `${path}/rateLimit`, fields)) {
      for (const field of fields) {
        reader.threshold(
          value.rateLimit[field],
          `${path}/rateLimit/${field}`,
          `rateLimit.${field}`,
        );
      }
    }
  }
  reader.oneOf(value.cache, `${path}/cache`, EDGE_CACHE_MODES);
  if ('interactiveChallenge' in value) {
    reader.oneOf(value.interactiveChallenge, `${path}/interactiveChallenge`, [
      'never',
      'permitted',
    ] as const);
  }
  reader.oneOf(value.tier, `${path}/tier`, EDGE_TIERS);
  reader.optionalThreshold(value, 'exposure', path, 'exposure');
  if (authentication === 'probe' && kind === 'api' && !('exposure' in value)) {
    reader.add('EDGE_SHAPE_INVALID', `${path}/exposure`, 'a probe surface states its exposure');
  }
  if ('turnstile' in value) {
    const at = `${path}/turnstile`;
    if (reader.object(value.turnstile, at, ['eligibleFlows', 'verification', 'enabled'])) {
      const flows = value.turnstile.eligibleFlows;
      if (!Array.isArray(flows) || flows.length === 0) {
        reader.add('EDGE_SHAPE_INVALID', `${at}/eligibleFlows`, 'must be a non-empty list');
      } else {
        flows.forEach((flow: unknown, index) => {
          reader.oneOf(flow, `${at}/eligibleFlows/${String(index)}`, TURNSTILE_ELIGIBLE_FLOWS);
        });
        if (new Set(flows).size !== flows.length) {
          reader.add('EDGE_SHAPE_INVALID', `${at}/eligibleFlows`, 'lists a flow twice');
        }
      }
      reader.oneOf(value.turnstile.verification, `${at}/verification`, ['server'] as const);
      reader.threshold(value.turnstile.enabled, `${at}/enabled`, 'turnstile.enabled');
    }
  }
}

function readRole(reader: ShapeReader, value: unknown, path: string): void {
  if (!reader.object(value, path, ROLE_FIELDS)) return;
  const role = reader.oneOf(
    value.role,
    `${path}/role`,
    Object.keys(EDGE_ROLES) as readonly EdgeRoleName[],
  );
  const kind = reader.oneOf(value.kind, `${path}/kind`, ['api', 'web'] as const);
  if (role !== undefined && kind !== undefined && EDGE_ROLES[role] !== kind) {
    reader.add(
      'EDGE_SHAPE_INVALID',
      `${path}/kind`,
      `${role} is a service of type ${EDGE_ROLES[role]}`,
    );
  }
  reader.oneOf(value.access, `${path}/access`, EDGE_ACCESS_LEVELS);
  reader.threshold(value.originLock, `${path}/originLock`, 'originLock');
  reader.optionalThreshold(value, 'bodyLimit', path, 'bodyLimit');
  if (kind === 'api' && !('bodyLimit' in value)) {
    reader.add('EDGE_SHAPE_INVALID', `${path}/bodyLimit`, 'an api role states its edge body limit');
  }
  reader.optionalThreshold(value, 'accessMechanism', path, 'accessMechanism');
  reader.optionalThreshold(value, 'secureHeaders', path, 'secureHeaders');
  if (!Array.isArray(value.surfaces) || value.surfaces.length === 0) {
    reader.add('EDGE_SHAPE_INVALID', `${path}/surfaces`, 'must be a non-empty list');
    return;
  }
  value.surfaces.forEach((surface: unknown, index) => {
    readSurface(reader, surface, `${path}/surfaces/${String(index)}`, kind ?? 'web');
  });
}

/**
 * Reads a parsed `baseline.json` against the closed shape. Shape findings only (unknown fields,
 * missing or mistyped fields, invented thresholds, unknown decisions); the baseline is returned only
 * when there are none. `validateEdgeBaseline` adds the posture rules. Findings, never exceptions.
 */
export function parseEdgeBaseline(value: unknown): EdgeBaselineParse {
  const reader = new ShapeReader();
  const root = '#';
  if (reader.object(value, root, TOP_FIELDS)) {
    if (value.version !== 1) reader.add('EDGE_SHAPE_INVALID', '#/version', 'must be 1');
    if (value.requirement !== 'FIX-SEC-002') {
      reader.add('EDGE_SHAPE_INVALID', '#/requirement', 'must be FIX-SEC-002');
    }
    if ('description' in value) reader.string(value.description, '#/description');
    const environments = value.environments;
    if (
      !Array.isArray(environments) ||
      environments.length === 0 ||
      !environments.every((environment) => typeof environment === 'string')
    ) {
      reader.add('EDGE_SHAPE_INVALID', '#/environments', 'must be a non-empty list of names');
    }
    reader.threshold(value.plan, '#/plan', 'plan');
    if (!Array.isArray(value.roles) || value.roles.length === 0) {
      reader.add('EDGE_SHAPE_INVALID', '#/roles', 'must be a non-empty list');
    } else {
      value.roles.forEach((role: unknown, index) => {
        readRole(reader, role, `#/roles/${String(index)}`);
      });
    }
  }
  return reader.findings.length === 0
    ? { baseline: value as EdgeBaseline, findings: [] }
    : { baseline: undefined, findings: reader.findings };
}
