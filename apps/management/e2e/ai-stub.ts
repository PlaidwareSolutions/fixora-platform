import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, ME_ID, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the eight FIX-DIAG-011 routes the AI versions screen calls
 * (FIX-MGMT-007 AC-2) and the evidence read of Part 2 (`getModelEvaluationAgreement`, FIX-INT-006:
 * one exact version set by its three ids, every figure withheld while no minimum group size is
 * composed, and with one composed a figure shown only when each count it is made of reaches it,
 * the number that did not agree included;
 * `getAiCost`, FIX-DIAG-012: the sums of the server's current month beside the ceiling). It keeps
 * state and answers with the contract's envelopes and codes, applying
 * the server's rules the screen depends on: one environment; the active rollout the proposer read
 * (`DIAGNOSIS_AI_ROLLOUT_STALE`); a provider change, no change and every model switch refused at
 * proposal (`DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT`, `DIAGNOSIS_AI_ROLLOUT_NO_CHANGE`,
 * `DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED`, also with no active set); a rollback only to
 * a superseded rollout (`DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID`); one proposal at a time
 * (`DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED`); the second person
 * (`DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED`); a proposal whose base is no longer active
 * (`DIAGNOSIS_AI_ROLLOUT_STALE` at approval); the decision's `expected_version`
 * (`VERSION_CONFLICT`); a registration that repeats (unchanged) or conflicts
 * (`DIAGNOSIS_VERSION_RECORD_CONFLICT`); a model of another provider refused; the reason; the
 * power-action rule on register, propose and approve (`AUTH_RECENT_SIGN_IN_REQUIRED` while
 * `recentSignIn` is false) and idempotency. `actor` stands for the signed-in staff member. Anything
 * else the screen sends is a violation a test asserts is empty. Not modelled, because no test
 * depends on it: the approver's and the proposer's eligibility, the server's order of field, reason
 * and staleness checks, and control characters in a reason. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const AT = '2026-11-20T09:00:00.000Z';

export const ADMIN_B = '11111111-1111-4111-8111-11111111111b';
export const MODEL_1 = 'a0000000-0000-4000-8000-000000000001';
export const MODEL_2 = 'a0000000-0000-4000-8000-000000000002';
export const PROMPT_1 = 'b0000000-0000-4000-8000-000000000001';
export const PROMPT_2 = 'b0000000-0000-4000-8000-000000000002';
export const RULE_1 = 'c0000000-0000-4000-8000-000000000001';
export const RULE_2 = 'c0000000-0000-4000-8000-000000000002';
export const FIRST_ROLLOUT = 'd0000000-0000-4000-8000-000000000001';
export const SUM_1 = '1'.repeat(64);
export const SUM_2 = '2'.repeat(64);
export const PROVIDER = 'example-provider';

const KEYS = [
  'policy-version.read',
  'ai-rollout.read',
  'ai-rollout.propose',
  'ai-rollout.decide',
  'ai-version.register',
];
const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;

export const aiMe = (userId: string = ME_ID, permissions: readonly string[] = KEYS): MeAnswer => ({
  status: 200,
  body: { data: { ...data, user_id: userId, permissions }, meta: {} },
});

export const AI_ME = aiMe();
/** Reads the versions, may change nothing. */
export const AI_READER_ME = aiMe(ME_ID, ['policy-version.read', 'ai-rollout.read']);
/** Admitted to the shell without `ai-rollout.read`. */
export const NO_AI_ME = aiMe(ME_ID, ['policy-version.read']);

interface StubModel {
  model_version_id: string;
  provider_key: string;
  model_key: string;
  version_label: string;
  created_at: string;
}
interface StubPrompt {
  prompt_version_id: string;
  prompt_key: string;
  version_number: number;
  content_checksum: string;
  created_at: string;
}
interface StubRuleVersion {
  rule_version_id: string;
  rule_key: string;
  version_number: number;
  content_checksum: string;
  created_at: string;
}
export interface StubAiRollout {
  ai_rollout_id: string;
  environment: 'staging';
  purpose: 'DIAGNOSIS';
  kind: 'ROLLOUT' | 'ROLLBACK';
  status: 'PROPOSED' | 'ACTIVE' | 'SUPERSEDED' | 'DECLINED';
  model_version_id: string;
  prompt_version_id: string;
  rule_version_id: string;
  base_rollout_id: string | null;
  rollback_of_rollout_id: string | null;
  evidence_reference: string;
  proposed_by: string;
  proposed_at: string;
  decided_by: string | null;
  decided_at: string | null;
  superseded_at: string | null;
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
const invalid = (...fields: string[]): ApiAnswer =>
  err(400, 'DIAGNOSIS_REQUEST_INVALID', { fields });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVIDENCE = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,199}$/;
const CONTENT_KEY = /^[a-z][a-z0-9._-]{0,63}$/;
const MODEL_KEY = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;

let next = 100;
const newId = (): string => `90000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;

const FIELDS: Readonly<Record<string, readonly string[]>> = {
  models: ['provider_key', 'model_key', 'version_label', 'reason'],
  prompts: ['prompt_key', 'version_number', 'content_checksum', 'reason'],
  rules: ['rule_key', 'version_number', 'content_checksum', 'reason'],
  rollout: [
    'kind',
    'model_version_id',
    'prompt_version_id',
    'rule_version_id',
    'evidence_reference',
    'expected_active_rollout_id',
    'reason',
  ],
  rollback: ['kind', 'rollback_to_rollout_id', 'expected_active_rollout_id', 'reason'],
  decide: ['expected_version', 'reason'],
};

export interface StubEvaluations {
  readonly evaluations: number;
  readonly reviewed: number;
  readonly agreed: number;
  readonly technician: number;
}
export const setKey = (set: {
  readonly model_version_id: string;
  readonly prompt_version_id: string;
  readonly rule_version_id: string;
}): string => `${set.model_version_id}|${set.prompt_version_id}|${set.rule_version_id}`;
export interface StubCost {
  month: string;
  period_start: string;
  period_end: string;
  currency: string;
  calls: number;
  unpriced_calls: number;
  input_units: number;
  output_units: number;
  cost_micro_usd: number;
  unanswered_calls: number;
  label_reading_cost_micro_usd: number;
  monthly_ceiling_micro_usd: number;
}
export const COST = '/api/v1/manage/ai-cost';
export const AGREEMENT = '/api/v1/manage/analytics/model-evaluation-agreement';
const SET_FIELDS = ['model_version_id', 'prompt_version_id', 'rule_version_id'] as const;

export class AiStub {
  readonly models: StubModel[] = [
    {
      model_version_id: MODEL_1,
      provider_key: PROVIDER,
      model_key: 'example-model',
      version_label: '2026-10',
      created_at: AT,
    },
    {
      model_version_id: MODEL_2,
      provider_key: PROVIDER,
      model_key: 'example-model',
      version_label: '2026-11',
      created_at: AT,
    },
  ];
  readonly prompts: StubPrompt[] = [
    {
      prompt_version_id: PROMPT_1,
      prompt_key: 'diagnosis.analysis',
      version_number: 1,
      content_checksum: SUM_1,
      created_at: AT,
    },
    {
      prompt_version_id: PROMPT_2,
      prompt_key: 'diagnosis.analysis',
      version_number: 2,
      content_checksum: SUM_2,
      created_at: AT,
    },
  ];
  readonly ruleVersions: StubRuleVersion[] = [
    {
      rule_version_id: RULE_1,
      rule_key: 'diagnosis.safety',
      version_number: 1,
      content_checksum: SUM_1,
      created_at: AT,
    },
    {
      rule_version_id: RULE_2,
      rule_key: 'diagnosis.safety',
      version_number: 2,
      content_checksum: SUM_2,
      created_at: AT,
    },
  ];
  /** Oldest first; the list read answers newest first. */
  readonly rollouts: StubAiRollout[] = [
    {
      ai_rollout_id: FIRST_ROLLOUT,
      environment: 'staging',
      purpose: 'DIAGNOSIS',
      kind: 'ROLLOUT',
      status: 'ACTIVE',
      model_version_id: MODEL_1,
      prompt_version_id: PROMPT_1,
      rule_version_id: RULE_1,
      base_rollout_id: null,
      rollback_of_rollout_id: null,
      evidence_reference: 'EVAL-1',
      proposed_by: ADMIN_B,
      proposed_at: AT,
      decided_by: ME_ID,
      decided_at: AT,
      superseded_at: null,
      version: 2,
    },
  ];
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  recentSignIn = true;
  /** The list read says older rollouts exist beyond the page. */
  more = false;
  /** Versions that are registered but not among the newest the list read answers. */
  readonly unlisted = new Set<string>();
  actor: string = ME_ID;
  /** The composed minimum group size (OD-W9-15): none on main, so every figure is withheld. */
  minimumGroupSize: number | null = null;
  /** The evaluation counts the server holds per version set (`setKey`); a set not here has none. */
  readonly evaluations = new Map<string, StubEvaluations>();
  /** Answers the evidence read of these sets (`setKey`) instead of the figures: a refusal. */
  readonly agreementAnswers = new Map<string, ApiAnswer>();
  /** The month's recorded AI cost the server answers (FIX-DIAG-012); a test changes its sums. */
  cost: StubCost = {
    month: '2026-12',
    period_start: '2026-12-01T00:00:00.000Z',
    period_end: '2027-01-01T00:00:00.000Z',
    currency: 'USD',
    calls: 320,
    unpriced_calls: 0,
    input_units: 812_345,
    output_units: 94_321,
    cost_micro_usd: 12_345_678,
    unanswered_calls: 3,
    label_reading_cost_micro_usd: 345_678,
    monthly_ceiling_micro_usd: 50_000_000,
  };
  /** Answers the cost read instead of the sums: a refusal. */
  costAnswer: ApiAnswer | undefined = undefined;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  /** An environment in which nothing was ever rolled out. */
  static empty(): AiStub {
    const stub = new AiStub();
    stub.rollouts.length = 0;
    return stub;
  }

  active(): StubAiRollout | undefined {
    return this.rollouts.find((r) => r.status === 'ACTIVE');
  }

  pending(): StubAiRollout | undefined {
    return this.rollouts.find((r) => r.status === 'PROPOSED');
  }

  /** The evidence reads received, as the query each named. */
  readonly agreementReads: Record<string, string>[] = [];

  /**
   * A faulty server: the count is sent with a withheld figure. The real one never does; a test turns
   * this on to prove the page still shows no number.
   */
  leakWithheld = false;
  private leak(numerator: number): { numerator?: number } {
    return this.leakWithheld ? { numerator } : {};
  }

  private agreement(query: Readonly<Record<string, string>>): ApiAnswer {
    const asked = { ...query };
    this.agreementReads.push(asked);
    const extra = Object.keys(asked).filter((f) => !(SET_FIELDS as readonly string[]).includes(f));
    if (extra.length > 0) this.violations.push(`GET ${AGREEMENT}: query ${extra.join(',')}`);
    const bad = SET_FIELDS.filter((f) => !UUID.test(asked[f] ?? ''));
    if (bad.length > 0) {
      this.violations.push(`GET ${AGREEMENT}: ${bad.join(',')} not an id`);
      return err(400, 'INTELLIGENCE_REQUEST_INVALID', { fields: bad });
    }
    const set = {
      model_version_id: asked.model_version_id ?? '',
      prompt_version_id: asked.prompt_version_id ?? '',
      rule_version_id: asked.rule_version_id ?? '',
    };
    const refused = this.agreementAnswers.get(setKey(set));
    if (refused !== undefined) return refused;
    const held = this.evaluations.get(setKey(set)) ?? {
      evaluations: 0,
      reviewed: 0,
      agreed: 0,
      technician: 0,
    };
    const minimum = this.minimumGroupSize;
    // the server's rule (FIX-INT-006 D-3): a figure is shown when each count it is made of reaches
    // the minimum, and for agreement the remainder that disagreed is such a count too
    const small = (numerator: number, denominator: number | null): boolean =>
      minimum !== null &&
      (numerator < minimum ||
        (denominator !== null && (denominator < minimum || denominator - numerator < minimum)));
    const value = (numerator: number, denominator: number | null = null) =>
      minimum === null
        ? { status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED', ...this.leak(numerator) }
        : small(numerator, denominator)
          ? { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE', ...this.leak(numerator) }
          : { status: 'SHOWN', numerator, denominator };
    return ok({
      ...set,
      minimum_group_size: minimum,
      rounded_to: minimum,
      evaluations: value(held.evaluations),
      review_agreement: value(held.agreed, held.reviewed),
      technician_confirmed: value(held.technician),
    });
  }

  commands(): Recorded[] {
    return this.requests.filter((r) => r.method === 'POST');
  }

  /** Another pair of administrators moves the active set behind the screen's back. */
  applyBehind(promptVersionId: string, ruleVersionId: string): StubAiRollout {
    const now = new Date().toISOString();
    const active = this.active();
    const made: StubAiRollout = {
      ai_rollout_id: newId(),
      environment: 'staging',
      purpose: 'DIAGNOSIS',
      kind: 'ROLLOUT',
      status: 'ACTIVE',
      model_version_id: active?.model_version_id ?? MODEL_1,
      prompt_version_id: promptVersionId,
      rule_version_id: ruleVersionId,
      base_rollout_id: active?.ai_rollout_id ?? null,
      rollback_of_rollout_id: null,
      evidence_reference: 'EVAL-BEHIND',
      proposed_by: ADMIN_B,
      proposed_at: now,
      decided_by: '11111111-1111-4111-8111-11111111111c',
      decided_at: now,
      superseded_at: null,
      version: 2,
    };
    if (active !== undefined) {
      active.status = 'SUPERSEDED';
      active.superseded_at = now;
      active.version += 1;
    }
    this.rollouts.push(made);
    return made;
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method } = request;
    const [path = ''] = request.path.split('?');
    if (path === '/api/v1/me' || path === '/api/v1/manage/policies') return undefined;
    const key = request.headers['idempotency-key'];
    this.requests.push({ method, path, key, body: request.body });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (method === 'GET' && path === '/api/v1/manage/ai-rollouts') {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      return ok({
        environment: 'staging',
        purpose: 'DIAGNOSIS',
        active: this.active() ?? null,
        rollouts: [...this.rollouts].reverse(),
        next_after: this.more ? (this.rollouts[0]?.ai_rollout_id ?? null) : null,
      });
    }
    if (method === 'GET' && path === '/api/v1/manage/ai-versions') {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      return ok({
        models: this.models,
        prompts: this.prompts.filter((p) => !this.unlisted.has(p.prompt_version_id)),
        rules: this.ruleVersions,
      });
    }
    if (method === 'GET' && path === COST) {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      // the screen reads the server's current month: it names none
      const named = Object.keys(request.query);
      if (named.length > 0) this.violations.push(`${method} ${path}: query ${named.join(',')}`);
      return this.costAnswer ?? ok({ ...this.cost });
    }
    if (method === 'GET' && path === AGREEMENT) {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      return this.agreement(request.query);
    }
    const register = /^\/api\/v1\/manage\/ai-versions\/(models|prompts|rules)$/.exec(path);
    const propose = path === '/api/v1/manage/ai-rollouts';
    const decide = /^\/api\/v1\/manage\/ai-rollouts\/([0-9a-f-]{36})\/(approve|decline)$/.exec(
      path,
    );
    if (method !== 'POST' || (register === null && !propose && decide === null)) {
      this.violations.push(`${method} ${path}: not a route of this screen`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (key === undefined || key === '') {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (!this.recentSignIn && decide?.[2] !== 'decline') {
      return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    }
    const body = (request.body ?? {}) as Record<string, unknown>;
    const shape =
      register !== null
        ? (register[1] ?? '')
        : decide !== null
          ? 'decide'
          : body.kind === 'rollback'
            ? 'rollback'
            : 'rollout';
    const extra = Object.keys(body).filter((f) => !(FIELDS[shape] ?? []).includes(f));
    if (extra.length > 0) this.violations.push(`${method} ${path}: fields ${extra.join(',')}`);
    const fingerprint = `${path} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const reason = body.reason;
    if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 1000) {
      return err(422, 'DIAGNOSIS_REASON_REQUIRED');
    }
    const answer =
      register !== null
        ? this.register(register[1] ?? '', body)
        : decide !== null
          ? this.decide(decide[1] ?? '', decide[2] ?? '', body)
          : this.propose(body);
    // as the server: only a recorded success is replayed; a refusal is decided again (review m-5)
    if (answer.status < 300) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private register(kind: string, body: Record<string, unknown>): ApiAnswer {
    const now = new Date().toISOString();
    if (kind === 'models') {
      const { provider_key: provider, model_key: modelKey, version_label: label } = body;
      if (typeof provider !== 'string' || provider === '') return invalid('provider_key');
      if (typeof modelKey !== 'string' || !MODEL_KEY.test(modelKey)) return invalid('model_key');
      if (typeof label !== 'string' || !LABEL.test(label)) return invalid('version_label');
      const existing = this.models.find(
        (m) => m.provider_key === provider && m.model_key === modelKey && m.version_label === label,
      );
      if (existing !== undefined) return ok({ created: false, version: existing });
      const active = this.active();
      const running = this.models.find((m) => m.model_version_id === active?.model_version_id);
      if (running !== undefined && running.provider_key !== provider) {
        return err(422, 'DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT');
      }
      const version: StubModel = {
        model_version_id: newId(),
        provider_key: provider,
        model_key: modelKey,
        version_label: label,
        created_at: now,
      };
      this.models.unshift(version);
      return ok({ created: true, version }, 201);
    }
    const keyField = kind === 'prompts' ? 'prompt_key' : 'rule_key';
    const contentKey = body[keyField];
    const number = body.version_number;
    const checksum = body.content_checksum;
    if (typeof contentKey !== 'string' || !CONTENT_KEY.test(contentKey)) return invalid(keyField);
    if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) {
      return invalid('version_number');
    }
    if (typeof checksum !== 'string' || !CHECKSUM.test(checksum)) {
      return invalid('content_checksum');
    }
    if (kind === 'prompts') {
      const existing = this.prompts.find(
        (p) => p.prompt_key === contentKey && p.version_number === number,
      );
      if (existing !== undefined) {
        return existing.content_checksum === checksum
          ? ok({ created: false, version: existing })
          : err(409, 'DIAGNOSIS_VERSION_RECORD_CONFLICT');
      }
      const version: StubPrompt = {
        prompt_version_id: newId(),
        prompt_key: contentKey,
        version_number: number,
        content_checksum: checksum,
        created_at: now,
      };
      this.prompts.unshift(version);
      return ok({ created: true, version }, 201);
    }
    const existing = this.ruleVersions.find(
      (r) => r.rule_key === contentKey && r.version_number === number,
    );
    if (existing !== undefined) {
      return existing.content_checksum === checksum
        ? ok({ created: false, version: existing })
        : err(409, 'DIAGNOSIS_VERSION_RECORD_CONFLICT');
    }
    const version: StubRuleVersion = {
      rule_version_id: newId(),
      rule_key: contentKey,
      version_number: number,
      content_checksum: checksum,
      created_at: now,
    };
    this.ruleVersions.unshift(version);
    return ok({ created: true, version }, 201);
  }

  private propose(body: Record<string, unknown>): ApiAnswer {
    if (body.kind !== 'rollout' && body.kind !== 'rollback') return invalid('kind');
    if (!Object.hasOwn(body, 'expected_active_rollout_id')) {
      this.violations.push('propose: sent without the active rollout read');
      return invalid('expected_active_rollout_id');
    }
    const expected = body.expected_active_rollout_id;
    if (expected !== null && (typeof expected !== 'string' || !UUID.test(expected))) {
      return invalid('expected_active_rollout_id');
    }
    const active = this.active();
    if ((active?.ai_rollout_id ?? null) !== expected) return err(409, 'DIAGNOSIS_AI_ROLLOUT_STALE');
    let set: { model: string; prompt: string; rule: string };
    let evidence: string;
    let rollbackOf: string | null = null;
    if (body.kind === 'rollout') {
      const { model_version_id: model, prompt_version_id: prompt, rule_version_id: rule } = body;
      if (typeof model !== 'string' || !UUID.test(model)) return invalid('model_version_id');
      if (typeof prompt !== 'string' || !UUID.test(prompt)) return invalid('prompt_version_id');
      if (typeof rule !== 'string' || !UUID.test(rule)) return invalid('rule_version_id');
      if (typeof body.evidence_reference !== 'string' || !EVIDENCE.test(body.evidence_reference)) {
        return invalid('evidence_reference');
      }
      set = { model, prompt, rule };
      evidence = body.evidence_reference;
    } else {
      const target = this.rollouts.find((r) => r.ai_rollout_id === body.rollback_to_rollout_id);
      if (target === undefined) return err(404, 'DIAGNOSIS_AI_ROLLOUT_NOT_FOUND');
      if (target.status !== 'SUPERSEDED') return err(422, 'DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID');
      set = {
        model: target.model_version_id,
        prompt: target.prompt_version_id,
        rule: target.rule_version_id,
      };
      evidence = target.evidence_reference;
      rollbackOf = target.ai_rollout_id;
    }
    const model = this.models.find((m) => m.model_version_id === set.model);
    if (
      model === undefined ||
      !this.prompts.some((p) => p.prompt_version_id === set.prompt) ||
      !this.ruleVersions.some((r) => r.rule_version_id === set.rule)
    ) {
      return err(404, 'DIAGNOSIS_AI_VERSION_NOT_FOUND');
    }
    const refused = this.ungoverned(active, set);
    if (refused !== undefined) return refused;
    if (this.pending() !== undefined) return err(409, 'DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED');
    const made: StubAiRollout = {
      ai_rollout_id: newId(),
      environment: 'staging',
      purpose: 'DIAGNOSIS',
      kind: body.kind === 'rollout' ? 'ROLLOUT' : 'ROLLBACK',
      status: 'PROPOSED',
      model_version_id: set.model,
      prompt_version_id: set.prompt,
      rule_version_id: set.rule,
      base_rollout_id: active?.ai_rollout_id ?? null,
      rollback_of_rollout_id: rollbackOf,
      evidence_reference: evidence,
      proposed_by: this.actor,
      proposed_at: new Date().toISOString(),
      decided_by: null,
      decided_at: null,
      superseded_at: null,
      version: 1,
    };
    this.rollouts.push(made);
    return ok(made, 201);
  }

  /** The server's refusals of a change no rollout governs (FIX-DIAG-011): provider, none, model. */
  private ungoverned(
    active: StubAiRollout | undefined,
    set: { model: string; prompt: string; rule: string },
  ): ApiAnswer | undefined {
    const providerOf = (id: string | undefined) =>
      this.models.find((m) => m.model_version_id === id)?.provider_key;
    if (active !== undefined && providerOf(active.model_version_id) !== providerOf(set.model)) {
      return err(422, 'DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT');
    }
    if (
      active?.model_version_id === set.model &&
      active.prompt_version_id === set.prompt &&
      active.rule_version_id === set.rule
    ) {
      return err(422, 'DIAGNOSIS_AI_ROLLOUT_NO_CHANGE');
    }
    if (active?.model_version_id !== set.model) {
      return err(409, 'DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED');
    }
    return undefined;
  }

  private decide(id: string, verb: string, body: Record<string, unknown>): ApiAnswer {
    const expected = body.expected_version;
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 1) {
      return invalid('expected_version');
    }
    const r = this.rollouts.find((x) => x.ai_rollout_id === id);
    if (r === undefined) return err(404, 'DIAGNOSIS_AI_ROLLOUT_NOT_FOUND');
    if (r.status !== 'PROPOSED') return err(409, 'DIAGNOSIS_AI_ROLLOUT_DECIDED');
    if (expected !== r.version) return err(409, 'VERSION_CONFLICT', { current_version: r.version });
    const now = new Date().toISOString();
    if (verb === 'approve') {
      if (r.proposed_by === this.actor) {
        return err(409, 'DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED');
      }
      const active = this.active();
      if ((active?.ai_rollout_id ?? null) !== r.base_rollout_id) {
        return err(409, 'DIAGNOSIS_AI_ROLLOUT_STALE');
      }
      const refused = this.ungoverned(active, {
        model: r.model_version_id,
        prompt: r.prompt_version_id,
        rule: r.rule_version_id,
      });
      if (refused !== undefined) return refused;
      if (active !== undefined) {
        active.status = 'SUPERSEDED';
        active.superseded_at = now;
        active.version += 1;
      }
      r.status = 'ACTIVE';
    } else {
      r.status = 'DECLINED';
    }
    r.decided_by = this.actor;
    r.decided_at = now;
    r.version += 1;
    return ok(r);
  }
}
