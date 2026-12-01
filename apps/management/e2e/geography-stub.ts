import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';

/**
 * A real-shaped stand-in for the Home Intelligence geography routes the markets screen calls
 * (FIX-MGMT-002 D-10). It keeps state and answers with the contract's envelopes and codes, applying
 * the server's rules the screen depends on: the expected version (`VERSION_CONFLICT`), a ZIP of
 * another region (`HOME_POSTAL_CODE_COVERED`), the region's state (`HOME_SERVICE_REGION_TRANSITION_
 * INVALID`), the coverage version step, and idempotency (a replay of the same key and body). It also
 * checks what it is sent: the bearer, the `Idempotency-Key` of every POST and the closed set of body
 * fields; anything else is a violation a test asserts is empty. It proves this app against the
 * contract, not the server.
 */

export const ME_ID = '11111111-1111-4111-8111-111111111111';
const NIL = '00000000-0000-4000-8000-000000000000';

export const ADMIN_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ME_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: ['policy-version.read', 'geography.read', 'geography.manage'],
    },
    meta: {},
  },
};

/** Admitted to the shell but without the markets key. */
export const NO_GEOGRAPHY_ME: MeAnswer = {
  status: 200,
  body: {
    data: { ...(ADMIN_ME.body as { data: object }).data, permissions: ['policy-version.read'] },
    meta: {},
  },
};

/** May read the markets, may not change them. */
export const READ_ONLY_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      ...(ADMIN_ME.body as { data: object }).data,
      permissions: ['policy-version.read', 'geography.read'],
    },
    meta: {},
  },
};

export const MARKET_ID = '10000000-0000-4000-8000-000000000001';
export const REGION_ID = '20000000-0000-4000-8000-000000000001';
export const OTHER_REGION_ID = '20000000-0000-4000-8000-000000000002';
export const COMMUNITY_ID = '30000000-0000-4000-8000-000000000001';

interface StubCommunity {
  community_id: string;
  service_region_id: string;
  display_name: string;
  postal_codes: string[];
  version: number;
  updated_at: string;
}
interface StubRegion {
  service_region_id: string;
  market_id: string;
  display_name: string;
  status: 'OPEN' | 'CLOSED';
  coverage_version: number;
  postal_codes: string[];
  version: number;
  updated_at: string;
  communities: StubCommunity[];
}
interface StubMarket {
  market_id: string;
  display_name: string;
  country_code: string;
  jurisdiction_code: string;
  time_zone: string;
  status: 'ACTIVE' | 'INACTIVE';
  version: number;
  updated_at: string;
  service_regions: StubRegion[];
}

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly key: string | undefined;
  readonly body: unknown;
}

const AT = '2026-11-20T10:00:00.000Z';
const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (data: unknown): ApiAnswer => ({
  status: 200,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
});

const FIELDS: Record<string, readonly string[]> = {
  market: ['expected_version', 'display_name', 'time_zone'],
  region: ['expected_version', 'display_name'],
  coverage: ['expected_version', 'postal_codes'],
  open: ['expected_version'],
  close: ['expected_version'],
  community: ['expected_version', 'display_name'],
};

export function fixtureMarkets(): StubMarket[] {
  return [
    {
      market_id: MARKET_ID,
      display_name: 'Fixture market',
      country_code: 'US',
      jurisdiction_code: 'US-TX',
      time_zone: 'America/Chicago',
      status: 'ACTIVE',
      version: 2,
      updated_at: AT,
      service_regions: [
        {
          service_region_id: REGION_ID,
          market_id: MARKET_ID,
          display_name: 'Fixture region',
          status: 'CLOSED',
          coverage_version: 1,
          postal_codes: ['00001', '00002'],
          version: 3,
          updated_at: AT,
          communities: [
            {
              community_id: COMMUNITY_ID,
              service_region_id: REGION_ID,
              display_name: 'Fixture community',
              postal_codes: ['00001'],
              version: 1,
              updated_at: AT,
            },
          ],
        },
        {
          service_region_id: OTHER_REGION_ID,
          market_id: MARKET_ID,
          display_name: 'Other region',
          status: 'OPEN',
          coverage_version: 1,
          postal_codes: ['00009'],
          version: 1,
          updated_at: AT,
          communities: [],
        },
      ],
    },
  ];
}

/** The record as a command answers it: the list item without its children. */
function withoutKey<T extends object>(record: T, key: keyof T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
}

export class GeographyStub {
  markets: StubMarket[] = fixtureMarkets();
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  failNext: { match: RegExp; answer: ApiAnswer } | undefined;
  /** Hold every answer of the list this long (a slow read). */
  listDelayMs = 0;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  region(id: string): StubRegion | undefined {
    return this.markets.flatMap((m) => m.service_regions).find((r) => r.service_region_id === id);
  }

