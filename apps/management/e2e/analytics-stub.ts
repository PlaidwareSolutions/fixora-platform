import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { ADMIN_ME, ME_ID, type Recorded } from './geography-stub';

/**
 * A real-shaped stand-in for the six Intelligence staff routes the analytics screens call
 * (FIX-MGMT-011 AC-2). It keeps state and answers with the contract's envelopes and codes, applying
 * the server's rules the screens depend on: the small-group rule (every value withheld while
 * `minimum` is null, a value withheld when a count it is made of is below it, and a value of counts
 * that are not up to date never shown); the dashboard read listing values only while the counts are
 * `CURRENT`; a metric outside the list (`INTELLIGENCE_METRIC_NOT_IN_CATALOG`) and one with no
 * recorded version (`INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND`); the next listed version only
 * (`INTELLIGENCE_METRIC_UP_TO_DATE`) under the version read (`VERSION_CONFLICT`); the rebuild from
 * `CURRENT` or `STALE` only (`INTELLIGENCE_INVALID_STATE_TRANSITION`) under the version read,
 * clearing every value; the reason; the power-action rule on both commands
 * (`AUTH_RECENT_SIGN_IN_REQUIRED` while `recentSignIn` is false) and idempotency. Anything else the
 * screens send, a model evaluation above all, is a violation a test asserts is empty. Not modelled,
 * because no test depends on it: the scheduled jobs that compute values and end a rebuild, and
 * pages beyond the first. The stub stores values of a service region so that the region table is
 * exercised; the server computes none today (G-INT-004-3). Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const BASE = '/api/v1/manage/analytics';
export const PROJECTION = 'OPERATIONAL_EVENT_COUNTS';
export const REGION = 'aaaaaaaa-0000-4000-8000-000000000001';
export const MARKET = 'bbbbbbbb-0000-4000-8000-000000000001';

const KEYS = [
  'policy-version.read',
  'analytics.read',
  'analytics-metric.define',
  'analytics-projection.rebuild',
];
const data = (ADMIN_ME.body as { data: Record<string, unknown> }).data;
export const analyticsMe = (permissions: readonly string[]): MeAnswer => ({
  status: 200,
  body: { data: { ...data, user_id: ME_ID, permissions }, meta: {} },
});

const me = analyticsMe;

export const ANALYTICS_ME = me(KEYS);
/** Reads the analytics, may change nothing. */
export const ANALYTICS_READER_ME = me(['policy-version.read', 'analytics.read']);
/** Admitted to the shell without `analytics.read`. */
export const NO_ANALYTICS_ME = me(['policy-version.read']);

type State = 'PENDING' | 'CURRENT' | 'STALE' | 'REBUILDING';

