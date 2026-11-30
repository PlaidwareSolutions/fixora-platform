import type {
  ApiFailure,
  ApiResult,
  CommandOutcome,
  WorkOrderCommandResponse,
} from '@fixora/api-client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  type Attempt,
  EVIDENCE_KINDS,
  EVIDENCE_OPERATIONS,
  FINAL,
  LINK_FAILURES_BEFORE_NEW_SLOT,
  type Problem,
  attachPhoto,
  cleared,
  isAttached,
  loadEvidence,
  localRefusal,
  nextStep,
  parseEvidence,
  problemOf,
  requestSlot,
  sizeWords,
  slotOf,
  typeWords,
  withFailure,
  withSlot,
} from './evidence';

const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const E1 = '11111111-1111-4111-8111-111111111111';
const E2 = '22222222-2222-4222-8222-222222222222';
const LINK_SECRET = 'http://127.0.0.1:4312/upload/zq-secret-token';

const row = (over: Record<string, unknown> = {}) => ({
  id: E1,
  work_order_id: WORK_ORDER,
  evidence_kind: 'BEFORE',
  content_type: 'image/jpeg',
  size_bytes: 2048,
  processing_status: 'UPLOADED',
  uploaded_at: '2030-01-05T15:00:00Z',
  version: 2,
  ...over,
});
const body = (over: Record<string, unknown> = {}) => ({
  work_order_id: WORK_ORDER,
  evidence: [row()],
  can_add_evidence: true,
  evidence_limits: {
    allowed_content_types: ['image/jpeg', 'image/png'],
    max_size_bytes: 20_971_520,
  },
  ...over,
});

const ok = <T>(data: T, status = 200): ApiResult<T> => ({
  ok: true,
  status,
  data,
  replayed: false,
  correlationId: 'c',
});
const apiFailure = (status: number, code: string, details: Record<string, unknown> = {}) =>
  ({
    kind: 'api',
    status,
    code,
    message: 'SERVER TEXT MUST NOT BE READ',
    retryable: false,
    details,
    correlationId: 'ref-1',
  }) satisfies ApiFailure;
const failed = (
  state: string,
  failure: ApiFailure = apiFailure(500, 'X'),
): CommandOutcome<WorkOrderCommandResponse> =>
  ({
    ok: false,
    state,
    failure,
    intent: { idempotencyKey: 'k', correlationId: 'c' },
  }) as unknown as CommandOutcome<WorkOrderCommandResponse>;

const photo = { kind: 'AFTER' as const, contentType: 'image/jpeg', sizeBytes: 2048 };
const attempt = (over: Partial<Attempt> = {}): Attempt => ({
  workOrderId: WORK_ORDER,
  file: new Blob(['x'.repeat(2048)], { type: 'image/jpeg' }),
  kind: 'AFTER',
  contentType: 'image/jpeg',
  sizeBytes: 2048,
  evidenceId: null,
  stored: false,
  linkFailures: 0,
  ...over,
});
const NOW = 1_000_000;
const live = { expiresAt: new Date(NOW + 60_000) };
const ended = { expiresAt: new Date(NOW - 1) };

describe('the contract (FIX-TECH-010)', () => {
  const contract = JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../../../../contracts/generated/api/openapi.json'),
      'utf8',
    ),
  ) as {
    components: { schemas: Record<string, { properties: Record<string, { enum?: string[] }> }> };
  };

  it('offers exactly the contract kinds, and names only published operations', () => {
    const kinds = contract.components.schemas.EvidenceUploadRequest?.properties.evidence_kind?.enum;
    expect([...EVIDENCE_KINDS].sort()).toEqual([...(kinds ?? [])].sort());
    expect([...EVIDENCE_OPERATIONS]).toEqual([
      'getCompletionEvidence',
      'requestCompletionEvidenceUpload',
      'attachCompletionEvidence',
    ]);
  });

  it('D-3: the read the screen parses publishes can_add_evidence and evidence_limits', () => {
    const read = contract.components.schemas.CompletionEvidenceListResponse?.properties ?? {};
    expect(Object.keys(read).sort()).toEqual(
      [
        'can_add_evidence',
        'evidence',
        'evidence_limits',
        'work_order_id',
        // FIX-TECH-012 D-3: the completion statement, read by the completion screen (lib/completion.ts)
        'can_complete_work',
        'work_order_version',
        'completion_check',
      ].sort(),
    );
  });
});

