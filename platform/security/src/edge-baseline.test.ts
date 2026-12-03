import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import {
  EDGE_DECISIONS,
  EDGE_FINDING_CODES,
  type EdgeBaseline,
  type EdgeFindingCode,
  matchEdgeSurfaces,
  parseEdgeBaseline,
} from './edge-baseline.js';
import { EDGE_REQUIRED_API_SURFACES, validateEdgeBaseline } from './edge-validate.js';

/** The committed file, read as FIX-DEP-004 or any tool would: plain JSON, no build. */
const REAL: unknown = JSON.parse(
  readFileSync(new URL('../edge/baseline.json', import.meta.url), 'utf8'),
);

/** A deep, writable copy of the committed file, for one deliberate violation. */
type Mutable<T> = T extends readonly (infer U)[]
  ? Mutable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mutable<T[K]> }
    : T;
type Draft = Mutable<EdgeBaseline>;
type DraftRole = Draft['roles'][number];
type DraftSurface = DraftRole['surfaces'][number];

/** The value, or a thrown error naming what the committed file lacks. */
function defined<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`the baseline has no ${what}`);
  return value;
}

const draft = (): Draft => structuredClone(REAL) as Draft;
const role = (doc: Draft, name: string): DraftRole =>
  defined(
    doc.roles.find((candidate) => candidate.role === name),
    name,
  );
const api = (doc: Draft): DraftRole => role(doc, 'fixora-api');
const surface = (doc: Draft, id: string): DraftSurface =>
  defined(
    api(doc).surfaces.find((candidate) => candidate.id === id),
    id,
  );
const site = (doc: Draft, name: string): DraftSurface =>
  defined(role(doc, name).surfaces[0], `${name} surface`);
const authLimit = (doc: Draft): NonNullable<DraftSurface['rateLimit']> =>
  defined(surface(doc, 'api-auth').rateLimit, 'api-auth rate limit');
const codes = (value: unknown): EdgeFindingCode[] =>
  [...new Set(validateEdgeBaseline(value).map((finding) => finding.code))].sort();

describe('the committed edge baseline (FIX-SEC-002, decisions D3 to D5)', () => {
  test('parses and yields zero findings', () => {
    expect(parseEdgeBaseline(REAL).findings).toEqual([]);
    expect(validateEdgeBaseline(REAL)).toEqual([]);
  });

  test('fixes no number: every threshold is unresolved, under a decision of plan section 1.6', () => {
    const thresholds: string[] = [];
    const walk = (value: unknown, key: string): void => {
      if (Array.isArray(value)) {
        value.forEach((item) => {
          walk(item, key);
        });
      } else if (typeof value === 'object' && value !== null) {
        if (key === 'accessMechanism' || key === 'originLock') {
          // a decided mechanism, not a threshold: ADR-0015 and FIX-SEC-005 Part 3b name them
          return;
        }
        if ('unresolved' in value || 'value' in value || 'decided' in value) {
          thresholds.push(JSON.stringify(value));
        } else {
          for (const [child, item] of Object.entries(value)) walk(item, child);
        }
      } else if (key !== 'version') {
        expect(typeof value, `${key}: no bare number or boolean`).toBe('string');
      }
    };
    walk(REAL, '#');
    expect(thresholds.length).toBeGreaterThan(0);
    for (const threshold of thresholds) {
      expect(threshold).toMatch(/^\{"unresolved":"OD-SEC-002-\d\d"\}$/);
    }
  });

  test('targets development and staging only and names every public role once', () => {
    const baseline = defined(parseEdgeBaseline(REAL).baseline, 'valid shape');
    expect(baseline.environments).toEqual(['development', 'staging']);
    expect(baseline.roles.map((candidate) => candidate.role).sort()).toEqual([
      'contractor-web',
      'fixora-api',
      'homeowner-web',
      'management-web',
      'operations-web',
      'technician-web',
    ]);
  });

  test('lists the fifteen owner decisions and every finding code of decision D5', () => {
    expect(Object.keys(EDGE_DECISIONS)).toEqual(
      Array.from({ length: 15 }, (_, i) => `OD-SEC-002-${String(i + 1).padStart(2, '0')}`),
    );
    expect(EDGE_FINDING_CODES).toEqual(
      expect.arrayContaining([
        'EDGE_THRESHOLD_INVENTED',
        'EDGE_DECISION_UNKNOWN',
        'EDGE_SURFACE_MISSING',
        'EDGE_RATE_LIMIT_MISSING',
        'EDGE_POSTURE_WEAKER',
        'EDGE_API_CACHED',
        'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
        'EDGE_TURNSTILE_ON_AUTHENTICATED',
        'EDGE_UNKNOWN_FIELD',
        'EDGE_SURFACE_DUPLICATE',
        'EDGE_ENVIRONMENT_NOT_ALLOWED',
        'EDGE_BAD_PATH',
      ]),
    );
  });
});