interface StubVersion {
  definition_version: number;
  value_kind: 'COUNT' | 'RATIO';
  numerator_events: string[];
  denominator_events: string[] | null;
  defined_at: string | null;
}
interface StubMetric {
  metric_key: string;
  source: string;
  versions: StubVersion[];
}
export interface StubValue {
  metric_key: string;
  definition_version: number;
  period_start: string;
  period_end: string;
  market_id: string | null;
  service_region_id: string | null;
  computed_at: string;
  numerator: number;
  denominator: number | null;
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
  err(400, 'INTELLIGENCE_REQUEST_INVALID', { fields });

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const RECORDED_AT = '2026-11-30T09:00:00.000Z';

const count = (key: string, event: string, definedAt: string | null): StubMetric => ({
  metric_key: key,
  source: 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
  versions: [
    {
      definition_version: 1,
      value_kind: 'COUNT',
      numerator_events: [event],
      denominator_events: null,
      defined_at: definedAt,
    },
  ],
});
const ratio = (
  key: string,
  over: [string, string],
  definedAt: string | null,
  source = 'INITIAL_DEPLOYMENT_SPECIFICATION_48',
): StubMetric => ({
  metric_key: key,
  source,
  versions: [
    {
      definition_version: 1,
      value_kind: 'RATIO',
      numerator_events: [over[0]],
      denominator_events: [over[1]],
      defined_at: definedAt,
    },
  ],
});

const day = (n: number): string => `2026-11-${String(n).padStart(2, '0')}T00:00:00.000Z`;

export class AnalyticsStub {
  readonly requests: Recorded[] = [];
  readonly violations: string[] = [];
  /** OD-W9-15: null on main, so every value is withheld. */
  minimum: number | null = null;
  /** Whether the server holds a sign-in from the last 15 minutes. */
  recentSignIn = true;
  /** The one set of counts; `undefined` while no row exists. */
  projection: { state: State; version: number; state_changed_at: string } | undefined = {
    state: 'CURRENT',
    version: 3,
    state_changed_at: '2026-12-01T06:00:00.000Z',
  };
  /** Two recorded metrics (a count and a ratio) and three that are listed and not recorded. */
  metrics: StubMetric[] = [
    count('SAFETY_ESCALATIONS', 'fixora.diagnosis_ai.safety_escalated', RECORDED_AT),
    ratio(
      'HUMAN_REVIEW_RATE',
      ['fixora.diagnosis_ai.human_review_requested', 'fixora.diagnosis_ai.ai_analysis_completed'],
      RECORDED_AT,
    ),
    count('MANUAL_DISPATCHES', 'fixora.marketplace_fulfillment.manual_dispatch_required', null),
    ratio(
      'JOB_OFFER_ACCEPTANCE_RATE',
      ['fixora.marketplace_fulfillment.job_accepted', 'fixora.marketplace_fulfillment.job_offered'],
      null,
    ),
    ratio(
      'BOOKING_CONVERSION_RATE',
      [
        'fixora.marketplace_fulfillment.service_requested',
        'fixora.diagnosis_ai.diagnostic_result_ready',
      ],
      null,
      'MASTER_BUSINESS_PLAN',
    ),
  ];
  /** Counts chosen so that no shown or withheld number can be mistaken for another. */
  values: StubValue[] = [
    this.value('SAFETY_ESCALATIONS', 20, { numerator: 4711, market: MARKET }),
    this.value('SAFETY_ESCALATIONS', 20, { numerator: 3, market: MARKET, region: REGION }),
    this.value('SAFETY_ESCALATIONS', 19, { numerator: 812, market: MARKET, region: REGION }),
    this.value('HUMAN_REVIEW_RATE', 20, { numerator: 137, denominator: 9043 }),
    this.value('HUMAN_REVIEW_RATE', 19, { numerator: 2, denominator: 5120 }),
  ];
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  private value(
    metricKey: string,
    start: number,
    input: { numerator: number; denominator?: number; market?: string; region?: string },
  ): StubValue {
    return {
      metric_key: metricKey,
      definition_version: 1,
      period_start: day(start),
      period_end: day(start + 1),
      market_id: input.market ?? null,
      service_region_id: input.region ?? null,
      computed_at: `2026-11-${String(start + 1)}T06:00:00.000Z`,
      numerator: input.numerator,
      denominator: input.denominator ?? null,
    };
  }

  commands(): Recorded[] {
    return this.requests.filter((r) => r.method === 'POST');
  }

  reads(): string[] {
    return this.requests.filter((r) => r.method === 'GET').map((r) => r.path);
  }

  /** Another administrator's rebuild ends, or the job marks the counts, behind the screen's back. */
  moveBehind(state: State): void {
    if (this.projection === undefined) return;
    this.projection = {
      state,
      version: this.projection.version + 1,
      state_changed_at: '2026-12-02T08:00:00.000Z',
    };
  }

  /** The reviewed list gains a second version of a metric (a code change), not yet recorded. */
  listSecondVersion(metricKey: string): void {
    const metric = this.metrics.find((m) => m.metric_key === metricKey);
    const first = metric?.versions[0];
    if (metric === undefined || first === undefined) return;
    metric.versions.push({ ...first, definition_version: 2, defined_at: null });
  }