describe('parseEvidence: the read as an allowlist', () => {
  it('reads the rows, the statement and the limits, and copies nothing else (never a key, a bucket or a link)', () => {
    const answer = parseEvidence(
      body({
        evidence: [
          row({ object_key: 'work-orders/x/before/y', bucket: 'b', upload_url: LINK_SECRET }),
          row({ id: E2, processing_status: 'PENDING_UPLOAD', uploaded_at: null }),
        ],
      }),
      WORK_ORDER,
    );
    expect(answer).toEqual({
      kind: 'evidence',
      view: {
        workOrderId: WORK_ORDER,
        items: [
          {
            id: E1,
            kind: 'BEFORE',
            contentType: 'image/jpeg',
            sizeBytes: 2048,
            status: 'attached',
            attachedAt: '2030-01-05T15:00:00Z',
          },
          {
            id: E2,
            kind: 'BEFORE',
            contentType: 'image/jpeg',
            sizeBytes: 2048,
            status: 'open',
            attachedAt: null,
          },
        ],
        canAdd: true,
        limits: { allowedContentTypes: ['image/jpeg', 'image/png'], maxSizeBytes: 20_971_520 },
      },
    });
    expect(JSON.stringify(answer)).not.toMatch(/work-orders\/|zq-secret|bucket/);
  });

  it('only the exact boolean true opens the controls; null limits are read as "none set"', () => {
    for (const value of ['true', 1, null, undefined, {}]) {
      const answer = parseEvidence(body({ can_add_evidence: value }), WORK_ORDER);
      expect(
        answer.kind === 'evidence' && answer.view.canAdd,
        `${typeof value}:${JSON.stringify(value)}`,
      ).toBe(false);
    }
    const none = parseEvidence(body({ evidence_limits: null }), WORK_ORDER);
    expect(none.kind === 'evidence' && none.view.limits).toBeNull();
  });

  it('a body it cannot read whole is unreadable as a whole, never shown in part', () => {
    const bad = [
      body({ work_order_id: E2 }),
      body({ evidence: [row({ work_order_id: E2 })] }),
      body({ evidence: [row({ processing_status: 'PROCESSING' })] }),
      body({ evidence: [row({ processing_status: 'constructor' })] }),
      body({ evidence: [row({ evidence_kind: 'VIDEO' })] }),
      body({ evidence: [row({ size_bytes: 0 })] }),
      body({ evidence: [row({ uploaded_at: null })] }), // attached with no time
      body({ evidence: [row({ content_type: 'image/jpeg; q=1' })] }),
      body({ evidence_limits: { allowed_content_types: [], max_size_bytes: 1 } }),
      body({ evidence_limits: { allowed_content_types: ['image/jpeg'], max_size_bytes: 0 } }),
      body({ evidence_limits: undefined }),
      body({ evidence: 'x' }),
      [],
    ];
    for (const raw of bad)
      expect(parseEvidence(raw, WORK_ORDER), JSON.stringify(raw)).toEqual({ kind: 'unreadable' });
  });

  it('loadEvidence: any 403 or 404 is the one neutral refusal; another failure stays a failure', async () => {
    const answers: ApiResult<unknown>[] = [
      { ok: false, failure: apiFailure(403, 'AUTH_FORBIDDEN') },
      { ok: false, failure: apiFailure(404, 'SERVICE_WORK_ORDER_NOT_FOUND') },
      { ok: false, failure: apiFailure(503, 'SERVICE_PORT_UNAVAILABLE') },
      ok(body()),
    ];
    const api = { call: () => Promise.resolve(answers.shift()) } as never;
    expect((await loadEvidence(api, WORK_ORDER, 'c')).ok && 'refused').toBe('refused');
    const second = await loadEvidence(api, WORK_ORDER, 'c');
    expect(second.ok && second.data).toEqual({ kind: 'refused' });
    expect((await loadEvidence(api, WORK_ORDER, 'c')).ok).toBe(false);
    const fourth = await loadEvidence(api, WORK_ORDER, 'c');
    expect(fourth.ok && fourth.data.kind).toBe('evidence');
  });
});