/** AC-03: each copy of the committed file, mutated once, yields exactly its code (plan section 1.5). */
const MUTATIONS: readonly [string, EdgeFindingCode, (doc: Draft) => void][] = [
  [
    'a bare 100 threshold',
    'EDGE_THRESHOLD_INVENTED',
    (doc) => {
      Object.assign(authLimit(doc), { requests: 100 });
    },
  ],
  [
    'a value without its decision',
    'EDGE_THRESHOLD_INVENTED',
    (doc) => {
      Object.assign(authLimit(doc), { period: { value: 60 } });
    },
  ],
  [
    'api-auth removed',
    'EDGE_SURFACE_MISSING',
    (doc) => {
      api(doc).surfaces = api(doc).surfaces.filter((candidate) => candidate.id !== 'api-auth');
    },
  ],
  [
    'a public role removed',
    'EDGE_SURFACE_MISSING',
    (doc) => {
      doc.roles = doc.roles.filter((candidate) => candidate.role !== 'contractor-web');
    },
  ],
  [
    'api-auth matching another prefix',
    'EDGE_SURFACE_MISSING',
    (doc) => {
      surface(doc, 'api-auth').match.prefix = '/api/v1/login';
    },
  ],
  [
    'the webhooks rule removed',
    'EDGE_RATE_LIMIT_MISSING',
    (doc) => {
      delete surface(doc, 'webhooks').rateLimit;
    },
  ],
  [
    'the manage tier standard',
    'EDGE_POSTURE_WEAKER',
    (doc) => {
      surface(doc, 'api-manage').tier = 'standard';
    },
  ],
  [
    'the ops tier standard',
    'EDGE_POSTURE_WEAKER',
    (doc) => {
      surface(doc, 'api-ops').tier = 'standard';
    },
  ],
  [
    'management-web below strictest',
    'EDGE_POSTURE_WEAKER',
    (doc) => {
      site(doc, 'management-web').tier = 'strict';
    },
  ],
  [
    'the managed WAF off',
    'EDGE_POSTURE_WEAKER',
    (doc) => {
      surface(doc, 'api-general').waf.managed = 'off';
    },
  ],
  [
    'a restricted role without an access mechanism',
    'EDGE_POSTURE_WEAKER',
    (doc) => {
      delete role(doc, 'operations-web').accessMechanism;
    },
  ],
  [
    'a web host caching beyond static content',
    'EDGE_POSTURE_WEAKER',
    (doc) => {
      site(doc, 'homeowner-web').cache = 'standard';
    },
  ],
  [
    'an API surface cache: standard',
    'EDGE_API_CACHED',
    (doc) => {
      surface(doc, 'api-general').cache = 'standard';
    },
  ],
  [
    'a challenge on /webhooks',
    'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
    (doc) => {
      surface(doc, 'webhooks').interactiveChallenge = 'permitted';
    },
  ],
  [
    'a decided challenge action on the API',
    'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
    (doc) => {
      surface(doc, 'api-general').waf.action = {
        value: 'managed_challenge',
        decided: 'OD-SEC-002-02',
      };
    },
  ],
  [
    'a decided challenge action written as a structure',
    'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
    (doc) => {
      surface(doc, 'webhooks').waf.action = {
        value: { mode: 'managed_challenge' },
        decided: 'OD-SEC-002-02',
      };
    },
  ],
  [
    'Turnstile on the health probes',
    'EDGE_CHALLENGE_ON_MACHINE_SURFACE',
    (doc) => {
      surface(doc, 'health').turnstile = defined(surface(doc, 'api-auth').turnstile, 'turnstile');
    },
  ],
  [
    'Turnstile on an authenticated flow',
    'EDGE_TURNSTILE_ON_AUTHENTICATED',
    (doc) => {
      surface(doc, 'api-ops').turnstile = defined(surface(doc, 'api-auth').turnstile, 'turnstile');
    },
  ],
  [
    'an extra skipServerAuth field',
    'EDGE_UNKNOWN_FIELD',
    (doc) => {
      Object.assign(surface(doc, 'api-ops'), { skipServerAuth: true });
    },
  ],
  [
    'an extra trustEdgeIdentity field on a role',
    'EDGE_UNKNOWN_FIELD',
    (doc) => {
      Object.assign(api(doc), { trustEdgeIdentity: true });
    },
  ],
  [
    'an unknown decision ID',
    'EDGE_DECISION_UNKNOWN',
    (doc) => {
      Object.assign(authLimit(doc), {
        requests: { unresolved: 'OD-SEC-002-99' },
      });
    },
  ],
  [
    'a decision that does not govern the field',
    'EDGE_DECISION_UNKNOWN',
    (doc) => {
      surface(doc, 'api-auth').waf.action = { unresolved: 'OD-SEC-002-01' };
    },
  ],
  [
    'a production environment',
    'EDGE_ENVIRONMENT_NOT_ALLOWED',
    (doc) => {
      doc.environments = ['development', 'staging', 'production'];
    },
  ],
  [
    'a duplicate matcher',
    'EDGE_SURFACE_DUPLICATE',
    (doc) => {
      api(doc).surfaces.push({ ...surface(doc, 'api-ops'), id: 'api-ops-copy' });
    },
  ],
  [
    'a duplicate surface identifier',
    'EDGE_SURFACE_DUPLICATE',
    (doc) => {
      api(doc).surfaces.push({
        ...surface(doc, 'api-ops'),
        match: { prefix: '/api/v1/ops/cases' },
      });
    },
  ],
  [
    'a prefix outside the API namespaces',
    'EDGE_BAD_PATH',
    (doc) => {
      api(doc).surfaces.push({
        ...surface(doc, 'api-ops'),
        id: 'internal',
        match: { prefix: '/internal' },
      });
    },
  ],
  [
    'a prefix with a trailing slash',
    'EDGE_BAD_PATH',
    (doc) => {
      api(doc).surfaces.push({
        ...surface(doc, 'api-ops'),
        id: 'ops-slash',
        match: { prefix: '/api/v1/ops/' },
      });
    },
  ],
  [
    'a missing field',
    'EDGE_SHAPE_INVALID',
    (doc) => {
      Reflect.deleteProperty(surface(doc, 'api-ops'), 'tier');
    },
  ],
];

