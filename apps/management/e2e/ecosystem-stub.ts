import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the Ecosystem partner and integration routes the partners screen calls
 * (FIX-MGMT-009 D-14). It keeps state and answers with the contract's envelopes and codes, applying
 * the server's rules the screen depends on: the integration machine (FIX-ECO-003; a move it does not
 * list is `ECOSYSTEM_INVALID_STATE_TRANSITION`), activation only on a passed test
 * (`ECOSYSTEM_PRECONDITION_NOT_MET`), a credential reference before configure and test
 * (`INTEGRATION_CREDENTIAL_REQUIRED`), the expected version (`VERSION_CONFLICT`), the destination
 * guard (`INTEGRATION_ENDPOINT_REFUSED` for an address on `refusedHosts`), the power-action rule
 * (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn` is false) and idempotency (a replay of the same
 * key and body). It returns endpoint addresses redacted, as the server does. With `canary` set it
 * plants a secret in fields the contract does not have, which the screen must never show or log.
 * It checks the bearer, the `Idempotency-Key` of every POST and the closed body fields; anything
 * else is a violation a test asserts is empty. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const AT = '2026-11-30T09:00:00.000Z';
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const LABEL = /^[a-z0-9][a-z0-9-]*$/;
const VARIABLE = /^INTEGRATION_SECRET_[A-Z0-9]+(_[A-Z0-9]+)*$/;

export const CANARY = 'CANARY-SECRET-9f2c1e7b';

export const PARTNER_ID = '60000000-0000-4000-8000-000000000001';
export const INTEGRATION_ID = '70000000-0000-4000-8000-000000000001';
export const ENTITLEMENT_ID = '73000000-0000-4000-8000-000000000001';
export const ITEM_ID = '74000000-0000-4000-8000-000000000001';

const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;

export const ECOSYSTEM_KEYS = [
  'ecosystem.partner.read',
  'ecosystem.partner.create',
  'ecosystem.entitlement.change',
  'ecosystem.integration.read',
  'ecosystem.integration.configure',
  'ecosystem.integration.state.change',
  'ecosystem.attention-item.read',
  'ecosystem.attention-item.resolve',
];

const me = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: { data: { ...data, permissions: ['policy-version.read', ...permissions] }, meta: {} },
});

export const PARTNERS_ME = me(ECOSYSTEM_KEYS);
/** Admitted to the shell, without the partners key. */
export const NO_PARTNERS_ME = me(['trade.manage']);
/** May read partners only: no integration, no item, no command. */
export const PARTNER_READER_ME = me(['ecosystem.partner.read']);

type State = 'DRAFT' | 'CONFIGURED' | 'TESTING' | 'ACTIVE' | 'FAILED' | 'DEGRADED' | 'DISABLED';

interface StubEndpoint {
  id: string;
  address: string;
  retired_at: string | null;
  created_at: string;
}
interface StubReference {
  id: string;
  purpose: 'OUTBOUND_SIGNING' | 'INBOUND_VERIFICATION';
  webhook_endpoint_id: string | null;
  variable_name: string;
  registered_at: string;
  retired_at: string | null;
}
interface StubIntegration {
  id: string;
  partner_id: string;
  adapter_key: string;
  state: State;
  state_changed_at: string;
  version: number;
  last_test: { outcome: 'PASSED' | 'REFUSED' | 'AMBIGUOUS'; tested_at: string } | null;
  created_at: string;
  updated_at: string;
  endpoints: StubEndpoint[];
  references: StubReference[];
}
interface StubPartner {
  id: string;
  partner_key: string;
  display_name: string;
  created_at: string;
}
interface StubEntitlement {
  id: string;
  partner_id: string;
  entitlement_key: string;
  current: boolean;
  grant_reason_code: string;
  granted_at: string;
  revoke_reason_code: string | null;
  revoked_at: string | null;
  version: number;
}
interface StubItem {
  id: string;
  kind: string;
  partner_id: string;
  integration_id: string | null;
  subject_id: string;
  reason_code: string;
  raised_at: string;
  state: 'OPEN' | 'RESOLVED';
  resolved_at: string | null;
  resolution_code: string | null;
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

const FIELDS: Record<string, readonly string[]> = {
  'create-partner': ['partner_key', 'display_name'],
  grant: ['entitlement_key', 'reason_code'],
  revoke: ['expected_version', 'reason_code'],
  'create-integration': ['partner_id', 'adapter_key'],
  configure: ['expected_version'],
  test: ['expected_version'],
  activate: ['expected_version'],
  degrade: ['expected_version', 'reason_code'],
  recover: ['expected_version', 'reason_code'],
  disable: ['expected_version', 'reason_code'],
  'webhook-endpoints': ['expected_version', 'url'],
  'retire-endpoint': ['expected_version'],
  'credential-rotations': ['expected_version', 'add', 'retire_reference_id'],
  'test-delivery': ['webhook_endpoint_id'],
  resolve: ['resolution_code'],
};

/** The moves of FIX-ECO-003 the screen's commands make, as `from -> to`. */
const MOVES: Record<string, readonly (readonly [State, State])[]> = {
  configure: [
    ['DRAFT', 'CONFIGURED'],
    ['FAILED', 'CONFIGURED'],
    ['DISABLED', 'CONFIGURED'],
  ],
  activate: [['TESTING', 'ACTIVE']],
  degrade: [['ACTIVE', 'DEGRADED']],
  recover: [['DEGRADED', 'ACTIVE']],
  disable: [
    ['ACTIVE', 'DISABLED'],
    ['DEGRADED', 'DISABLED'],
  ],
};

let next = 100;
const newId = (prefix: string): string =>
  `${prefix}-0000-4000-8000-${String(++next).padStart(12, '0')}`;

const redact = (address: string): string => `${new URL(address).origin}/…`;

export class EcosystemStub {
  partners: StubPartner[] = [
    { id: PARTNER_ID, partner_key: 'scripted', display_name: 'Scripted partner', created_at: AT },
  ];
  integrations: StubIntegration[] = [
    {
      id: INTEGRATION_ID,
      partner_id: PARTNER_ID,
      adapter_key: 'scripted-webhook',
      state: 'DRAFT',
      state_changed_at: AT,
      version: 1,
      last_test: null,
      created_at: AT,
      updated_at: AT,
      endpoints: [],
      references: [],
    },
  ];
  entitlements: StubEntitlement[] = [
    {
      id: ENTITLEMENT_ID,
      partner_id: PARTNER_ID,
      entitlement_key: 'INTEGRATION_ACTIVATED',
      current: true,
      grant_reason_code: 'SCRIPTED_TEST',
      granted_at: AT,
      revoke_reason_code: null,
      revoked_at: null,
      version: 1,
    },
  ];
  items: StubItem[] = [
    {
      id: ITEM_ID,
      kind: 'DELIVERY_FAILED_FINAL',
      partner_id: PARTNER_ID,
      integration_id: INTEGRATION_ID,
      subject_id: '75000000-0000-4000-8000-000000000001',
      reason_code: 'RETRIES_EXHAUSTED',
      raised_at: AT,
      state: 'OPEN',
      resolved_at: null,
      resolution_code: null,
    },
  ];
  readonly requests: Recorded[] = [];
  /** The test deliveries queued (FIX-MGMT-009 Part 2). */
  readonly deliveries: {
    id: string;
    integration_id: string;
    webhook_endpoint_id: string;
    event_type: string;
    state: string;
    state_changed_at: string;
    version: number;
    created_at: string;
  }[] = [];
  readonly violations: string[] = [];
  /** False: every command is refused as a power action without a recent sign-in. */
  recentSignIn = true;
  /** The partner's answer to the next connection test. */
  testAnswer: 'PASSED' | 'REFUSED' | 'AMBIGUOUS' = 'PASSED';
  /** Hosts the destination guard refuses. */
  refusedHosts = ['10.0.0.8', 'internal.example'];
  /** Plants a secret in fields the contract does not have. */
  canary = false;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  integration(id = INTEGRATION_ID): StubIntegration {
    const found = this.integrations.find((i) => i.id === id);
    if (found === undefined) throw new Error(`no integration ${id}`);
    return found;
  }

  private planted<T extends object>(value: T): T {
    return this.canary
      ? { ...value, signing_secret: CANARY, variable_name: CANARY, token: CANARY }
      : value;
  }

  private summary(i: StubIntegration) {
    return {
      id: i.id,
      partner_id: i.partner_id,
      adapter_key: i.adapter_key,
      state: i.state,
      state_changed_at: i.state_changed_at,
      version: i.version,
      last_test: i.last_test,
      created_at: i.created_at,
      updated_at: i.updated_at,
    };
  }

  private status(i: StubIntegration) {
    return this.planted({
      ...this.summary(i),
      endpoints: i.endpoints.map((e) => ({
        id: e.id,
        // with the canary set, the full address is returned, as a server mistake would: the screen
        // must still show only the scheme and host (review m-1)
        url: this.canary ? e.address : redact(e.address),
        retired_at: e.retired_at,
        created_at: e.created_at,
      })),
      // never the variable name: the purpose and dates only
      references: i.references.map((r) => ({
        id: r.id,
        purpose: r.purpose,
        webhook_endpoint_id: r.webhook_endpoint_id,
        registered_at: r.registered_at,
        retired_at: r.retired_at,
      })),
    });
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (method === 'GET') return this.read(path);
    const route = method === 'POST' ? this.route(path) : undefined;
    if (route === undefined) {
      this.violations.push(`${method} ${path}: not a route of this screen`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (key === undefined || key === '') {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    // the power-action check runs before the command, so nothing is stored for the key
    if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((f) => !(FIELDS[route.kind] ?? []).includes(f));
    if (extra.length > 0) this.violations.push(`${method} ${path}: fields ${extra.join(',')}`);
    const fingerprint = `${path} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'INTEGRATION_IDEMPOTENCY_MISMATCH');
      return { ...stored.answer, headers: { 'idempotency-replayed': 'true' } };
    }
    const answer = this.apply(route, body);
    // the server keeps only a success for replay: a refusal rolls back with its record (review m-3)
    if (answer.status < 400) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private read(path: string): ApiAnswer {
    const url = new URL(path, 'https://api.example.test');
    const p = url.pathname;
    if (p === '/api/v1/manage/partners') {
      return ok({ items: this.partners.map((x) => this.planted(x)), next_after: null });
    }
    if (p === '/api/v1/manage/integrations') {
      return ok({
        items: this.integrations.map((i) => this.planted(this.summary(i))),
        next_after: null,
      });
    }
    if (p === '/api/v1/manage/integrations/attention-items') {
      return ok({ items: this.items.filter((i) => i.state === 'OPEN'), next_after: null });
    }
    const entitlements = /^\/api\/v1\/manage\/partners\/([0-9a-f-]{36})\/entitlements\/v2$/.exec(p);
    if (entitlements !== null) {
      return ok({
        items: this.entitlements
          .filter((e) => e.partner_id === entitlements[1])
          .map((e) => this.planted(e)),
      });
    }
    const status = /^\/api\/v1\/manage\/integrations\/([0-9a-f-]{36})$/.exec(p);
    if (status !== null) {
      const found = this.integrations.find((i) => i.id === status[1]);
      return found === undefined
        ? err(404, 'ECOSYSTEM_INTEGRATION_NOT_FOUND')
        : ok(this.status(found));
    }
    this.violations.push(`GET ${path}: not a route of this screen`);
    return err(404, 'API_ROUTE_NOT_FOUND');
  }

  private route(path: string): { kind: string; ids: string[] } | undefined {
    if (path === '/api/v1/manage/partners') return { kind: 'create-partner', ids: [] };
    if (path === '/api/v1/manage/integrations') return { kind: 'create-integration', ids: [] };
    // FIX-MGMT-009 Part 2: the version 2 entitlement routes only; version 1 is a violation
    const grant = /^\/api\/v1\/manage\/partners\/([0-9a-f-]{36})\/entitlements\/v2$/.exec(path);
    if (grant !== null) return { kind: 'grant', ids: [grant[1] ?? ''] };
    const revoke =
      /^\/api\/v1\/manage\/partners\/([0-9a-f-]{36})\/entitlements\/([0-9a-f-]{36})\/revoke\/v2$/.exec(
        path,
      );
    if (revoke !== null) return { kind: 'revoke', ids: [revoke[1] ?? '', revoke[2] ?? ''] };
    const resolve =
      /^\/api\/v1\/manage\/integrations\/attention-items\/([0-9a-f-]{36})\/resolve$/.exec(path);
    if (resolve !== null) return { kind: 'resolve', ids: [resolve[1] ?? ''] };
    const retire =
      /^\/api\/v1\/manage\/integrations\/([0-9a-f-]{36})\/webhook-endpoints\/([0-9a-f-]{36})\/retire$/.exec(
        path,
      );
    if (retire !== null)
      return { kind: 'retire-endpoint', ids: [retire[1] ?? '', retire[2] ?? ''] };
    const test = /^\/api\/v1\/manage\/integrations\/([0-9a-f-]{36})\/test-deliveries$/.exec(path);
    if (test !== null) return { kind: 'test-delivery', ids: [test[1] ?? ''] };
    const move =
      /^\/api\/v1\/manage\/integrations\/([0-9a-f-]{36})\/(configure|test|activate|degrade|recover|disable|webhook-endpoints|credential-rotations)$/.exec(
        path,
      );
    if (move !== null) return { kind: move[2] ?? '', ids: [move[1] ?? ''] };
    return undefined;
  }

  private bump(i: StubIntegration, to?: State): void {
    const now = new Date().toISOString();
    i.version += 1;
    i.updated_at = now;
    if (to !== undefined) {
      i.state = to;
      i.state_changed_at = now;
    }
  }

  private apply(route: { kind: string; ids: string[] }, body: Record<string, unknown>): ApiAnswer {
    const now = new Date().toISOString();
    const [first = '', second = ''] = route.ids;
    switch (route.kind) {
      case 'create-partner': {
        const key = body.partner_key;
        const name = body.display_name;
        if (
          typeof key !== 'string' ||
          !LABEL.test(key) ||
          typeof name !== 'string' ||
          name === ''
        ) {
          return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['partner_key'] });
        }
        if (this.partners.some((x) => x.partner_key === key)) {
          return err(409, 'ECOSYSTEM_WRITE_CONFLICT');
        }
        const partner = {
          id: newId('60000000'),
          partner_key: key,
          display_name: name,
          created_at: now,
        };
        this.partners.push(partner);
        return ok({ ...partner, organizations: [] }, 201);
      }
      case 'grant': {
        if (!this.partners.some((x) => x.id === first))
          return err(404, 'ECOSYSTEM_PARTNER_NOT_FOUND');
        if (typeof body.reason_code !== 'string' || !CODE.test(body.reason_code)) {
          return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['reason_code'] });
        }
        const held = this.entitlements.find(
          (e) => e.partner_id === first && e.current && e.entitlement_key === body.entitlement_key,
        );
        if (held !== undefined) return err(409, 'ECOSYSTEM_WRITE_CONFLICT');
        const entitlement: StubEntitlement = {
          id: newId('73000000'),
          partner_id: first,
          entitlement_key: String(body.entitlement_key),
          current: true,
          grant_reason_code: body.reason_code,
          granted_at: now,
          revoke_reason_code: null,
          revoked_at: null,
          version: 1,
        };
        this.entitlements.push(entitlement);
        return ok(entitlement, 201);
      }
      case 'revoke': {
        const e = this.entitlements.find((x) => x.id === second && x.partner_id === first);
        if (e === undefined) return err(404, 'ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND');
        if (body.expected_version !== e.version) return err(409, 'VERSION_CONFLICT');
        if (typeof body.reason_code !== 'string' || !CODE.test(body.reason_code)) {
          return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['reason_code'] });
        }
        e.current = false;
        e.revoke_reason_code = body.reason_code;
        e.revoked_at = now;
        e.version += 1;
        return ok(e);
      }
      case 'resolve': {
        const item = this.items.find((x) => x.id === first);
        if (item === undefined) return err(404, 'ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND');
        if (item.state === 'RESOLVED') return err(409, 'ECOSYSTEM_ATTENTION_ITEM_RESOLVED');
        if (typeof body.resolution_code !== 'string' || !CODE.test(body.resolution_code)) {
          return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['resolution_code'] });
        }
        item.state = 'RESOLVED';
        item.resolved_at = now;
        item.resolution_code = body.resolution_code;
        return ok(item);
      }
      case 'create-integration': {
        if (!this.partners.some((x) => x.id === body.partner_id)) {
          return err(404, 'ECOSYSTEM_PARTNER_NOT_FOUND');
        }
        if (typeof body.adapter_key !== 'string' || !LABEL.test(body.adapter_key)) {
          return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['adapter_key'] });
        }
        const integration: StubIntegration = {
          id: newId('70000000'),
          partner_id: String(body.partner_id),
          adapter_key: body.adapter_key,
          state: 'DRAFT',
          state_changed_at: now,
          version: 1,
          last_test: null,
          created_at: now,
          updated_at: now,
          endpoints: [],
          references: [],
        };
        this.integrations.push(integration);
        return ok(this.status(integration), 201);
      }
      case 'test-delivery':
        return this.testDelivery(first, body, now);
      default:
        return this.integrationCommand(route.kind, first, second, body, now);
    }
  }

  /**
   * `sendTestDelivery` (FIX-MGMT-009 Part 2) as the server decides it: an unretired endpoint of this
   * integration, an operating integration and a current WEBHOOK_TEST entitlement, else refused; one
   * PENDING delivery, and no version moves.
   */
  private testDelivery(id: string, body: Record<string, unknown>, now: string): ApiAnswer {
    const i = this.integrations.find((x) => x.id === id);
    if (i === undefined) return err(404, 'ECOSYSTEM_INTEGRATION_NOT_FOUND');
    const endpoint = i.endpoints.find((e) => e.id === body.webhook_endpoint_id);
    if (endpoint?.retired_at !== null) {
      return err(404, 'INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND');
    }
    if (i.state !== 'ACTIVE' && i.state !== 'DEGRADED') {
      return err(422, 'ECOSYSTEM_DELIVERY_NOT_PERMITTED', { reason: 'INTEGRATION_NOT_OPERATING' });
    }
    const entitled = this.entitlements.some(
      (e) => e.partner_id === i.partner_id && e.current && e.entitlement_key === 'WEBHOOK_TEST',
    );
    if (!entitled) {
      return err(422, 'ECOSYSTEM_DELIVERY_NOT_PERMITTED', { reason: 'ENTITLEMENT_NOT_CURRENT' });
    }
    const delivery = {
      id: newId('75000000'),
      integration_id: i.id,
      webhook_endpoint_id: endpoint.id,
      event_type: 'WEBHOOK_TEST',
      state: 'PENDING',
      state_changed_at: now,
      version: 1,
      created_at: now,
    };
    this.deliveries.push(delivery);
    return ok(delivery, 201);
  }

  private integrationCommand(
    kind: string,
    id: string,
    endpointId: string,
    body: Record<string, unknown>,
    now: string,
  ): ApiAnswer {
    const i = this.integrations.find((x) => x.id === id);
    if (i === undefined) return err(404, 'ECOSYSTEM_INTEGRATION_NOT_FOUND');
    if (body.expected_version !== i.version) return err(409, 'VERSION_CONFLICT');
    const live = i.references.filter((r) => r.retired_at === null);
    if (kind in MOVES) {
      const move = (MOVES[kind] ?? []).find(([from]) => from === i.state);
      if (move === undefined) return err(409, 'ECOSYSTEM_INVALID_STATE_TRANSITION');
      if (['degrade', 'recover', 'disable'].includes(kind)) {
        if (typeof body.reason_code !== 'string' || !CODE.test(body.reason_code)) {
          return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['reason_code'] });
        }
      }
      if (kind === 'configure' && live.length === 0) {
        return err(422, 'INTEGRATION_CREDENTIAL_REQUIRED');
      }
      if (kind === 'activate' && i.last_test?.outcome !== 'PASSED') {
        return err(409, 'ECOSYSTEM_PRECONDITION_NOT_MET');
      }
      this.bump(i, move[1]);
      return ok(this.status(i));
    }
    if (kind === 'test') {
      if (i.state !== 'CONFIGURED' && i.state !== 'FAILED') {
        return err(409, 'ECOSYSTEM_INVALID_STATE_TRANSITION');
      }
      if (live.length === 0) return err(422, 'INTEGRATION_CREDENTIAL_REQUIRED');
      const outcome = this.testAnswer;
      this.bump(i, outcome === 'PASSED' ? 'TESTING' : 'FAILED');
      i.last_test = { outcome, tested_at: now };
      return ok({ outcome, integration: this.planted(this.summary(i)) });
    }
    if (kind === 'webhook-endpoints') {
      const address = body.url;
      if (typeof address !== 'string' || !address.startsWith('https://')) {
        return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['url'] });
      }
      if (this.refusedHosts.includes(new URL(address).hostname)) {
        return err(422, 'INTEGRATION_ENDPOINT_REFUSED', { reason: 'PRIVATE_ADDRESS' });
      }
      i.endpoints.push({ id: newId('71000000'), address, retired_at: null, created_at: now });
      this.bump(i);
      return ok(this.status(i));
    }
    if (kind === 'retire-endpoint') {
      const endpoint = i.endpoints.find((e) => e.id === endpointId);
      if (endpoint === undefined) return err(404, 'INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND');
      if (endpoint.retired_at !== null || live.some((r) => r.webhook_endpoint_id === endpoint.id)) {
        return err(409, 'INTEGRATION_ENDPOINT_IN_USE');
      }
      endpoint.retired_at = now;
      this.bump(i);
      return ok(this.status(i));
    }
    // credential-rotations
    const add = body.add as Record<string, unknown> | undefined;
    const retire = body.retire_reference_id as string | undefined;
    if (add === undefined && retire === undefined) {
      return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['add', 'retire_reference_id'] });
    }
    if (add !== undefined) {
      const purpose = add.purpose;
      const endpoint = add.webhook_endpoint_id ?? null;
      const known = ['purpose', 'webhook_endpoint_id', 'variable_name'];
      if (
        (purpose !== 'OUTBOUND_SIGNING' && purpose !== 'INBOUND_VERIFICATION') ||
        (purpose === 'OUTBOUND_SIGNING' ? typeof endpoint !== 'string' : endpoint !== null) ||
        typeof add.variable_name !== 'string' ||
        !VARIABLE.test(add.variable_name) ||
        Object.keys(add).some((k) => !known.includes(k))
      ) {
        return err(400, 'INTEGRATION_REQUEST_INVALID', { fields: ['add'] });
      }
      i.references.push({
        id: newId('72000000'),
        purpose,
        webhook_endpoint_id: endpoint as string | null,
        variable_name: add.variable_name,
        registered_at: now,
        retired_at: null,
      });
    }
    if (retire !== undefined) {
      const reference = i.references.find((r) => r.id === retire);
      if (reference === undefined) return err(404, 'ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND');
      reference.retired_at = now;
    }
    this.bump(i);
    return ok(this.status(i));
  }
}
