import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, ME_ID, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the four FIX-PLAT-010 feature flag routes the flag screen calls
 * (FIX-MGMT-006 D-10). It keeps state and answers with the contract's envelopes and codes, applying
 * the server's rules the screen depends on: the expected version (`VERSION_CONFLICT` with
 * `current_version`, absent only for a flag with no state), one open rollout per flag
 * (`FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED`), the second person (`FEATURE_FLAG_SECOND_PERSON_REQUIRED`
 * for the proposer), a rollout whose flag moved since (`VERSION_CONFLICT` at approval), a rollback
 * with no earlier version (`FEATURE_FLAG_TRANSITION_NOT_ALLOWED`), the rule grammar
 * (`FEATURE_FLAG_REQUEST_INVALID`), the reason (`FEATURE_FLAG_REASON_REQUIRED`), the power-action
 * rule on propose and approve (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn` is false) and
 * idempotency. `actor` stands for the signed-in staff member. Anything else the screen sends is a
 * violation a test asserts is empty. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const AT = '2026-11-28T09:00:00.000Z';

export const ADMIN_B = '11111111-1111-4111-8111-11111111111b';
export const NEW_FLOW = 'EXAMPLE_NEW_FLOW';
export const FRESH = 'EXAMPLE_UNSET_FLAG';

const KEYS = [
  'policy-version.read',
  'feature-flag.read',
  'feature-flag.propose',
  'feature-flag.decide',
];
const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;

export const flagsMe = (
  userId: string = ME_ID,
  permissions: readonly string[] = KEYS,
): MeAnswer => ({
  status: 200,
  body: { data: { ...data, user_id: userId, permissions }, meta: {} },
});

export const FLAGS_ME = flagsMe();
/** Reads flags, may change nothing. */
export const FLAG_READER_ME = flagsMe(ME_ID, ['policy-version.read', 'feature-flag.read']);
/** Admitted to the shell without `feature-flag.read`. */
export const NO_FLAGS_ME = flagsMe(ME_ID, ['policy-version.read']);

export interface StubRule {
  target: Record<string, string>;
  enabled: boolean;
  percentage?: number;
}
interface StubFlag {
  key: string;
  owner: string;
  description: string;
  versions: StubRule[][];
  updated_at: string | null;
}
interface StubRollout {
  id: string;
  flag: string;
  kind: 'change' | 'rollback';
  expected_version: number;
  rules: StubRule[];
  restores_version: number | null;
  status: 'PROPOSED' | 'APPROVED' | 'DECLINED';
  proposed_by: string;
  proposed_at: string;
  decided_by: string | null;
  decided_at: string | null;
  applied_version: number | null;
  version: number;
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

const ATTRIBUTES = ['environment', 'market', 'trade', 'cohort'];
const CONTROL = /\p{Cc}/u;

function validRules(value: unknown): value is StubRule[] {
  if (!Array.isArray(value) || value.length > 1000) return false;
  return value.every((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return false;
    const rule = raw as Record<string, unknown>;
    const fields = Object.keys(rule);
    if (fields.some((f) => !['target', 'enabled', 'percentage'].includes(f))) return false;
    if (typeof rule.enabled !== 'boolean') return false;
    const target = rule.target;
    if (typeof target !== 'object' || target === null) return false;
    for (const [name, attribute] of Object.entries(target)) {
      if (!ATTRIBUTES.includes(name)) return false;
      if (typeof attribute !== 'string' || attribute.trim() === '' || attribute.length > 64) {
        return false;
      }
      if (CONTROL.test(attribute)) return false;
    }
    if (rule.percentage === undefined) return true;
    return (
      rule.enabled &&
      Number.isInteger(rule.percentage) &&
      (rule.percentage as number) >= 0 &&
      (rule.percentage as number) <= 100
    );
  });
}

let next = 100;
const newId = (): string => `90000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;

export class FlagsStub {
  readonly flags: StubFlag[] = [
    {
      key: NEW_FLOW,
      owner: 'example-domain',
      description: 'Routes requests to the new example workflow during rollout.',
      versions: [[{ target: { environment: 'staging' }, enabled: true }]],
      updated_at: AT,
    },
    {
      key: FRESH,
      owner: 'example-domain',
      description: 'A flag declared in code that has never had a state.',
      versions: [],
      updated_at: null,
    },
  ];
  readonly rollouts: StubRollout[] = [];
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  recentSignIn = true;
  actor: string = ME_ID;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  flag(key: string): StubFlag | undefined {
    return this.flags.find((f) => f.key === key);
  }

  commands(): Recorded[] {
    return this.requests.filter((r) => r.method === 'POST');
  }

  /** Another administrator changes a flag behind the screen's back. */
  applyBehind(key: string, rules: StubRule[]): void {
    const f = this.flag(key);
    if (f === undefined) return;
    f.versions.push(rules);
    f.updated_at = new Date().toISOString();
  }

  private dto(r: StubRollout) {
    const { id, flag, ...rest } = r;
    return { feature_flag_rollout_id: id, flag_key: flag, ...rest };
  }

  private flagDto(f: StubFlag) {
    return {
      flag_key: f.key,
      owner: f.owner,
      description: f.description,
      version: f.versions.length,
      rules: f.versions[f.versions.length - 1] ?? [],
      updated_at: f.updated_at,
      open_rollouts: this.rollouts
        .filter((r) => r.flag === f.key && r.status === 'PROPOSED')
        .map((r) => this.dto(r)),
    };
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (method === 'GET' && path === '/api/v1/manage/feature-flags') {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      return ok({ feature_flags: this.flags.map((f) => this.flagDto(f)) });
    }
    const propose = /^\/api\/v1\/manage\/feature-flags\/([A-Z0-9_]+)\/rollouts$/.exec(path);
    const decide =
      /^\/api\/v1\/manage\/feature-flags\/([A-Z0-9_]+)\/rollouts\/([0-9a-f-]{36})\/(approve|decline)$/.exec(
        path,
      );
    if (method !== 'POST' || (propose === null && decide === null)) {
      this.violations.push(`${method} ${path}: not a route of this screen`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (key === undefined || key === '') {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    const verb = decide === null ? 'propose' : (decide[3] ?? '');
    if (!this.recentSignIn && verb !== 'decline') return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const allowed =
      verb === 'propose' ? ['kind', 'expected_version', 'rules', 'reason'] : ['reason'];
    const extra = Object.keys(body).filter((f) => !allowed.includes(f));
    if (extra.length > 0) this.violations.push(`${method} ${path}: fields ${extra.join(',')}`);
    const fingerprint = `${path} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const reason = body.reason;
    if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 1000) {
      return err(422, 'FEATURE_FLAG_REASON_REQUIRED');
    }
    const answer =
      decide === null
        ? this.propose(propose?.[1] ?? '', body)
        : this.decide(decide[1] ?? '', decide[2] ?? '', verb);
    if (answer.status < 500) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private propose(flagKey: string, body: Record<string, unknown>): ApiAnswer {
    const f = this.flag(flagKey);
    if (f === undefined) return err(404, 'FEATURE_FLAG_NOT_DECLARED');
    const current = f.versions.length;
    const expected = body.expected_version;
    if (current === 0 ? expected !== undefined : expected !== current) {
      return err(409, 'VERSION_CONFLICT', { current_version: current });
    }
    if (body.kind !== 'change' && body.kind !== 'rollback') {
      return err(400, 'FEATURE_FLAG_REQUEST_INVALID', { fields: ['kind'] });
    }
    if (body.kind === 'change' && !validRules(body.rules)) {
      return err(400, 'FEATURE_FLAG_REQUEST_INVALID', { fields: ['rules'] });
    }
    if (body.kind === 'rollback' && body.rules !== undefined) {
      return err(400, 'FEATURE_FLAG_REQUEST_INVALID', { fields: ['rules'] });
    }
    if (this.rollouts.some((r) => r.flag === flagKey && r.status === 'PROPOSED')) {
      return err(409, 'FEATURE_FLAG_ROLLOUT_ALREADY_PROPOSED');
    }
    if (body.kind === 'rollback' && current < 2) {
      return err(409, 'FEATURE_FLAG_TRANSITION_NOT_ALLOWED');
    }
    const made: StubRollout = {
      id: newId(),
      flag: flagKey,
      kind: body.kind,
      expected_version: current,
      rules: body.kind === 'change' ? (body.rules as StubRule[]) : (f.versions[current - 2] ?? []),
      restores_version: body.kind === 'rollback' ? current - 1 : null,
      status: 'PROPOSED',
      proposed_by: this.actor,
      proposed_at: new Date().toISOString(),
      decided_by: null,
      decided_at: null,
      applied_version: null,
      version: 1,
    };
    this.rollouts.push(made);
    return ok(this.dto(made), 201);
  }

  private decide(flagKey: string, id: string, verb: string) {
    const r = this.rollouts.find((x) => x.id === id && x.flag === flagKey);
    if (r === undefined) return err(404, 'FEATURE_FLAG_ROLLOUT_NOT_FOUND');
    if (r.status !== 'PROPOSED') return err(409, 'FEATURE_FLAG_TRANSITION_NOT_ALLOWED');
    const f = this.flag(flagKey);
    if (f === undefined) return err(404, 'FEATURE_FLAG_NOT_DECLARED');
    const now = new Date().toISOString();
    if (verb === 'approve') {
      if (r.proposed_by === this.actor) return err(409, 'FEATURE_FLAG_SECOND_PERSON_REQUIRED');
      if (r.expected_version !== f.versions.length) {
        return err(409, 'VERSION_CONFLICT', { current_version: f.versions.length });
      }
      f.versions.push(r.rules);
      f.updated_at = now;
      r.status = 'APPROVED';
      r.applied_version = f.versions.length;
    } else {
      r.status = 'DECLINED';
    }
    r.decided_by = this.actor;
    r.decided_at = now;
    r.version += 1;
    return ok(this.dto(r));
  }
}
