import type { ApiAnswer, ApiRequestView, MeAnswer } from './fixtures';
import { STORAGE_ORIGIN } from './playwright.config';

/**
 * A real-shaped stand-in for the Diagnosis review routes (FIX-OPSW-005 D17). It keeps state, answers
 * with the contract's envelopes and codes, and applies the server's rules in the places the screens
 * depend on (named reviewer, safety hold, escalation, evidence floor, return limit, approved lists,
 * figure and do-it-yourself refusals, versions, idempotency). It also checks what it is sent: the
 * bearer, the `Idempotency-Key`, the JSON body and the closed set of body fields; anything else is
 * recorded as a violation that a test asserts is empty. It proves this app against the contract. It
 * does not prove the server.
 */

export const ME_ID = '11111111-1111-4111-8111-111111111111';
export const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const NIL = '00000000-0000-4000-8000-000000000000';

export const REVIEWER_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: ME_ID,
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: [
        'diagnostic.review.read',
        'diagnostic.review.complete',
        'diagnostic.evidence.read',
      ],
    },
    meta: {},
  },
};

export interface StubReview {
  review_id: string;
  diagnostic_case_id: string;
  status: 'REQUESTED' | 'IN_PROGRESS';
  case_version: number;
  version: number;
  requested_at: string;
  hold_reasons: (
    | 'SAFETY_CHECK_REFUSED'
    | 'NO_ACTIVE_SAFETY_POLICY'
    | 'SAFETY_POLICY_REVIEW_REQUIRED'
    | 'MEDIA_FAILED'
  )[];
  usable: number;
  arriving: number;
  reviewer: string | null;
  escalation: boolean;
  returns: number;
  /** G-HO-004-1: what the answers to the safety questions ask for. */
  attention?: 'YES' | 'UNCLEAR' | null;
}

export interface StubHeld {
  diagnostic_case_id: string;
  version: number;
  hold_reasons: StubReview['hold_reasons'];
  usable: number;
  arriving: number;
  updated_at: string;
  status?: string;
  attention?: StubReview['attention'];
}

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly key: string | undefined;
  readonly body: unknown;
  readonly authorization: string | undefined;
}

export interface StubAnswer {
  question_key: string;
  prompt: string | null;
  kind: 'question' | 'statement' | 'unknown';
  answer: 'yes' | 'no' | 'unanswered' | 'unreadable';
  earlier_answers: StubAnswer['answer'][];
  attention: 'YES' | 'UNCLEAR' | null;
  answered_at: string | null;
  answered_under: { question_set_id: string; question_set_version: number } | null;
}
export const stubAnswer = (change: Partial<StubAnswer> = {}): StubAnswer => ({
  question_key: 'understood_one',
  prompt: 'Have you read and understood this?',
  kind: 'statement',
  answer: 'yes',
  earlier_answers: [],
  attention: null,
  answered_at: '2026-11-01T09:00:00.000Z',
  answered_under: { question_set_id: 'set-one', question_set_version: 2 },
  ...change,
});

const uuid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const reviewId = (n: number): string => uuid(100 + n);
export const caseId = (n: number): string => uuid(200 + n);
export const assetId = (n: number): string => uuid(300 + n);

export function review(n: number, overrides: Partial<StubReview> = {}): StubReview {
  return {
    review_id: reviewId(n),
    diagnostic_case_id: caseId(n),
    status: 'IN_PROGRESS',
    case_version: 7,
    version: 2,
    requested_at: `2026-11-0${String(n)}T10:00:00.000Z`,
    hold_reasons: [],
    usable: 1,
    arriving: 0,
    reviewer: ME_ID,
    escalation: false,
    returns: 0,
    ...overrides,
  };
}

const err = (status: number, code: string, details: Record<string, unknown> = {}): ApiAnswer => ({
  status,
  body: {
    error: { code, message: 'SERVER PROSE THAT MUST NOT BE SHOWN', retryable: false, details },
  },
});
const ok = (data: unknown, headers: Record<string, string> = {}): ApiAnswer => ({
  status: 200,
  body: { data, meta: { request_id: NIL, correlation_id: NIL } },
  headers,
});