describe('the two steps send exactly the contract', () => {
  const session = {
    withRenewal: <T>(run: () => Promise<T>) => run(),
    // G-CMD-RETRY-PERSON-1: a binding that never goes stale (the helpers take a bound session)
    current: () => true,
  } as never;
  it('requestSlot sends the device type and exact size, a key, and nothing else; attachPhoto sends an empty body', async () => {
    const seen: { operation: string; input: Record<string, unknown> }[] = [];
    const api = {
      call: (operation: string, input: Record<string, unknown>) => {
        seen.push({ operation, input });
        return Promise.resolve(ok({ work_order: {} }, 201));
      },
    } as never;
    await requestSlot(api, session, WORK_ORDER, photo);
    await attachPhoto(api, session, WORK_ORDER, E1);
    expect(seen.map((s) => s.operation)).toEqual([
      'requestCompletionEvidenceUpload',
      'attachCompletionEvidence',
    ]);
    expect(seen[0]?.input.body).toEqual({
      evidence_kind: 'AFTER',
      content_type: 'image/jpeg',
      size_bytes: 2048,
    });
    expect(seen[0]?.input.params).toEqual({ workOrderId: WORK_ORDER });
    expect(typeof seen[0]?.input.idempotencyKey).toBe('string');
    expect(seen[1]?.input.body).toEqual({});
    expect(seen[1]?.input.params).toEqual({ workOrderId: WORK_ORDER, evidenceId: E1 });
    // a new key for every tap: the server abandons an older slot, nothing is attached twice
    await requestSlot(api, session, WORK_ORDER, photo);
    expect(seen[2]?.input.idempotencyKey).not.toBe(seen[0]?.input.idempotencyKey);
  });
});