  /** Another person's change: the version moves on under the screen. */
  bumpRegion(id: string, change: Partial<StubRegion> = {}): void {
    const region = this.region(id);
    if (region === undefined) return;
    Object.assign(region, change, { version: region.version + 1 });
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (this.failNext?.match.test(path) === true) {
      const { answer } = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    if (method === 'GET' && path === '/api/v1/manage/markets') {
      return { ...ok({ markets: this.markets }), delayMs: this.listDelayMs };
    }
    if (method !== 'POST') {
      this.violations.push(`${method} ${path}: not a route of this screen`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    const route = this.route(path);
    if (route === undefined) {
      this.violations.push(`${method} ${path}: not a route of this screen`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (key === undefined || key === '') {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((f) => !(FIELDS[route.kind] ?? []).includes(f));
    if (extra.length > 0) this.violations.push(`${method} ${path}: fields ${extra.join(',')}`);
    const fingerprint = `${path} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const answer = this.apply(route, body);
    if (answer.status < 500) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private route(path: string): { kind: string; id: string } | undefined {
    const m =
      /^\/api\/v1\/manage\/(markets|service-regions|communities)\/([0-9a-f-]{36})(?:\/(coverage|open|close))?$/.exec(
        path,
      );
    if (m === null) return undefined;
    const [, base, id, tail] = m;
    if (base === 'markets' && tail === undefined) return { kind: 'market', id: id ?? '' };
    if (base === 'communities' && tail === undefined) return { kind: 'community', id: id ?? '' };
    if (base === 'service-regions') return { kind: tail ?? 'region', id: id ?? '' };
    return undefined;
  }

  private apply(route: { kind: string; id: string }, body: Record<string, unknown>): ApiAnswer {
    const expected = body.expected_version;
    if (typeof expected !== 'number') return err(400, 'EXPECTED_VERSION_REQUIRED');
    if (route.kind === 'market') {
      const market = this.markets.find((m) => m.market_id === route.id);
      if (market === undefined) return err(404, 'HOME_GEOGRAPHY_NOT_FOUND');
      if (market.version !== expected) {
        return err(409, 'VERSION_CONFLICT', { current_version: market.version });
      }
      if (body.display_name === undefined && body.time_zone === undefined) {
        return err(400, 'HOME_REQUEST_INVALID', { fields: ['display_name', 'time_zone'] });
      }
      if (typeof body.display_name === 'string') market.display_name = body.display_name;
      if (typeof body.time_zone === 'string') market.time_zone = body.time_zone;
      market.version += 1;
      return ok(withoutKey(market, 'service_regions'));
    }
    if (route.kind === 'community') {
      const community = this.markets
        .flatMap((m) => m.service_regions)
        .flatMap((r) => r.communities)
        .find((c) => c.community_id === route.id);
      if (community === undefined) return err(404, 'HOME_GEOGRAPHY_NOT_FOUND');
      if (community.version !== expected) {
        return err(409, 'VERSION_CONFLICT', { current_version: community.version });
      }
      community.display_name = String(body.display_name);
      community.version += 1;
      return ok(community);
    }
    const region = this.region(route.id);
    if (region === undefined) return err(404, 'HOME_GEOGRAPHY_NOT_FOUND');
    if (region.version !== expected) {
      return err(409, 'VERSION_CONFLICT', { current_version: region.version });
    }
    if (route.kind === 'region') {
      region.display_name = String(body.display_name);
    } else if (route.kind === 'open' || route.kind === 'close') {
      const target = route.kind === 'open' ? 'OPEN' : 'CLOSED';
      if (region.status === target) {
        return err(409, 'HOME_SERVICE_REGION_TRANSITION_INVALID', {
          current_status: region.status,
        });
      }
      region.status = target;
    } else if (route.kind === 'coverage') {
      const codes = body.postal_codes;
      if (
        !Array.isArray(codes) ||
        !codes.every((c) => typeof c === 'string' && /^[0-9]{5}$/.test(c))
      ) {
        return err(400, 'HOME_REQUEST_INVALID', { fields: ['postal_codes'] });
      }
      const others = this.markets
        .flatMap((m) => m.service_regions)
        .filter((r) => r.service_region_id !== region.service_region_id)
        .flatMap((r) => r.postal_codes);
      if (codes.some((c) => others.includes(c as string)))
        return err(409, 'HOME_POSTAL_CODE_COVERED');
      region.postal_codes = [...new Set(codes as string[])].sort();
      region.coverage_version += 1;
    }
    region.version += 1;
    return ok(withoutKey(region, 'communities'));
  }
}
