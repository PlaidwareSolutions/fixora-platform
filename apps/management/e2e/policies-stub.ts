import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, MARKET_ID, type Recorded, fixtureMarkets } from './geography-stub';

/**
 * A real-shaped stand-in for the Trust & Risk policy routes the policy screens call (FIX-MGMT-004
 * D-10), and `listMarkets` for the scope choice. It keeps state and answers with the contract's
 * envelopes and codes: the create body's closed fields and shapes (`RISK_REQUEST_INVALID` naming the
 * fields), an undeclared policy (`POLICY_NOT_DECLARED`), a scope node that does not exist
 * (`POLICY_SCOPE_INVALID` `unknown-node`), unknown versions and decisions, and idempotency (a replay of
 * the same key and body). It checks the bearer, the `Idempotency-Key` of every POST and the closed
 * body fields; anything else is a violation a test asserts is empty. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const AT = '2026-11-20T10:00:00.000Z';

export const VETO = 'trust-risk.deletion-veto-window';
export const FLAGS = 'fixture.every-kind';
export const LEGACY = 'legacy.removed-policy';
export const V1_ID = '60000000-0000-4000-8000-000000000001';
export const DECISION_ID = '70000000-0000-4000-8000-000000000001';

const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;
const me = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: { data: { ...data, permissions }, meta: {} },
});

export const POLICY_ADMIN_ME = me([
  'policy-version.read',
  'policy-version.create',
  'policy-decision.read',
  'geography.read',
]);
/** May read policies, may not author or read decisions. */
export const POLICY_READER_ME = me(['policy-version.read']);

interface StubVersion {
  policy_version_id: string;
  policy_version: string;
  state: 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'ACTIVE' | 'RETIRED';
  version: number;
  scope: { geography: Record<string, string> };
  effective_from: string | null;
  effective_to: string | null;
  state_changed_at: string;
  activated_at: string | null;
  retired_at: string | null;
  values: Record<string, unknown>;
  created_at: string;
  approved_at: string | null;
}
interface StubPolicy {
  name: string;
  owner: string;
  declared: boolean;
  parameters: Record<string, string> | null;
  versions: StubVersion[];
}

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (payload: unknown, status = 200): ApiAnswer => ({
  status,
  body: { data: payload, meta: { request_id: NIL, correlation_id: NIL } },
});

function v1(id: string, state: StubVersion['state'], values: Record<string, unknown>): StubVersion {
  return {
    policy_version_id: id,
    policy_version: 'v1',
    state,
    version: 4,
    scope: { geography: {} },
    effective_from: AT,
    effective_to: null,
    state_changed_at: AT,
    activated_at: AT,
    retired_at: state === 'RETIRED' ? AT : null,
    values,
    created_at: AT,
    approved_at: AT,
  };
}

export function fixturePolicies(): StubPolicy[] {
  return [
    {
      name: FLAGS,
      owner: 'trust-risk',
      declared: true,
      parameters: { codes: 'string-list', enabled: 'boolean', label: 'string', ratio: 'number' },
      versions: [],
    },
    {
      name: LEGACY,
      owner: 'trust-risk',
      declared: false,
      parameters: null,
      versions: [v1('60000000-0000-4000-8000-000000000009', 'RETIRED', { limit: 3 })],
    },
    {
      name: VETO,
      owner: 'trust-risk',
      declared: true,
      parameters: { vetoWindowHours: 'integer' },
      versions: [v1(V1_ID, 'ACTIVE', { vetoWindowHours: 24 })],
    },
  ];
}

const DECISION = {
  decision_id: DECISION_ID,
  operation_id: NIL,
  policy_name: VETO,
  policy_version: 'v1',
  subject: { type: 'deletion_intent', id: '80000000-0000-4000-8000-000000000001' },
  inputs: { scope: {}, context: { subjectKind: 'deletion-intent' } },
  outcome: 'allow',
  reason_codes: ['VETO_WINDOW_PUBLISHED'],
  evaluated_at: AT,
  service_version: 'stub',
  request_id: null,
  correlation_id: NIL,
  causation_id: null,
  actor: { type: 'system', id: NIL },
  recorded_at: AT,
};

/** A version as the list answers it: no values and no authoring instants. */
function summaryOf(v: StubVersion) {
  return {
    policy_version_id: v.policy_version_id,
    policy_version: v.policy_version,
    state: v.state,
    version: v.version,
    scope: v.scope,
    effective_from: v.effective_from,
    effective_to: v.effective_to,
    state_changed_at: v.state_changed_at,
    activated_at: v.activated_at,
    retired_at: v.retired_at,
  };
}

const CREATE_FIELDS = ['scope', 'values', 'effective_from', 'effective_to'];
let next = 100;