describe('slotOf and isAttached read the answers as untrusted', () => {
  const answer = (over: Record<string, unknown> = {}, upload: Record<string, unknown> = {}) => ({
    work_order: {},
    evidence: row({
      evidence_kind: 'AFTER',
      processing_status: 'PENDING_UPLOAD',
      uploaded_at: null,
      ...over,
    }),
    upload: {
      method: 'PUT',
      upload_url: LINK_SECRET,
      expires_at: '2030-01-05T15:15:00Z',
      required_headers: { 'content-type': 'image/jpeg', 'content-length': '2048' },
      ...upload,
    },
  });

  it('gives the slot id and an in-memory link for this photo only', () => {
    const slot = slotOf(answer(), WORK_ORDER, photo);
    expect(slot?.evidenceId).toBe(E1);
    expect(slot?.link).toMatchObject({ url: LINK_SECRET, method: 'PUT' });
    expect(slot?.link.expiresAt.toISOString()).toBe('2030-01-05T15:15:00.000Z');
    for (const bad of [
      answer({ evidence_kind: 'BEFORE' }),
      answer({ size_bytes: 9 }),
      answer({ content_type: 'image/png' }),
      answer({ processing_status: 'UPLOADED', uploaded_at: '2030-01-05T15:00:00Z' }),
      answer({}, { method: 'POST' }),
      answer({}, { upload_url: '' }),
      answer({}, { expires_at: 'soon' }),
      { work_order: {} },
    ]) {
      expect(slotOf(bad, WORK_ORDER, photo), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it('only the server attaching THIS slot is a confirmation', () => {
    const attached = { evidence: row({ id: E1 }) };
    expect(isAttached(attached, WORK_ORDER, E1)).toBe(true);
    expect(isAttached(attached, WORK_ORDER, E2)).toBe(false);
    expect(
      isAttached(
        { evidence: row({ processing_status: 'PENDING_UPLOAD', uploaded_at: null }) },
        WORK_ORDER,
        E1,
      ),
    ).toBe(false);
    expect(isAttached({ work_order: {} }, WORK_ORDER, E1)).toBe(false);
  });
});

describe('problemOf: every answer read by its code, plan section 3', () => {
  const cases: [string, ApiFailure, Problem][] = [
    ['unprocessable', apiFailure(422, 'SERVICE_EVIDENCE_LIMITS_NOT_SET'), 'not_set_up'],
    ['unprocessable', apiFailure(422, 'SERVICE_EVIDENCE_LIMIT_EXCEEDED'), 'file_refused'],
    ['conflict', apiFailure(409, 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE'), 'not_now'],
    ['conflict', apiFailure(409, 'SERVICE_EVIDENCE_NOT_UPLOADED'), 'not_stored'],
    ['unprocessable', apiFailure(422, 'SERVICE_EVIDENCE_MISMATCH'), 'start_over'],
    ['conflict', apiFailure(409, 'SERVICE_EVIDENCE_NOT_PENDING'), 'start_over'],
    ['not_found', apiFailure(404, 'SERVICE_COMPLETION_EVIDENCE_NOT_FOUND'), 'start_over'],
    ['unavailable', apiFailure(503, 'SERVICE_STORAGE_UNAVAILABLE'), 'not_taken'],
    ['unexpected', apiFailure(500, 'DATABASE_COMMIT_UNKNOWN'), 'unknown'],
    ['forbidden', apiFailure(403, 'AUTH_FORBIDDEN'), 'forbidden'],
    ['not_found', apiFailure(404, 'SERVICE_WORK_ORDER_NOT_FOUND'), 'forbidden'],
    ['validation', apiFailure(400, 'SERVICE_REQUEST_INVALID'), 'not_accepted'],
    ['key_reused', apiFailure(409, 'IDEMPOTENCY_KEY_REUSED'), 'start_over'],
    ['unavailable', apiFailure(503, 'SERVICE_PORT_UNAVAILABLE'), 'not_taken'],
    ['rate_limited', apiFailure(429, 'RATE_LIMITED'), 'not_taken'],
    ['session_expired', apiFailure(401, 'AUTH_CREDENTIAL_EXPIRED'), 'not_taken'],
    ['not_registered', apiFailure(403, 'API_ACTOR_NOT_REGISTERED'), 'refused'],
    ['timeout', { kind: 'timeout', correlationId: 'ref-1' }, 'unknown'],
    ['offline', { kind: 'network', correlationId: 'ref-1' }, 'unknown'],
    ['unexpected', apiFailure(500, 'INTERNAL_UNEXPECTED'), 'unknown'],
    ['account_restricted', apiFailure(403, 'X_RESTRICTED'), 'failed'],
  ];
  it.each(cases)('%s %j -> %s', (state, failure, problem) => {
    expect(problemOf(failed(state, failure))?.problem).toBe(problem);
  });

  it('a 400 names only fields a person can act on; an unknown answer carries the support reference', () => {
    expect(
      problemOf(
        failed(
          'validation',
          apiFailure(400, 'SERVICE_REQUEST_INVALID', {
            fields: ['content_type', 'operation_id', 'size_bytes'],
          }),
        ),
      ),
    ).toEqual({ problem: 'not_accepted', fields: ['content_type', 'size_bytes'] });
    expect(problemOf(failed('account_restricted', apiFailure(403, 'X')))?.reference).toBe('ref-1');
    expect(
      problemOf({ ok: true, data: { work_order: {} }, replayed: false } as never),
    ).toBeUndefined();
  });

  it('only the answers no retry can change are final', () => {
    expect([...FINAL].sort()).toEqual(
      ['file_refused', 'forbidden', 'not_accepted', 'not_now', 'not_set_up', 'refused'].sort(),
    );
  });
});

describe('nextStep: what one tap of Try again runs (D-5, AC-2)', () => {
  const fail = (a: Attempt, problem: Problem, patch: Partial<Attempt> = {}) =>
    withFailure(a, { problem, fields: [] }, patch);

  it('a new photo asks for a slot', () => {
    expect(nextStep(attempt(), undefined, NOW)).toBe('request');
  });

  it('a photo that reached storage is attached again, never sent again', () => {
    const stored = attempt({ evidenceId: E1, stored: true });
    for (const problem of ['unknown', 'not_taken', 'failed', 'offline'] as const) {
      expect(nextStep(fail(stored, problem), live, NOW), problem).toBe('attach');
    }
  });

  it('a failed send goes again on a live link, at most twice; otherwise a new slot', () => {
    const slot = attempt({ evidenceId: E1 });
    expect(nextStep(fail(slot, 'upload_failed', { linkFailures: 1 }), live, NOW)).toBe('upload');
    expect(
      nextStep(
        fail(slot, 'upload_failed', { linkFailures: LINK_FAILURES_BEFORE_NEW_SLOT }),
        live,
        NOW,
      ),
    ).toBe('request');
    expect(nextStep(fail(slot, 'upload_failed'), ended, NOW)).toBe('request');
    expect(nextStep(fail(slot, 'upload_failed'), undefined, NOW)).toBe('request');
    // the object is missing: send it again on a live link
    expect(nextStep(fail(slot, 'not_stored'), live, NOW)).toBe('upload');
  });

  it('a slot that cannot be finished always starts over with a new slot', () => {
    const stored = attempt({ evidenceId: E1, stored: true });
    expect(nextStep(fail(stored, 'start_over'), live, NOW)).toBe('request');
  });

  it('a final answer runs nothing; a slot with no photo on the page can only be attached', () => {
    for (const problem of FINAL) {
      expect(nextStep(fail(attempt({ evidenceId: E1, stored: true }), problem), live, NOW)).toBe(
        'none',
      );
    }
    const open = attempt({ file: null, evidenceId: E1 });
    expect(nextStep(open, undefined, NOW)).toBe('attach');
    expect(nextStep(fail(open, 'unknown'), undefined, NOW)).toBe('attach');
    expect(nextStep(fail(open, 'not_stored'), undefined, NOW)).toBe('none');
    expect(nextStep(fail(open, 'start_over'), undefined, NOW)).toBe('none');
  });

  it('AC-2: no failure loses the photo, what it shows or the slot; a new slot keeps the photo', () => {
    const file = new Blob(['abc'], { type: 'image/png' });
    const base = attempt({ file, kind: 'COMPLETION', evidenceId: E1 });
    for (const problem of [
      'upload_failed',
      'not_taken',
      'unknown',
      'not_stored',
      'start_over',
      'offline',
    ] as const) {
      const after = fail(base, problem);
      expect(after.file).toBe(file);
      expect(after.kind).toBe('COMPLETION');
      expect(after.evidenceId).toBe(E1);
      expect(cleared(after)).toEqual({ ...base });
    }
    const renewed = withSlot(fail(base, 'start_over', { stored: true, linkFailures: 2 }), E2);
    expect(renewed).toEqual({ ...base, evidenceId: E2, stored: false, linkFailures: 0 });
  });
});

describe('words', () => {
  it('sizes and types in plain words (MB as OD-SVC-001-01 states it)', () => {
    expect(sizeWords(20_971_520)).toBe('20 MB');
    expect(sizeWords(2_621_440)).toBe('2.5 MB');
    expect(sizeWords(100_000)).toBe('97.7 KB');
    expect(sizeWords(500)).toBe('500 bytes');
    expect(typeWords('image/jpeg')).toBe('JPEG');
    expect(typeWords('image/HEIC')).toBe('HEIC');
    expect(typeWords('image/webp')).toBe('image/webp');
  });
});

describe('localRefusal (review m2): the server-stated list and size, checked before any request', () => {
  const limits = { allowedContentTypes: ['image/jpeg', 'image/png'], maxSizeBytes: 100_000 };
  it('refuses a type outside the list and a size above the largest; takes the largest size exactly', () => {
    expect(localRefusal({ contentType: 'image/heic', sizeBytes: 10 }, limits)).toBe('type');
    expect(localRefusal({ contentType: 'image/jpeg', sizeBytes: 100_001 }, limits)).toBe('size');
    expect(localRefusal({ contentType: 'image/jpeg', sizeBytes: 100_000 }, limits)).toBeUndefined();
    expect(localRefusal({ contentType: 'image/png', sizeBytes: 1 }, limits)).toBeUndefined();
  });
});