const FIGURE = /\d|dollar|price|estimate/i;
const DIY = /diy|yourself/i;
const BODY_FIELDS: Record<string, readonly string[]> = {
  start: ['expected_version'],
  route: ['expected_version'],
  complete: ['expected_version', 'outcome', 'notes'],
  close: ['expected_version', 'guidance_id', 'guidance_version'],
  conclude: ['expected_version', 'recommendation_code', 'trade_code', 'scope_content', 'notes'],
};

export class ReviewStub {
  reviews: StubReview[] = [];
  held: StubHeld[] = [];
  evidence = new Map<string, { asset_id: string; content_type: string }[]>();
  /** The safety answers the server states for any case under review. */
  answers: StubAnswer[] = [stubAnswer()];
  /** The cases with a yes no reviewer has taken, as the server counts them. */
  waiting: { waiting_count: number; not_ready_count: number; newest_submitted_at: string | null } =
    {
      waiting_count: 0,
      not_ready_count: 0,
      newest_submitted_at: null,
    };
  /**
   * The case leaves the review at the moment its evidence is asked for. Emptying `reviews` in a test
   * before the press instead races the page's own reads: a late one takes the button away.
   */
  leavesAtEvidence = false;
  /** How long an evidence link lives. */
  evidenceLifeMs = 120_000;
  readonly requests: Recorded[] = [];
  /** Requests that broke the contract (a missing key, an extra body field, a wrong type). */
  readonly violations: string[] = [];
  /** Approved codes and guidance; `null` accepts any (the internal alpha). */
  approvedCodes: string[] | null = null;
  approvedGuidance: string[] = ['GUIDE_ONE'];
  /** A production composition refuses scope content. */
  release = false;
  /** The reviewer another review names asked for the case or belongs to its household (Diagnosis A-57). */
  namedReviewerMayNotReview = false;
  returnLimit = 2;
  /** Supply's trades; `null`: this reviewer may not read them. */
  trades: { code: string; retired?: boolean }[] | null = [
    { code: 'HVAC' },
    { code: 'PLUMBING' },
    { code: 'OLD_TRADE', retired: true },
  ];
  /** The trades the server knows when a result names one. */
  knownTrades = ['HVAC', 'PLUMBING'];
  /** Every request but `/me` answers this until cleared (the server is down). */
  down: ApiAnswer | undefined;
  /**
   * The next request whose path matches answers this once (`times` for more); `after` lets that many
   * matching requests through first (FIX-SEC-004 D7: the admission check reads the queue before the
   * queue screen does, so a test of the screen's own first read sets `after: 1`).
   */
  failNext: { match: RegExp; answer: ApiAnswer; times?: number; after?: number } | undefined;
  private readonly stored = new Map<string, { fingerprint: string; answer: ApiAnswer }>();

  /** Another administrator takes the review before this reviewer's request arrives. */
  steal(n: number): void {
    const found = this.reviews.find((r) => r.review_id === reviewId(n));
    if (found !== undefined) found.reviewer = OTHER_ID;
  }

  find(n: number): StubReview | undefined {
    return this.reviews.find((r) => r.review_id === reviewId(n));
  }

  requestsTo(pattern: RegExp): Recorded[] {
    return this.requests.filter((r) => pattern.test(`${r.method} ${r.path}`));
  }

  handler = (request: ApiRequestView): ApiAnswer | undefined => {
    const { method, path } = request;
    const key = request.headers['idempotency-key'];
    this.requests.push({
      method,
      path,
      key,
      body: request.body,
      authorization: request.headers.authorization,
    });
    if (!/^Bearer [A-Za-z0-9._-]+$/.test(request.headers.authorization ?? '')) {
      this.violations.push(`${method} ${path}: no bearer credential`);
    }
    if (this.failNext?.match.test(path) === true && (this.failNext.after ?? 0) > 0) {
      this.failNext = { ...this.failNext, after: (this.failNext.after ?? 0) - 1 };
    } else if (this.failNext?.match.test(path) === true) {
      const { answer, times = 1 } = this.failNext;
      this.failNext = times > 1 ? { ...this.failNext, times: times - 1 } : undefined;
      return answer;
    }
    if (this.down !== undefined) return this.down;
    return this.route(request, key);
  };

