import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the Marketplace Supply trade routes the trades screen calls
 * (FIX-MGMT-003 D-10). It keeps state and answers with the contract's envelopes and codes, applying
 * the server's rules the screen depends on: the code pattern (`SUPPLY_REQUEST_INVALID`), a code that
 * exists (`SUPPLY_WRITE_CONFLICT`), a retired trade (`SUPPLY_REFERENCE_RETIRED`), the power-action
 * rule (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn` is false) and idempotency (a replay of
 * the same key and body). It checks the bearer, the `Idempotency-Key` of every POST and the closed
 * body fields; anything else is a violation a test asserts is empty. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const AT = '2026-11-20T10:00:00.000Z';
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export const TRADE_ID = '40000000-0000-4000-8000-000000000001';
export const RETIRED_TRADE_ID = '40000000-0000-4000-8000-000000000002';
export const SKILL_ID = '50000000-0000-4000-8000-000000000001';
export const RETIRED_SKILL_ID = '50000000-0000-4000-8000-000000000002';

const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;

export const TRADES_ME: MeAnswer = {
  status: 200,
  body: { data: { ...data, permissions: ['policy-version.read', 'trade.manage'] }, meta: {} },
};

/** Admitted to the shell, without the trades key. */
export const NO_TRADES_ME: MeAnswer = {
  status: 200,
  body: { data: { ...data, permissions: ['policy-version.read', 'geography.read'] }, meta: {} },
};

interface StubSkill {
  id: string;
  skill_code: string;
  retired_at: string | null;
}
interface StubTrade {
  id: string;
  trade_code: string;
  retired_at: string | null;
  skills: StubSkill[];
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
  trade: ['trade_code'],
  skill: ['skill_code'],
  'retire-trade': ['reason_code'],
  'retire-skill': ['reason_code'],
};

export function fixtureTrades(): StubTrade[] {
  return [
    {
      id: TRADE_ID,
      trade_code: 'PLUMBING',
      retired_at: null,
      skills: [{ id: SKILL_ID, skill_code: 'LEAK_REPAIR', retired_at: null }],
    },
    {
      id: RETIRED_TRADE_ID,
      trade_code: 'OLD_TRADE',
      retired_at: AT,
      // retired by derivation: its own retired_at is never stamped (FIX-SUP-007)
      skills: [{ id: RETIRED_SKILL_ID, skill_code: 'OLD_SKILL', retired_at: null }],
    },
  ];
}

// new ids start past the fixtures' ids
let next = 100;
const newId = (prefix: string): string =>
  `${prefix}-0000-4000-8000-${String(++next).padStart(12, '0')}`;

export class TradesStub {
  trades: StubTrade[] = fixtureTrades();
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** False: every command is refused as a power action without a recent sign-in. */
  recentSignIn = true;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  trade(code: string): StubTrade | undefined {
    return this.trades.find((t) => t.trade_code === code);
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (method === 'GET' && path === '/api/v1/manage/trades') {
      const sorted = [...this.trades].sort((a, b) => a.trade_code.localeCompare(b.trade_code));
      return ok({
        trades: sorted.map((t) => ({
          ...t,
          skills: [...t.skills].sort((a, b) => a.skill_code.localeCompare(b.skill_code)),
        })),
      });
    }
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
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const answer = this.apply(route, body);
    if (answer.status < 500) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private route(path: string): { kind: string; id: string } | undefined {
    if (path === '/api/v1/manage/trades') return { kind: 'trade', id: '' };
    const trade = /^\/api\/v1\/manage\/trades\/([0-9a-f-]{36})\/(skills|retire)$/.exec(path);
    if (trade !== null) {
      return { kind: trade[2] === 'skills' ? 'skill' : 'retire-trade', id: trade[1] ?? '' };
    }
    const skill = /^\/api\/v1\/manage\/skills\/([0-9a-f-]{36})\/retire$/.exec(path);
    if (skill !== null) return { kind: 'retire-skill', id: skill[1] ?? '' };
    return undefined;
  }

  private apply(route: { kind: string; id: string }, body: Record<string, unknown>): ApiAnswer {
    const now = new Date().toISOString();
    if (route.kind === 'trade') {
      const code = body.trade_code;
      if (typeof code !== 'string' || !CODE.test(code)) {
        return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['trade_code'] });
      }
      if (this.trade(code) !== undefined) return err(409, 'SUPPLY_WRITE_CONFLICT');
      const trade = { id: newId('40000000'), trade_code: code, retired_at: null, skills: [] };
      this.trades.push(trade);
      return ok({ id: trade.id, trade_code: code, retired_at: null }, 201);
    }
    if (route.kind === 'retire-skill') {
      const owner = this.trades.find((t) => t.skills.some((s) => s.id === route.id));
      const skill = owner?.skills.find((s) => s.id === route.id);
      if (owner === undefined || skill === undefined) return err(404, 'SUPPLY_REFERENCE_UNKNOWN');
      if (typeof body.reason_code !== 'string' || !CODE.test(body.reason_code)) {
        return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['reason_code'] });
      }
      skill.retired_at ??= now;
      return ok({ ...skill, trade_id: owner.id, trade_code: owner.trade_code });
    }
    const trade = this.trades.find((t) => t.id === route.id);
    if (trade === undefined) return err(404, 'SUPPLY_REFERENCE_UNKNOWN');
    if (route.kind === 'skill') {
      if (trade.retired_at !== null) return err(409, 'SUPPLY_REFERENCE_RETIRED');
      const code = body.skill_code;
      if (typeof code !== 'string' || !CODE.test(code)) {
        return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['skill_code'] });
      }
      if (trade.skills.some((s) => s.skill_code === code)) return err(409, 'SUPPLY_WRITE_CONFLICT');
      const skill = { id: newId('50000000'), skill_code: code, retired_at: null };
      trade.skills.push(skill);
      return ok({ ...skill, trade_id: trade.id, trade_code: trade.trade_code }, 201);
    }
    if (typeof body.reason_code !== 'string' || !CODE.test(body.reason_code)) {
      return err(400, 'SUPPLY_REQUEST_INVALID', { fields: ['reason_code'] });
    }
    trade.retired_at ??= now;
    return ok({ id: trade.id, trade_code: trade.trade_code, retired_at: trade.retired_at });
  }
}
