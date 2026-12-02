import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import {
  EDGE_API_NAMESPACES,
  type EdgeBaseline,
  type EdgeSurface,
  matchEdgeSurfaces,
  parseEdgeBaseline,
  validateEdgeBaseline,
} from '@fixora/platform-security';
import { describe, expect, test } from 'vitest';

import { API_PREFIX, type RouteDefinition, UNVERSIONED_PREFIXES } from './http/router.js';
import { apiRoutes } from './routes/index.js';
import { stubApiDomainsWithStreams } from './test-support/domains.js';

/**
 * The gate that keeps the edge baseline and the running API equal (FIX-SEC-002, decision D6): the
 * baseline's API-host namespaces are exactly `API_PREFIX` and `UNVERSIONED_PREFIXES`, and every route
 * the bootstrap composes resolves to exactly one most-specific surface of the `fixora-api` role,
 * one whose authentication fits the route. A route added outside the baseline, or a baseline that
 * loses a surface, fails here before FIX-DEP-004 applies anything at the edge.
 */
const baselinePath = createRequire(import.meta.url).resolve(
  '@fixora/platform-security/edge/baseline.json',
);
const REAL: unknown = JSON.parse(readFileSync(baselinePath, 'utf8'));
/** The API's role in the edge baseline (a deployment-manifest role, not an authorisation role). */
const API_BASELINE_ROLE = 'fixora-api';

const identity = {
  service_name: 'fixora-api',
  service_version: 'edge-coverage',
  environment: 'development',
} as const;
const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };
const ROUTES = apiRoutes(identity, HEALTH, stubApiDomainsWithStreams());
const NAMESPACES = [API_PREFIX, ...UNVERSIONED_PREFIXES].sort();

function parsed(value: unknown): EdgeBaseline {
  const { baseline, findings } = parseEdgeBaseline(value);
  if (baseline === undefined) throw new Error(`baseline shape: ${JSON.stringify(findings)}`);
  return baseline;
}

/** Whether the surface's declared callers admit the route as the pipeline authenticates it. */
function fits(route: RouteDefinition, surface: EdgeSurface): boolean {
  if (route.probe) return surface.authentication === 'probe';
  if (route.auth === 'signature') return surface.authentication === 'signature';
  if (route.auth === 'anonymous') return surface.authentication === 'anonymous-allowed';
  return (
    surface.authentication === 'anonymous-allowed' || surface.authentication === 'authenticated'
  );
}

/** Every way the baseline and the API's routes disagree; empty when they agree. */
function coverageProblems(value: unknown, routes: readonly RouteDefinition[]): string[] {
  const role = parsed(value).roles.find((candidate) => candidate.role === API_BASELINE_ROLE);
  if (role === undefined) return ['the baseline has no fixora-api role'];
  const problems: string[] = [];

  const prefixes = role.surfaces
    .filter((surface) => surface.match.lastSegment === undefined)
    .map((surface) => surface.match.prefix);
  const roots = [
    ...new Set(
      prefixes.filter(
        (prefix) => !prefixes.some((other) => other !== prefix && prefix.startsWith(`${other}/`)),
      ),
    ),
  ].sort();
  if (JSON.stringify(roots) !== JSON.stringify(NAMESPACES)) {
    problems.push(`the API-host prefixes ${roots.join(', ')} are not ${NAMESPACES.join(', ')}`);
  }

  for (const route of routes) {
    const name = `${route.method} ${route.path} (${route.operationId})`;
    const surfaces = matchEdgeSurfaces(role, route.path);
    const [surface] = surfaces;
    if (surface === undefined) {
      problems.push(`${name} is covered by no surface`);
    } else if (surfaces.length > 1) {
      problems.push(`${name} is covered by ${surfaces.map((s) => s.id).join(' and ')} at once`);
    } else if (surface.status === 'pending') {
      problems.push(
        `${name} reaches the pending surface ${surface.id}: confirm it and mark it active`,
      );
    } else if (!fits(route, surface)) {
      problems.push(`${name} does not fit the ${surface.authentication} surface ${surface.id}`);
    }
  }
  return problems;
}

/** A writable copy of the committed baseline, enough of it to remove or relabel a surface. */
interface Draft {
  roles: { role: string; surfaces: { id: string; authentication: string }[] }[];
}
const draft = (): Draft => structuredClone(REAL) as Draft;
const apiSurfaces = (doc: Draft): Draft['roles'][number] => {
  const role = doc.roles.find((candidate) => candidate.role === API_BASELINE_ROLE);
  if (role === undefined) throw new Error('the baseline has no fixora-api role');
  return role;
};

function withoutSurface(id: string): Draft {
  const doc = draft();
  const role = apiSurfaces(doc);
  role.surfaces = role.surfaces.filter((surface) => surface.id !== id);
  return doc;
}

describe('the edge baseline covers every API route (FIX-SEC-002, decision D6)', () => {
  test('the validator and the router agree on the API-host namespaces', () => {
    expect([...EDGE_API_NAMESPACES].sort()).toEqual(NAMESPACES);
  });

  test('the committed baseline is valid and covers every route exactly once', () => {
    expect(validateEdgeBaseline(REAL)).toEqual([]);
    expect(ROUTES.length).toBeGreaterThan(0);
    expect(coverageProblems(REAL, ROUTES)).toEqual([]);
  });

  test('without api-general, GET /api/v1 is uncovered', () => {
    expect(coverageProblems(withoutSurface('api-general'), ROUTES)).toContain(
      'GET /api/v1 (getApiRoot) is covered by no surface',
    );
  });

  test('without webhooks, the prefixes no longer equal the router namespaces', () => {
    expect(coverageProblems(withoutSurface('webhooks'), ROUTES)).toEqual([
      `the API-host prefixes /api/v1, /health are not ${NAMESPACES.join(', ')}`,
    ]);
  });

  test('a probe route must reach the probe surface', () => {
    const mislabelled = draft();
    for (const surface of apiSurfaces(mislabelled).surfaces) {
      if (surface.id === 'health') surface.authentication = 'anonymous-allowed';
    }
    expect(coverageProblems(mislabelled, ROUTES)).toEqual([
      'GET /health/live (getHealthLive) does not fit the anonymous-allowed surface health',
      'GET /health/ready (getHealthReady) does not fit the anonymous-allowed surface health',
    ]);
  });
});