  /** The server's own decision of what a value shows (FIX-INT-002 D-6, D-7). */
  private displayed(value: StubValue) {
    if (this.projection?.state !== 'CURRENT') {
      return { status: 'WITHHELD', reason: 'PROJECTION_NOT_CURRENT' };
    }
    if (this.minimum === null)
      return { status: 'WITHHELD', reason: 'MINIMUM_GROUP_SIZE_UNDECIDED' };
    const counts = [value.numerator, ...(value.denominator === null ? [] : [value.denominator])];
    if (counts.some((n) => n < (this.minimum ?? 0))) {
      return { status: 'WITHHELD', reason: 'BELOW_MINIMUM_GROUP_SIZE' };
    }
    return { status: 'SHOWN', numerator: value.numerator, denominator: value.denominator };
  }

  private view(value: StubValue) {
    return {
      period_start: value.period_start,
      period_end: value.period_end,
      market_id: value.market_id,
      service_region_id: value.service_region_id,
      computed_at: value.computed_at,
      value: this.displayed(value),
    };
  }

  private newest(values: StubValue[]): StubValue[] {
    return [...values].sort((a, b) => b.period_start.localeCompare(a.period_start));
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
    if (!path.startsWith(`${BASE}/`)) {
      this.violations.push(`${method} ${path}: not a route of these screens`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    const rest = path.slice(BASE.length);
    if (method === 'GET') {
      if (key !== undefined) this.violations.push(`${method} ${path}: a key on a read`);
      return this.read(rest, request.query, `${method} ${path}`);
    }
    const define = /^\/metrics\/([^/]+)\/versions$/.exec(rest);
    const rebuild = /^\/projections\/([^/]+)\/rebuild$/.exec(rest);
    if (method !== 'POST' || (define === null && rebuild === null)) {
      this.violations.push(`${method} ${path}: not a route of these screens`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    if (key === undefined || key === '') {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    // both commands are power actions
    if (!this.recentSignIn) return err(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    const body = (request.body ?? {}) as Record<string, unknown>;
    const extra = Object.keys(body).filter((f) => !['expected_version', 'reason'].includes(f));
    if (extra.length > 0) this.violations.push(`${method} ${path}: fields ${extra.join(',')}`);
    const fingerprint = `${path} ${JSON.stringify(body)}`;
    const stored = this.stored.get(key);
    if (stored !== undefined) {
      if (stored.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return stored.answer;
    }
    const reason = body.reason;
    if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 1000) {
      return invalid('reason');
    }
    const answer =
      define !== null
        ? this.define(define[1] ?? '', body.expected_version)
        : this.rebuild(rebuild?.[1] ?? '', body.expected_version);
    // only an applied command is kept for a replay, as the server keeps it
    if (answer.status < 300) this.stored.set(key, { fingerprint, answer });
    return answer;
  };

  private allowed(query: Readonly<Record<string, string>>, names: string[], what: string): void {
    const extra = Object.keys(query).filter((name) => !names.includes(name));
    if (extra.length > 0) this.violations.push(`${what}: query ${extra.join(',')}`);
  }

  private recorded(metric: StubMetric): StubVersion | undefined {
    return metric.versions.filter((v) => v.defined_at !== null).at(-1);
  }

  private read(rest: string, query: Readonly<Record<string, string>>, what: string): ApiAnswer {
    if (rest === '/catalog') {
      this.allowed(query, [], what);
      return ok({
        minimum_group_size: this.minimum,
        metrics: this.metrics,
        projections: [
          {
            projection_key: PROJECTION,
            state: this.projection?.state ?? null,
            state_changed_at: this.projection?.state_changed_at ?? null,
            version: this.projection?.version ?? null,
          },
        ],
      });
    }
    const board = /^\/projections\/([^/]+)$/.exec(rest);
    if (board !== null) {
      this.allowed(query, ['limit'], what);
      if (board[1] !== PROJECTION || this.projection === undefined) {
        return err(404, 'INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND');
      }
      const current = this.projection.state === 'CURRENT';
      return ok({
        projection_key: PROJECTION,
        state: this.projection.state,
        served_as_current: current,
        state_changed_at: this.projection.state_changed_at,
        version: this.projection.version,
        minimum_group_size: this.minimum,
        values: current
          ? this.newest(this.values).map((value) => ({
              ...this.view(value),
              metric_key: value.metric_key,
              definition_version: value.definition_version,
            }))
          : [],
        has_more: false,
      });
    }
    const one = /^\/metrics\/([^/]+)(\/geo-density)?$/.exec(rest);
    if (one === null) {
      this.violations.push(`${what}: not a route of these screens`);
      return err(404, 'API_ROUTE_NOT_FOUND');
    }
    this.allowed(query, ['definition_version', 'limit'], what);
    const metricKey = one[1] ?? '';
    if (!CODE.test(metricKey)) return invalid('metric_key');
    const metric = this.metrics.find((m) => m.metric_key === metricKey);
    if (metric === undefined) return err(404, 'INTELLIGENCE_METRIC_NOT_IN_CATALOG');
    const asked = query.definition_version;
    const selected =
      asked === undefined
        ? this.recorded(metric)
        : metric.versions.find(
            (v) => v.defined_at !== null && String(v.definition_version) === asked,
          );
    if (selected === undefined) return err(404, 'INTELLIGENCE_METRIC_DEFINITION_NOT_FOUND');
    const values = this.newest(
      this.values.filter(
        (v) => v.metric_key === metricKey && v.definition_version === selected.definition_version,
      ),
    ).map((value) => ({
      ...this.view(value),
      projection_key: PROJECTION,
      projection_state: this.projection?.state ?? 'PENDING',
    }));
    if (one[2] !== undefined) {
      return ok({
        metric_key: metricKey,
        definition_version: selected.definition_version,
        level: 'SERVICE_REGION',
        minimum_group_size: this.minimum,
        regions: values.filter((v) => v.service_region_id !== null),
        has_more: false,
      });
    }
    return ok({
      metric_key: metricKey,
      definition_version: selected.definition_version,
      value_kind: selected.value_kind,
      minimum_group_size: this.minimum,
      versions: metric.versions.filter((v) => v.defined_at !== null),
      values,
      has_more: false,
    });
  }

  private define(metricKey: string, expected: unknown): ApiAnswer {
    const metric = this.metrics.find((m) => m.metric_key === metricKey);
    if (metric === undefined) return err(404, 'INTELLIGENCE_METRIC_NOT_IN_CATALOG');
    const current = this.recorded(metric)?.definition_version ?? 0;
    if (expected === undefined ? current !== 0 : expected !== current) {
      return err(409, 'VERSION_CONFLICT', { current_version: current });
    }
    const next = metric.versions.find((v) => v.definition_version === current + 1);
    if (next === undefined) return err(409, 'INTELLIGENCE_METRIC_UP_TO_DATE');
    next.defined_at = '2026-12-02T08:30:00.000Z';
    return ok(
      {
        metric_definition: {
          id: 'cccccccc-0000-4000-8000-000000000001',
          metric_key: metricKey,
          definition_version: next.definition_version,
          value_kind: next.value_kind,
          defined_at: next.defined_at,
          numerator_events: next.numerator_events,
          denominator_events: next.denominator_events,
        },
      },
      201,
    );
  }

  private rebuild(projectionKey: string, expected: unknown): ApiAnswer {
    if (projectionKey !== PROJECTION || this.projection === undefined) {
      return err(404, 'INTELLIGENCE_EVENT_PROJECTION_NOT_FOUND');
    }
    if (typeof expected !== 'number') return invalid('expected_version');
    if (expected !== this.projection.version) {
      return err(409, 'VERSION_CONFLICT', { current_version: this.projection.version });
    }
    const { state } = this.projection;
    if (state !== 'CURRENT' && state !== 'STALE') {
      return err(409, 'INTELLIGENCE_INVALID_STATE_TRANSITION');
    }
    // CURRENT goes through STALE: two moves, two versions
    this.projection = {
      state: 'REBUILDING',
      version: this.projection.version + (state === 'CURRENT' ? 2 : 1),
      state_changed_at: '2026-12-02T08:45:00.000Z',
    };
    this.values = [];
    return ok({ projection: { projection_key: PROJECTION, ...this.projection } });
  }
}