  private route(request: ApiRequestView, key: string | undefined): ApiAnswer | undefined {
    const { method, path } = request;
    const base = '/api/v1/manage';
    if (method === 'GET' && path === `${base}/diagnostic-reviews`) return ok(this.queue());
    if (method === 'GET' && path === `${base}/diagnostics/held`) return ok(this.heldList());
    if (method === 'GET' && path === `${base}/trades`) {
      if (this.trades === null) return err(403, 'AUTH_FORBIDDEN');
      return ok({
        trades: this.trades.map((trade, index) => ({
          id: uuid(500 + index),
          trade_code: trade.code,
          retired_at: trade.retired === true ? '2026-11-01T00:00:00.000Z' : null,
          skills: [],
        })),
      });
    }
    const evidence = /^\/api\/v1\/manage\/diagnostics\/([0-9a-f-]{36})\/evidence$/.exec(path);
    if (method === 'GET' && evidence !== null) return this.readEvidence(evidence[1] ?? '');
    const answered = /^\/api\/v1\/manage\/diagnostics\/([0-9a-f-]{36})\/safety-answers$/.exec(path);
    if (method === 'GET' && answered !== null) return this.readAnswers(answered[1] ?? '');
    const routed = /^\/api\/v1\/manage\/diagnostics\/([0-9a-f-]{36})\/route-to-review$/.exec(path);
    if (method === 'POST' && routed !== null) {
      return this.command('route', request, key, () =>
        this.routeHeld(routed[1] ?? '', request.body),
      );
    }
    const action =
      /^\/api\/v1\/manage\/diagnostic-reviews\/([0-9a-f-]{36})\/(start|complete|close-with-safety-guidance|conclude-with-result)$/.exec(
        path,
      );
    if (method === 'POST' && action !== null) {
      const name =
        {
          start: 'start',
          complete: 'complete',
          'close-with-safety-guidance': 'close',
          'conclude-with-result': 'conclude',
        }[action[2] ?? ''] ?? '';
      return this.command(name, request, key, () => this.act(name, action[1] ?? '', request.body));
    }
    return undefined;
  }

  private queue() {
    return {
      reviews: this.reviews.map((r) => ({
        review_id: r.review_id,
        diagnostic_case_id: r.diagnostic_case_id,
        status: r.status,
        outcome: null,
        version: r.version,
        case_version: r.case_version,
        requested_at: r.requested_at,
        hold_reasons: r.hold_reasons,
        usable_media_count: r.usable,
        uploads_in_progress_count: r.arriving,
        reviewer_user_id: r.reviewer,
        safety_escalation_recorded: r.escalation,
        evidence_returns_used: r.returns,
        safety_answer_attention: r.attention ?? null,
      })),
      safety_answers: this.waiting,
    };
  }

  private heldList() {
    return {
      cases: this.held.map((h) => ({
        diagnostic_case_id: h.diagnostic_case_id,
        version: h.version,
        status: h.status ?? 'MEDIA_PROCESSING',
        hold_reasons: h.hold_reasons,
        safety_answer_attention: h.attention ?? null,
        usable_media_count: h.usable,
        uploads_in_progress_count: h.arriving,
        updated_at: h.updated_at,
      })),
    };
  }

  private readAnswers(id: string): ApiAnswer {
    if (!this.reviews.some((r) => r.diagnostic_case_id === id)) {
      return err(409, 'DIAGNOSIS_CASE_NOT_UNDER_REVIEW');
    }
    return ok({
      diagnostic_case_id: id,
      question_set_id: 'set-one',
      question_set_version: 2,
      answers: this.answers,
    });
  }

  private readEvidence(id: string): ApiAnswer {
    if (this.leavesAtEvidence) this.reviews = [];
    const open = this.reviews.some((r) => r.diagnostic_case_id === id);
    if (!open) return err(409, 'DIAGNOSIS_CASE_NOT_UNDER_REVIEW');
    const items = this.evidence.get(id) ?? [];
    return ok({
      diagnostic_case_id: id,
      assets: items.map((a) => ({
        ...a,
        read_url: `${STORAGE_ORIGIN}/signed/${a.asset_id}?signature=secret-signature`,
        expires_at: new Date(Date.now() + this.evidenceLifeMs).toISOString(),
      })),
    });
  }