export class PoliciesStub {
  policies: StubPolicy[] = fixturePolicies();
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  failNext: ApiAnswer | undefined;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  policy(name: string): StubPolicy | undefined {
    return this.policies.find((p) => p.name === name);
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      // the shell's own admission read is checked by the shared stub; this one is ours
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (method === 'GET' && path === '/api/v1/manage/policies') {
      return ok({
        policies: this.policies.map((p) => ({
          name: p.name,
          owner: p.owner,
          declared: p.declared,
          registered: p.versions.length > 0,
          active_versions: p.versions
            .filter((v) => v.state === 'ACTIVE')
            .map((v) => v.policy_version),
          parameters: p.parameters,
        })),
      });
    }
    if (method === 'GET' && path === '/api/v1/manage/markets') {
      return ok({ markets: fixtureMarkets() });
    }
    const versions = /^\/api\/v1\/manage\/policies\/([^/]+)\/versions$/.exec(path);
    if (versions !== null) {
      const name = decodeURIComponent(versions[1] ?? '');
      const policy = this.policy(name);
      if (method === 'GET') {
        if (policy === undefined) return err(404, 'POLICY_NOT_DECLARED');
        return ok({
          policy_name: name,
          versions: policy.versions.map(summaryOf),
        });
      }
      if (method === 'POST') return this.create(name, policy, key, request.body);
    }
    const version = /^\/api\/v1\/manage\/policy-versions\/([0-9a-f-]{36})$/.exec(path);
    if (method === 'GET' && version !== null) {
      const found = this.policies
        .flatMap((p) => p.versions.map((v) => ({ p, v })))
        .find(({ v }) => v.policy_version_id === version[1]);
      if (found === undefined) return err(404, 'POLICY_VERSION_NOT_FOUND');
      return ok({ ...found.v, policy_name: found.p.name });
    }
    const decision = /^\/api\/v1\/manage\/policy-decisions\/([0-9a-f-]{36})$/.exec(path);
    if (method === 'GET' && decision !== null) {
      return decision[1] === DECISION_ID ? ok(DECISION) : err(404, 'POLICY_DECISION_NOT_FOUND');
    }
    this.violations.push(`${method} ${path}: not a route of this screen`);
    return err(404, 'API_ROUTE_NOT_FOUND');
  };

  private create(
    name: string,
    policy: StubPolicy | undefined,
    key: string | undefined,
    raw: unknown,
  ): ApiAnswer {
    if (key === undefined || key === '') {
      this.violations.push(`POST ${name}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    const body = (raw ?? {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((f) => !CREATE_FIELDS.includes(f));
    if (extra.length > 0) this.violations.push(`POST ${name}: fields ${extra.join(',')}`);
    const fingerprint = `${name} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const answer = this.apply(name, policy, body);
    if (answer.status < 500) this.stored.set(key, { fingerprint, answer });
    return answer;
  }

  private apply(
    name: string,
    policy: StubPolicy | undefined,
    body: Record<string, unknown>,
  ): ApiAnswer {
    if (this.failNext !== undefined) {
      const answer = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    if (!policy?.declared) return err(404, 'POLICY_NOT_DECLARED');
    const raw: unknown = body.scope;
    if (typeof raw !== 'object' || raw === null) {
      return err(400, 'RISK_REQUEST_INVALID', { fields: ['scope'] });
    }
    const scope = raw as Record<string, unknown>;
    if (typeof scope.market === 'string' && scope.market !== MARKET_ID) {
      return err(400, 'POLICY_SCOPE_INVALID', { reason: 'unknown-node' });
    }
    if (typeof body.values !== 'object' || body.values === null) {
      return err(400, 'RISK_REQUEST_INVALID', { fields: ['values'] });
    }
    for (const field of ['effective_from', 'effective_to']) {
      const at = body[field];
      if (at !== undefined && (typeof at !== 'string' || Number.isNaN(Date.parse(at)))) {
        return err(400, 'RISK_REQUEST_INVALID', { fields: [field] });
      }
    }
    const geography: Record<string, string> =
      typeof scope.market === 'string'
        ? { country: 'US', state: 'US-TX', market: scope.market }
        : Object.fromEntries(Object.entries(scope).map(([k, v]) => [k, String(v)]));
    const number = policy.versions.length + 1;
    const created: StubVersion = {
      policy_version_id: `60000000-0000-4000-8000-${String(++next).padStart(12, '0')}`,
      policy_version: `v${String(number)}`,
      state: 'DRAFT',
      version: 1,
      scope: { geography },
      effective_from: (body.effective_from as string | undefined) ?? null,
      effective_to: (body.effective_to as string | undefined) ?? null,
      state_changed_at: new Date().toISOString(),
      activated_at: null,
      retired_at: null,
      values: body.values as Record<string, unknown>,
      created_at: new Date().toISOString(),
      approved_at: null,
    };
    policy.versions.push(created);
    const answer = {
      policy_version_id: created.policy_version_id,
      policy_version: created.policy_version,
      state: created.state,
      version: created.version,
      effective_from: created.effective_from,
      effective_to: created.effective_to,
    };
    return ok({ ...answer, policy_name: name }, 201);
  }
}