describe('validateEdgeBaseline refuses each deliberate violation (AC-03)', () => {
  test.each(MUTATIONS)('%s gives %s', (_name, code, mutate) => {
    const doc = draft();
    mutate(doc);
    expect(codes(doc)).toEqual([code]);
  });

  test('a document that is not an object, or has no roles, is a shape finding', () => {
    expect(codes(null)).toEqual(['EDGE_SHAPE_INVALID']);
    expect(codes({ ...draft(), roles: [] })).toEqual(['EDGE_SHAPE_INVALID']);
  });

  test('a decided value under its own decision passes, and findings repeat no value', () => {
    const doc = draft();
    authLimit(doc).requests = { value: 4242, decided: 'OD-SEC-002-01' };
    expect(validateEdgeBaseline(doc)).toEqual([]);
    Object.assign(authLimit(doc), { requests: 4242 });
    const findings = validateEdgeBaseline(doc);
    expect(findings).toEqual([
      {
        code: 'EDGE_THRESHOLD_INVENTED',
        path: '#/roles/0/surfaces/0/rateLimit/requests',
        message: expect.any(String) as string,
      },
    ]);
    expect(JSON.stringify(findings)).not.toContain('4242');
  });
});

describe('matchEdgeSurfaces (decision D6)', () => {
  const baseline = defined(parseEdgeBaseline(REAL).baseline, 'valid shape');
  const apiRole = defined(
    baseline.roles.find((candidate) => candidate.role === 'fixora-api'),
    'fixora-api',
  );
  const ids = (path: string): string[] =>
    matchEdgeSurfaces(apiRole, path).map((candidate) => candidate.id);

  test('matches by whole segments, the most specific surface winning', () => {
    expect(ids('/api/v1')).toEqual(['api-general']);
    expect(ids('/api/v1/households/:id')).toEqual(['api-general']);
    expect(ids('/api/v1/auth')).toEqual(['api-auth']);
    expect(ids('/api/v1/authority')).toEqual(['api-general']);
    expect(ids('/api/v1/ops/cases/:id/assign')).toEqual(['api-ops']);
    expect(ids('/api/v1/manage/audit')).toEqual(['api-manage']);
    expect(ids('/api/v1/ecosystem/jobs')).toEqual(['api-partner']);
    expect(ids('/api/v1/diagnostics/:id/media/upload-requests')).toEqual(['api-upload-initiation']);
    // one trailing slash is the same path, as the router serves it
    expect(ids('/api/v1/diagnostics/:id/media/upload-requests/')).toEqual([
      'api-upload-initiation',
    ]);
    expect(ids('/webhooks/payments')).toEqual(['webhooks']);
    expect(ids('/health/live')).toEqual(['health']);
    expect(ids('/internal')).toEqual([]);
  });

  test('a web role covers its whole host with one surface', () => {
    for (const web of baseline.roles.filter((candidate) => candidate.kind === 'web')) {
      expect(matchEdgeSurfaces(web, '/any/page')).toHaveLength(1);
    }
  });

  test('the API role has exactly the surfaces the sources require', () => {
    expect(EDGE_REQUIRED_API_SURFACES.map((required) => required.id).sort()).toEqual(
      apiRole.surfaces.map((candidate) => candidate.id).sort(),
    );
  });
});