  /** Idempotency and the closed body, then the action. */
  private command(
    name: string,
    request: ApiRequestView,
    key: string | undefined,
    run: () => ApiAnswer,
  ): ApiAnswer {
    const { method, path, body } = request;
    if (key === undefined || !/^[0-9a-f-]{36}$/.test(key)) {
      this.violations.push(`${method} ${path}: no Idempotency-Key`);
      return err(400, 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      this.violations.push(`${method} ${path}: body is not an object`);
      return err(400, 'DIAGNOSIS_REQUEST_INVALID');
    }
    const record = body as Record<string, unknown>;
    const extra = Object.keys(record).filter((k) => !(BODY_FIELDS[name] ?? []).includes(k));
    if (extra.length > 0 || !Number.isInteger(record.expected_version)) {
      this.violations.push(`${method} ${path}: body fields ${JSON.stringify(Object.keys(record))}`);
      return err(400, 'DIAGNOSIS_REQUEST_INVALID');
    }
    const fingerprint = `${path}|${JSON.stringify(body)}`;
    const earlier = this.stored.get(key);
    if (earlier !== undefined) {
      if (earlier.fingerprint !== fingerprint) return err(409, 'IDEMPOTENCY_KEY_REUSED');
      return {
        ...earlier.answer,
        headers: { ...earlier.answer.headers, 'idempotency-replayed': 'true' },
      };
    }
    const answer = run();
    if (answer.status === 200) this.stored.set(key, { fingerprint, answer });
    return answer;
  }

  private version(record: Record<string, unknown>, current: number): ApiAnswer | undefined {
    return record.expected_version === current
      ? undefined
      : err(409, 'VERSION_CONFLICT', { current_version: current });
  }

  private routeHeld(id: string, body: unknown): ApiAnswer {
    const held = this.held.find((h) => h.diagnostic_case_id === id);
    if (held === undefined) return err(409, 'DIAGNOSIS_CASE_NOT_HELD');
    const conflict = this.version(body as Record<string, unknown>, held.version);
    if (conflict !== undefined) return conflict;
    const n = this.reviews.length + this.held.length + 20;
    const created: StubReview = {
      review_id: uuid(400 + n),
      diagnostic_case_id: id,
      status: 'REQUESTED',
      case_version: held.version + 1,
      version: 1,
      requested_at: held.updated_at,
      hold_reasons: held.hold_reasons,
      usable: held.usable,
      arriving: held.arriving,
      reviewer: null,
      escalation: false,
      returns: 0,
    };
    this.held = this.held.filter((h) => h !== held);
    this.reviews.push(created);
    return ok({
      diagnostic_case_id: id,
      status: 'REVIEW_REQUIRED',
      version: created.case_version,
      review_id: created.review_id,
    });
  }

  private act(name: string, id: string, rawBody: unknown): ApiAnswer {
    const body = rawBody as Record<string, unknown>;
    const found = this.reviews.find((r) => r.review_id === id);
    if (found === undefined) return err(404, 'DIAGNOSIS_REVIEW_NOT_FOUND');
    const conflict = this.version(body, found.case_version);
    if (conflict !== undefined) return conflict;
    const refused = found.hold_reasons.includes('SAFETY_CHECK_REFUSED');
    const heldForPerson =
      found.hold_reasons.includes('NO_ACTIVE_SAFETY_POLICY') ||
      found.hold_reasons.includes('SAFETY_POLICY_REVIEW_REQUIRED');
    const transition = (status: string): ApiAnswer => {
      this.reviews = this.reviews.filter((r) => r !== found);
      return ok({
        diagnostic_case_id: found.diagnostic_case_id,
        status,
        version: found.case_version + 1,
        review_id: found.review_id,
      });
    };
    if (name === 'start') {
      // under way: only a reviewer who may not review the case is replaced (Diagnosis A-57)
      const takeOver = found.status === 'IN_PROGRESS' && this.namedReviewerMayNotReview;
      if (found.status !== 'REQUESTED' && !takeOver) {
        return err(409, 'DIAGNOSIS_INVALID_STATE_TRANSITION');
      }
      found.status = 'IN_PROGRESS';
      found.reviewer = ME_ID;
      found.case_version += 1;
      found.version += 1;
      return ok({
        review_id: found.review_id,
        diagnostic_case_id: found.diagnostic_case_id,
        status: 'IN_PROGRESS',
        outcome: null,
        version: found.version,
        case_version: found.case_version,
        requested_at: found.requested_at,
      });
    }
    if (name === 'complete') {
      const outcome = body.outcome;
      if (
        found.escalation &&
        (outcome === 'RESULT_READY' || outcome === 'MORE_EVIDENCE_REQUIRED')
      ) {
        return err(422, 'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE');
      }
      if (
        (outcome === 'RESULT_READY' && (refused || heldForPerson)) ||
        (outcome === 'MORE_EVIDENCE_REQUIRED' && refused)
      ) {
        return err(422, 'DIAGNOSIS_CASE_HELD');
      }
      if (outcome === 'MORE_EVIDENCE_REQUIRED' && found.returns >= this.returnLimit) {
        return err(422, 'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE');
      }
      if (outcome !== 'RESULT_READY' && outcome !== 'MORE_EVIDENCE_REQUIRED') {
        return err(422, 'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE');
      }
      this.reviews = this.reviews.filter((r) => r !== found);
      return ok({
        review_id: found.review_id,
        diagnostic_case_id: found.diagnostic_case_id,
        status: 'COMPLETED',
        outcome,
        version: found.version + 1,
        case_version: found.case_version + 1,
        requested_at: found.requested_at,
      });
    }
    if (found.reviewer !== ME_ID) return err(403, 'DIAGNOSIS_ACTOR_NOT_PERMITTED');
    if (name === 'close') {
      // the server tests "the check did not allow a result", which a case held for a person meets
      if (!found.escalation && !refused && !heldForPerson) {
        return err(422, 'DIAGNOSIS_NOT_SAFETY_CASE');
      }
      if (
        body.guidance_version !== 1 ||
        !this.approvedGuidance.includes(String(body.guidance_id))
      ) {
        return err(422, 'DIAGNOSIS_SAFETY_GUIDANCE_NOT_APPROVED');
      }
      return transition('CLOSED');
    }
    // conclude
    const code = String(body.recommendation_code);
    const codeProblem = DIY.test(code)
      ? 'DIAGNOSIS_DIY_OUTCOME_REFUSED'
      : FIGURE.test(code)
        ? 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED'
        : undefined;
    if (codeProblem !== undefined) return err(422, codeProblem);
    if (this.approvedCodes !== null && !this.approvedCodes.includes(code)) {
      return err(422, 'DIAGNOSIS_RECOMMENDATION_CODE_NOT_APPROVED');
    }
    if (body.trade_code !== undefined && !this.knownTrades.some((t) => t === body.trade_code)) {
      return err(422, 'DIAGNOSIS_TRADE_UNKNOWN');
    }
    const scope = body.scope_content as { summary?: string } | undefined;
    if (scope !== undefined) {
      if (this.release) return err(422, 'DIAGNOSIS_SCOPE_TEXT_NOT_APPROVED');
      if (DIY.test(scope.summary ?? '')) return err(422, 'DIAGNOSIS_DIY_OUTCOME_REFUSED');
      if (FIGURE.test(scope.summary ?? '')) return err(422, 'DIAGNOSIS_ESTIMATE_FIGURE_REFUSED');
    }
    if (found.escalation) return err(422, 'DIAGNOSIS_SAFETY_ESCALATION_ACTIVE');
    if (refused) return err(422, 'DIAGNOSIS_CASE_HELD');
    if (!heldForPerson) return err(422, 'DIAGNOSIS_NOT_HELD_FOR_PERSON');
    if (found.arriving > 0)
      return err(422, 'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT', { reason: 'UPLOAD_IN_PROGRESS' });
    if (found.usable < 1)
      return err(422, 'DIAGNOSIS_RESULT_EVIDENCE_INSUFFICIENT', { reason: 'NO_USABLE_MEDIA' });
    return transition('CUSTOMER_DECISION');
  }
}
