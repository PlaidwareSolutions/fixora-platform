import { fixtureTrades } from './trades-stub';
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
 *
 * FIX-MGMT-005 D-9 adds the lifecycle routes (validate, approve, activate, retire) with the domain's
 * rules as the routes answer them: the PE-12 transitions (`POLICY_VERSION_TRANSITION_INVALID`), the
 * expected version (`VERSION_CONFLICT`), the reason bounds (`RISK_TRANSITION_REASON_REQUIRED`), the
 * power-action rule (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn` is false), the PE-19
 * separation (`POLICY_APPROVAL_SEPARATION_REQUIRED` when `actor` approves a version it created,
 * outside Development), a back-dated activation (`POLICY_EFFECTIVE_WINDOW_INVALID`) and the closing
 * of the predecessor at the same scope; and `previewPolicy`, which records nothing. `actor` stands for
 * the signed-in staff member: a test switches it to act as a second person.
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
/** And manages the trades, so may choose one for a version (C-10). */
export const POLICY_TRADE_ME = me([
  'policy-version.read',
  'policy-version.create',
  'geography.read',
  'trade.manage',
]);
/** May read policies, may not author or read decisions. */
export const POLICY_READER_ME = me(['policy-version.read']);
/** Every lifecycle permission and the preview, as `platform_admin` holds them. */
export const POLICY_LIFECYCLE_ME = me([
  'policy-version.read',
  'policy-version.create',
  'policy-version.validate',
  'policy-version.approve',
  'policy-version.activate',
  'policy-version.retire',
  'policy-decision.read',
  'policy.preview',
  'geography.read',
]);

/** FIX-MGMT-008: every step of a price, the trades and the markets, as `platform_admin` holds them. */
export const PRICING_ME = me([
  'policy-version.read',
  'policy-version.create',
  'policy-version.validate',
  'policy-version.approve',
  'policy-version.activate',
  'policy-version.retire',
  'geography.read',
  'trade.manage',
]);

/** The same without the right to approve. */
export const PRICING_NO_APPROVE_ME = me([
  'policy-version.read',
  'policy-version.create',
  'policy-version.validate',
  'policy-version.activate',
  'policy-version.retire',
  'geography.read',
  'trade.manage',
]);

interface StubVersion {
  policy_version_id: string;
  policy_version: string;
  state: 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'ACTIVE' | 'RETIRED';
  version: number;
  scope: { geography: Record<string, string>; trade?: string };
  effective_from: string | null;
  effective_to: string | null;
  state_changed_at: string;
  activated_at: string | null;
  retired_at: string | null;
  values: Record<string, unknown>;
  created_at: string;
  approved_at: string | null;
  created_by?: string;
}
interface StubPolicy {
  name: string;
  owner: string;
  declared: boolean;
  parameters: Record<string, string> | null;
  /** C-10: a version of it may be for one trade. */
  tradeScopes?: true;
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

export const PRICES = 'service.minimum-job-price';
export const HVAC_ID = '40000000-0000-4000-8000-000000000011';

/** The policy of the lowest job prices with no version yet, and a second active trade. */
export function pricingStub(): PoliciesStub {
  const stub = new PoliciesStub();
  stub.policies.push({
    name: PRICES,
    owner: 'service-execution',
    declared: true,
    parameters: { minimumAmountMinor: 'integer', currency: 'string', placeholder: 'boolean' },
    tradeScopes: true,
    versions: [],
  });
  stub.trades.push({ id: HVAC_ID, trade_code: 'HVAC', retired_at: null, skills: [] });
  return stub;
}

/** A price already in use when the page opens. */
export function priceInUse(ps: PoliciesStub, scope: StubVersion['scope'], cents: number): void {
  const versions = ps.policy(PRICES)?.versions;
  const number = (versions?.length ?? 0) + 1;
  versions?.push({
    ...v1(`50000000-0000-4000-8000-00000000000${String(number)}`, 'ACTIVE', {
      minimumAmountMinor: cents,
      currency: 'USD',
      placeholder: true,
    }),
    policy_version: `v${String(number)}`,
    scope,
  });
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
const LIFECYCLE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  validate: ['expected_version'],
  approve: ['expected_version', 'reason'],
  activate: ['expected_version', 'reason', 'effective_from', 'effective_to'],
  retire: ['expected_version', 'reason'],
};
const FROM: Readonly<Record<string, StubVersion['state'] | 'NOT_ACTIVE'>> = {
  validate: 'DRAFT',
  approve: 'VALIDATED',
  activate: 'APPROVED',
};
const PREVIEW_FIELDS = ['subject_type', 'subject_id', 'scope', 'context'];
const POWER = ['approve', 'activate', 'retire'];
let next = 100;

export class PoliciesStub {
  policies: StubPolicy[] = fixturePolicies();
  trades = fixtureTrades();
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  failNext: ApiAnswer | undefined;
  /** The signed-in staff member, as the server would know them (FIX-MGMT-005). */
  actor = 'admin-a';
  /** The deployment the stub answers as: the author's own approval is refused outside development. */
  environment: 'development' | 'staging' = 'staging';
  /** False: every power action is refused without a recent sign-in. */
  recentSignIn = true;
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
          trade_scopes: p.tradeScopes === true,
        })),
      });
    }
    if (method === 'GET' && path === '/api/v1/manage/markets') {
      return ok({ markets: fixtureMarkets() });
    }
    if (method === 'GET' && path === '/api/v1/manage/trades') {
      return ok({ trades: this.trades });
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
      // the contract never carries an actor: the stub's own bookkeeping stays out
      const detail: Record<string, unknown> = { ...found.v, policy_name: found.p.name };
      delete detail.created_by;
      return ok(detail);
    }
    const step =
      /^\/api\/v1\/manage\/policy-versions\/([0-9a-f-]{36})\/(validate|approve|activate|retire)$/.exec(
        path,
      );
    if (method === 'POST' && step !== null) {
      return this.keyed(`${step[2] ?? ''} ${step[1] ?? ''}`, key, request.body, () =>
        this.step(step[2] ?? '', step[1] ?? '', (request.body ?? {}) as Record<string, unknown>),
      );
    }
    const preview = /^\/api\/v1\/manage\/policies\/([^/]+)\/preview$/.exec(path);
    if (method === 'POST' && preview !== null) {
      if (key !== undefined) this.violations.push(`POST preview: an Idempotency-Key was sent`);
      return this.preview(decodeURIComponent(preview[1] ?? ''), request.body);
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
    return this.keyed(name, key, body, () => this.apply(name, policy, body));
  }

  private keyed(
    what: string,
    key: string | undefined,
    raw: unknown,
    apply: () => ApiAnswer,
  ): ApiAnswer {
    if (key === undefined || key === '') {
      this.violations.push(`POST ${what}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    const fingerprint = `${what} ${JSON.stringify(raw ?? {})}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const answer = apply();
    // a refusal for a fresh sign-in is not stored: the same key is confirmed again after it
    if (answer.status < 500 && answer.status !== 401) this.stored.set(key, { fingerprint, answer });
    return answer;
  }

  private step(operation: string, id: string, body: Record<string, unknown>): ApiAnswer {
    const extra = Object.keys(body).filter((f) => !(LIFECYCLE_FIELDS[operation] ?? []).includes(f));
    if (extra.length > 0) this.violations.push(`POST ${operation}: fields ${extra.join(',')}`);
    if (this.failNext !== undefined) {
      const answer = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    if (POWER.includes(operation) && !this.recentSignIn) {
      return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    }
    const found = this.policies
      .flatMap((p) => p.versions.map((v) => ({ p, v })))
      .find(({ v }) => v.policy_version_id === id);
    if (found === undefined) return err(404, 'POLICY_VERSION_NOT_FOUND');
    const { p, v } = found;
    if (typeof body.expected_version !== 'number') return err(400, 'EXPECTED_VERSION_REQUIRED');
    if (operation !== 'validate') {
      const reason = body.reason;
      if (typeof reason !== 'string' || reason === '') {
        return err(400, 'RISK_TRANSITION_REASON_REQUIRED', { reason: 'missing' });
      }
      if (reason.length > 1000) {
        return err(400, 'RISK_TRANSITION_REASON_REQUIRED', { reason: 'too-long' });
      }
    }
    const effective = operation === 'retire' && v.state !== 'ACTIVE' ? 'abandon' : operation;
    const from = FROM[operation];
    if (
      (from !== undefined && v.state !== from) ||
      (operation === 'retire' && v.state === 'RETIRED')
    ) {
      return err(409, 'POLICY_VERSION_TRANSITION_INVALID', { from: v.state, operation: effective });
    }
    if (body.expected_version !== v.version) return err(409, 'VERSION_CONFLICT');
    const now = new Date().toISOString();
    if (
      operation === 'approve' &&
      v.created_by === this.actor &&
      this.environment !== 'development'
    ) {
      return err(409, 'POLICY_APPROVAL_SEPARATION_REQUIRED', {
        reason: 'self-approval-environment',
      });
    }
    if (operation === 'activate') {
      if (v.effective_from !== null && Date.parse(v.effective_from) < Date.now()) {
        return err(422, 'POLICY_EFFECTIVE_WINDOW_INVALID', { reason: 'back-dated' });
      }
      const start = v.effective_from ?? now;
      for (const other of p.versions) {
        if (
          other !== v &&
          other.state === 'ACTIVE' &&
          JSON.stringify(other.scope) === JSON.stringify(v.scope) &&
          other.effective_to === null
        ) {
          other.effective_to = start;
          other.version += 1;
        }
      }
      v.effective_from = start;
      v.activated_at = now;
    }
    v.state =
      operation === 'validate'
        ? 'VALIDATED'
        : operation === 'approve'
          ? 'APPROVED'
          : operation === 'activate'
            ? 'ACTIVE'
            : 'RETIRED';
    if (operation === 'approve') v.approved_at = now;
    if (operation === 'retire') v.retired_at = now;
    v.state_changed_at = now;
    v.version += 1;
    const answer = {
      policy_version_id: v.policy_version_id,
      policy_name: p.name,
      policy_version: v.policy_version,
      state: v.state,
      version: v.version,
      effective_from: v.effective_from,
      effective_to: v.effective_to,
    };
    return ok(
      operation === 'retire'
        ? { ...answer, operation: effective === 'abandon' ? 'abandon' : 'retire' }
        : answer,
    );
  }

  private preview(name: string, raw: unknown): ApiAnswer {
    const body = (raw ?? {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((f) => !PREVIEW_FIELDS.includes(f));
    if (extra.length > 0) this.violations.push(`POST preview: fields ${extra.join(',')}`);
    if (this.failNext !== undefined) {
      const answer = this.failNext;
      this.failNext = undefined;
      return answer;
    }
    const policy = this.policy(name);
    if (!policy?.declared) return err(404, 'POLICY_NOT_DECLARED');
    const context = body.context;
    if (typeof context !== 'object' || context === null || Array.isArray(context)) {
      return err(422, 'POLICY_CONTEXT_INVALID', { violation: 'not-object' });
    }
    const active = policy.versions.find((v) => v.state === 'ACTIVE');
    if (active === undefined) return err(403, 'POLICY_UNRESOLVED', { basis: 'NO_ACTIVE_VERSION' });
    return ok({
      policy_name: name,
      policy_version: active.policy_version,
      outcome: 'allow',
      reason_codes: ['VETO_WINDOW_PUBLISHED'],
    });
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
    const { trade, ...scope } = raw as Record<string, unknown>;
    if (trade !== undefined && policy.tradeScopes !== true) {
      return err(400, 'POLICY_SCOPE_INVALID', { reason: 'trade-not-supported' });
    }
    if (
      trade !== undefined &&
      !this.trades.some((one) => one.id === trade && one.retired_at === null)
    ) {
      return err(400, 'POLICY_SCOPE_INVALID', { reason: 'unknown-node' });
    }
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
      scope: { geography, ...(typeof trade === 'string' ? { trade } : {}) },
      effective_from: (body.effective_from as string | undefined) ?? null,
      effective_to: (body.effective_to as string | undefined) ?? null,
      state_changed_at: new Date().toISOString(),
      activated_at: null,
      retired_at: null,
      values: body.values as Record<string, unknown>,
      created_at: new Date().toISOString(),
      approved_at: null,
      created_by: this.actor,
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
