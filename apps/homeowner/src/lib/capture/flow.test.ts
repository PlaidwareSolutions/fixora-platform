import { createSessionController } from '@fixora/auth-client';
import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it, vi } from 'vitest';

import { createReporter } from '../reporting';
import type { ClientReport } from '../reporting';
import { scriptedProvider } from '../test-services';
import { type CaptureDeps, MAX_EXPIRIES, createCaptureFlow, reasonOf } from './flow';
import type { Transport } from './uploader';

const CASE = '33333333-3333-4333-8333-333333333333';
const BLOB = new Blob(['abcd'], { type: 'video/webm' });
const FILE = { localId: 'f1', blob: BLOB, contentType: 'video/webm' };
const SECRET = 'zq-sig';

const apiFailure = (status: number, code: string): ApiFailure => ({
  kind: 'api',
  status,
  code,
  message: 'm',
  retryable: false,
  details: {},
  correlationId: '55555555-5555-4555-8555-555555555555',
});
const fail = <T>(failure: ApiFailure): ApiResult<T> => ({ ok: false, failure });
const good = <T>(data: T): ApiResult<T> => ({ ok: true, data, replayed: false }) as ApiResult<T>;

interface Call {
  readonly operation: string;
  readonly key: string | undefined;
  readonly params: Record<string, string> | undefined;
  readonly body: Record<string, unknown> | undefined;
}

/** A server that behaves like the Diagnosis media commands, with scripted refusals. */
function setup(
  script: {
    request?: (index: number) => ApiResult<unknown> | undefined;
    confirm?: (
      index: number,
    ) =>
      | 'ok'
      | 'mismatch'
      | 'not_uploaded'
      | 'unavailable'
      | 'conflict'
      | 'not_editable'
      | 'unreadable'
      | ApiResult<unknown>;
    abandon?: () => ApiResult<unknown> | undefined;
    puts?: (index: number) => number | 'throw';
    /** How far the server clock is behind the client: links are issued already (nearly) ended. */
    serverBehindMs?: number;
    /** Holds every send until released (to cancel or overlap uploads). */
    gate?: Promise<void>;
    /** Holds the answer of every upload request until released. */
    requestGate?: Promise<void>;
    /** Answers a withdrawal of consent, when it likes. */
    withdraw?: () => Promise<ApiResult<unknown>>;
    session?: CaptureDeps['session'];
  } = {},
) {
  const calls: Call[] = [];
  const reports: ClientReport[] = [];
  const urls: string[] = [];
  let clock = 1_000_000;
  let online = true;
  let requests = 0;
  let confirms = 0;
  let puts = 0;
  const asset = (id: string, over = {}) => ({
    asset_id: id,
    content_type: 'video/webm',
    size_bytes: 4,
    processing_status: 'UPLOADED',
    verified: true,
    ...over,
  });
  const answer = {
    call: (operation: string, input: Record<string, unknown>) => {
      calls.push({
        operation,
        key: input.idempotencyKey as string | undefined,
        params: input.params as Call['params'],
        body: input.body as Call['body'],
      });
      if (operation === 'requestMediaUpload') {
        const refused = script.request?.(requests);
        if (refused !== undefined) return Promise.resolve(refused);
        requests += 1;
        return Promise.resolve(
          good({
            asset_id: `asset-${String(requests)}`,
            upload_url: `https://storage.example.test/${SECRET}-${String(requests)}?X-Signature=${SECRET}`,
            method: 'PUT',
            expires_at: new Date(clock - (script.serverBehindMs ?? 0) + 900_000).toISOString(),
            required_headers: {
              'content-type': 'video/webm',
              'content-length': '4',
              'if-none-match': '*',
            },
          }),
        );
      }
      if (operation === 'confirmMediaUpload') {
        const mode = script.confirm?.(confirms) ?? 'ok';
        confirms += 1;
        if (typeof mode === 'object') return Promise.resolve(mode);
        const id = String(input.params && (input.params as Record<string, string>).assetId);
        if (mode === 'not_uploaded') {
          return Promise.resolve(fail(apiFailure(409, 'DIAGNOSIS_MEDIA_NOT_UPLOADED')));
        }
        if (mode === 'not_editable') {
          return Promise.resolve(fail(apiFailure(409, 'DIAGNOSIS_CASE_NOT_EDITABLE')));
        }
        if (mode === 'unreadable') {
          return Promise.resolve(
            fail({
              kind: 'malformed',
              status: 200,
              correlationId: apiFailure(0, '').correlationId,
            }),
          );
        }
        if (mode === 'conflict') return Promise.resolve(fail(apiFailure(409, 'VERSION_CONFLICT')));
        if (mode === 'unavailable')
          return Promise.resolve(fail(apiFailure(503, 'DATABASE_UNAVAILABLE')));
        if (mode === 'mismatch') {
          return Promise.resolve(
            good(
              asset(id, {
                processing_status: 'REJECTED',
                verified: false,
                rejection: 'DIAGNOSIS_MEDIA_MISMATCH',
              }),
            ),
          );
        }
        return Promise.resolve(good(asset(id)));
      }
      if (operation === 'abandonMediaUpload') {
        return Promise.resolve(
          script.abandon?.() ??
            good(asset('x', { processing_status: 'REJECTED', verified: false })),
        );
      }
      if (operation === 'submitDiagnosticCase') {
        return Promise.resolve(
          good({
            diagnostic_case_id: CASE,
            status: 'SUBMITTED',
            version: 9,
            status_url: '/s',
            safety_check: { outcome: 'review', allows_result: false, reason_codes: [] },
          }),
        );
      }
      if (operation === 'withdrawConsent' && script.withdraw !== undefined) {
        return script.withdraw();
      }
      return Promise.resolve(good({}));
    },
  };
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      const result = answer.call(operation, input);
      return operation === 'requestMediaUpload' && script.requestGate !== undefined
        ? script.requestGate.then(() => result)
        : result;
    },
  };
  const signals: (AbortSignal | undefined)[] = [];
  const transport: Transport = async (request) => {
    urls.push(request.url);
    signals.push(request.signal);
    if (script.gate !== undefined) await script.gate;
    if (request.signal?.aborted === true) throw new Error('aborted');
    const outcome = script.puts?.(puts) ?? 200;
    puts += 1;
    if (outcome === 'throw') throw new Error(`failed ${request.url}`);
    return { status: outcome };
  };
  const deps: CaptureDeps = {
    api: api as never,
    session: script.session ?? createSessionController({ provider: scriptedProvider() }),
    reporter: createReporter((report) => reports.push(report)),
    transport,
    now: () => clock,
    online: () => online,
    sleep: () => Promise.resolve(),
  };
  return {
    flow: createCaptureFlow(deps, () => '/diagnose/capture'),
    calls,
    reports,
    urls,
    signals,
    ops: () => calls.map((call) => call.operation),
    advance: (ms: number) => {
      clock += ms;
    },
    setOnline: (value: boolean) => {
      online = value;
    },
  };
}

describe('a media consent', () => {
  it('is recorded with the capture wording the person read; new wording is a new request', async () => {
    const { flow, calls } = setup();
    await flow.grantConsent('media_capture', { wording_set_id: 'capture-set', version: 2 });
    await flow.grantConsent('audio_narration', { wording_set_id: 'capture-set', version: 2 });
    await flow.grantConsent('media_capture', { wording_set_id: 'capture-set', version: 3 });
    expect(calls.map((c) => [c.operation, c.params?.consentType, c.body])).toEqual([
      ['grantConsent', 'media_capture', { policy_or_terms_version: 'capture-set/2' }],
      ['grantConsent', 'audio_narration', { policy_or_terms_version: 'capture-set/2' }],
      ['grantConsent', 'media_capture', { policy_or_terms_version: 'capture-set/3' }],
    ]);
    expect(new Set(calls.map((c) => c.key)).size).toBe(3);
  });
});

describe('the upload of one file (AC-04, AC-05, AC-06)', () => {
  it('requests a link, sends the file to storage, confirms, and only then is UPLOADED', async () => {
    const t = setup();
    const states: string[] = [];
    const upload = t.flow.createUpload(CASE, FILE, { onState: (s) => states.push(s) });
    const result = await upload.run();
    expect(result.ok).toBe(true);
    expect(t.ops()).toEqual(['requestMediaUpload', 'confirmMediaUpload']);
    expect(t.urls).toHaveLength(1);
    expect(states).toEqual(['VALIDATING', 'UPLOAD_AUTHORIZED', 'UPLOADING', 'UPLOADED']);
    expect(t.calls[0]?.body).toEqual({
      content_type: 'video/webm',
      size_bytes: 4,
      purpose: 'diagnostic_original',
    });
    // one key per call
    const keys = t.calls.map((call) => call.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('an interrupted send retries on the same link and the evidence holds one asset (AC-05)', async () => {
    const t = setup({ puts: (i) => (i === 0 ? 'throw' : 200) });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result.ok).toBe(true);
    expect(t.ops().filter((op) => op === 'requestMediaUpload')).toHaveLength(1);
    expect(t.ops()).not.toContain('abandonMediaUpload');
    expect(new Set(t.urls).size).toBe(1);
    expect(t.urls).toHaveLength(2);
  });

  it('offline mid-upload stops with a resumable failure, and resuming reuses the link without a second asset', async () => {
    const t = setup({ puts: (i) => (i === 0 ? 'throw' : 200) });
    t.setOnline(false);
    const upload = t.flow.createUpload(CASE, FILE);
    expect(await upload.run()).toEqual({ ok: false, reason: 'offline', retryable: true });
    expect(upload.state).toBe('FAILED');
    t.setOnline(true);
    const resumed = await upload.run();
    expect(resumed.ok).toBe(true);
    expect(t.ops().filter((op) => op === 'requestMediaUpload')).toHaveLength(1);
    expect(new Set(t.urls).size).toBe(1);
  });

  it('a stored object is confirmed on resume, not sent again (the confirm was what failed)', async () => {
    const t = setup({ confirm: (i) => (i < 3 ? 'unavailable' : 'ok') });
    const upload = t.flow.createUpload(CASE, FILE);
    const first = await upload.run();
    expect(first.ok).toBe(false);
    expect(t.urls).toHaveLength(1);
    const second = await upload.run();
    expect(second.ok).toBe(true);
    expect(t.urls).toHaveLength(1);
    expect(t.ops().filter((op) => op === 'confirmMediaUpload')).toHaveLength(4);
  });

  it('never reuses an expired link: the old asset is abandoned and a new link is requested', async () => {
    const t = setup({ puts: (i) => (i === 0 ? 'throw' : 200) });
    t.setOnline(false);
    const upload = t.flow.createUpload(CASE, FILE);
    await upload.run();
    t.setOnline(true);
    t.advance(901_000);
    const result = await upload.run();
    expect(result.ok).toBe(true);
    expect(t.ops()).toEqual([
      'requestMediaUpload',
      'abandonMediaUpload',
      'requestMediaUpload',
      'confirmMediaUpload',
    ]);
    expect(t.urls).toHaveLength(2);
    expect(t.urls[0]).not.toBe(t.urls[1]);
    expect(
      t.calls.filter((c) => c.operation === 'requestMediaUpload').map((c) => c.key),
    ).toHaveLength(2);
    const [first, second] = t.calls.filter((c) => c.operation === 'requestMediaUpload');
    expect(first?.key).not.toBe(second?.key);
    expect(t.calls[1]?.params?.assetId).toBe('asset-1');
  });

  it('a link that failed twice is replaced, so an expired link hidden by the browser is not retried forever', async () => {
    const t = setup({ puts: (i) => (i < 2 ? 'throw' : 200) });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result.ok).toBe(true);
    expect(t.ops().filter((op) => op === 'requestMediaUpload')).toHaveLength(2);
    expect(t.ops()).toContain('abandonMediaUpload');
    expect(t.urls[2]).not.toBe(t.urls[0]);
  });

  it('412 means an earlier attempt landed: it goes to the confirmation', async () => {
    const t = setup({ puts: () => 412 });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result.ok).toBe(true);
    expect(t.ops()).toEqual(['requestMediaUpload', 'confirmMediaUpload']);
  });

  it('a mismatch is retried as a new asset and is never shown as received (AC-06)', async () => {
    const t = setup({ confirm: (i) => (i === 0 ? 'mismatch' : 'ok') });
    const states: string[] = [];
    const upload = t.flow.createUpload(CASE, FILE, { onState: (s) => states.push(s) });
    const result = await upload.run();
    expect(result.ok).toBe(true);
    expect(t.ops().filter((op) => op === 'requestMediaUpload')).toHaveLength(2);
    // UPLOADED is reached once, after the second confirmation, not after the mismatch
    expect(states.filter((s) => s === 'UPLOADED')).toHaveLength(1);
    expect(states.lastIndexOf('FAILED')).toBeLessThan(states.indexOf('UPLOADED'));
  });

  it('a mismatch that repeats ends as a failure that is not received', async () => {
    const t = setup({ confirm: () => 'mismatch' });
    const upload = t.flow.createUpload(CASE, FILE);
    const result = await upload.run();
    expect(result).toMatchObject({ ok: false, reason: 'mismatch', retryable: false });
    expect(upload.state).toBe('FAILED');
  });

  it('a missing object at the confirmation is sent again', async () => {
    const t = setup({ confirm: (i) => (i === 0 ? 'not_uploaded' : 'ok') });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result.ok).toBe(true);
    expect(t.urls).toHaveLength(2);
  });

  it('never loops: a store that always fails ends after the attempt limit, then again at once', async () => {
    const t = setup({ puts: () => 'throw' });
    const upload = t.flow.createUpload(CASE, FILE);
    expect(await upload.run()).toMatchObject({ ok: false, reason: 'storage', retryable: false });
    const puts = t.urls.length;
    expect(puts).toBe(4);
    expect(await upload.run()).toMatchObject({ ok: false, reason: 'attempts_exhausted' });
    expect(t.urls).toHaveLength(puts);
  });

  it('server refusals map to closed reasons and nothing is sent', async () => {
    const reasons: Record<string, string> = {
      DIAGNOSIS_MEDIA_CONSENT_REQUIRED: 'consent_required',
      DIAGNOSIS_SAFETY_CHECK_DENIED: 'safety_denied',
      DIAGNOSIS_MEDIA_LIMIT_EXCEEDED: 'limit',
      DIAGNOSIS_MEDIA_LIMITS_NOT_SET: 'limit',
      DIAGNOSIS_CASE_NOT_EDITABLE: 'not_editable',
      DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE: 'unavailable',
    };
    for (const [code, reason] of Object.entries(reasons)) {
      const t = setup({ request: () => fail(apiFailure(422, code)) });
      const result = await t.flow.createUpload(CASE, FILE).run();
      expect(result, code).toMatchObject({ ok: false, reason });
      expect(t.urls, code).toHaveLength(0);
    }
  });

  it('B-17: a refused limit says which one it was, so that nobody removes another file for nothing', () => {
    const reasonFor = (details: Record<string, unknown>) =>
      reasonOf({
        ok: false,
        state: 'failed',
        failure: { ...apiFailure(422, 'DIAGNOSIS_MEDIA_LIMIT_EXCEEDED'), details },
      } as never).reason;
    expect(reasonFor({ limit: 'SIZE' })).toBe('too_large');
    expect(reasonFor({ limit: 'TYPE' })).toBe('type_refused');
    for (const limit of ['COUNT', 'VIDEO_TOTAL', undefined, 'another']) {
      expect(reasonFor({ limit }), limit).toBe('limit');
    }
  });

  it('a confirmation whose answer cannot be read is not confirmed; trying again uses its key and sends no file', async () => {
    const t = setup({ confirm: (i) => (i === 0 ? 'unreadable' : 'ok') });
    const upload = t.flow.createUpload(CASE, FILE);
    expect(await upload.run()).toEqual({ ok: false, reason: 'unconfirmed', retryable: true });
    expect((await upload.run()).ok).toBe(true);
    const confirms = t.calls.filter((c) => c.operation === 'confirmMediaUpload');
    expect(confirms).toHaveLength(2);
    expect(new Set(confirms.map((c) => c.key)).size).toBe(1);
    expect(t.calls.filter((c) => c.operation === 'requestMediaUpload')).toHaveLength(1);
    expect(t.urls).toHaveLength(1);
  });

  const LOST = { kind: 'timeout', correlationId: 'ref-1' } as const;

  it('without a clear answer to the confirmation, a file that was sent is not confirmed', async () => {
    for (const failure of [
      LOST,
      { kind: 'network', correlationId: 'ref-1' } as const,
      apiFailure(500, 'SOMETHING_NEW'),
      apiFailure(503, 'DATABASE_UNAVAILABLE'),
    ]) {
      const t = setup({ confirm: () => fail(failure) });
      expect(await t.flow.createUpload(CASE, FILE).run()).toEqual({
        ok: false,
        reason: 'unconfirmed',
        retryable: true,
      });
    }
  });

  it('only an unknown outcome is "not confirmed": a refusal, or a file never sent, is not', async () => {
    const refused = setup({ confirm: () => fail(apiFailure(418, 'SOMETHING_NEW')) });
    expect(await refused.flow.createUpload(CASE, FILE).run()).toMatchObject({
      reason: 'unexpected',
      retryable: false,
    });
    const store = setup({ confirm: () => fail(apiFailure(503, 'DIAGNOSIS_STORAGE_UNAVAILABLE')) });
    expect(await store.flow.createUpload(CASE, FILE).run()).toMatchObject({
      reason: 'unavailable',
    });
    // no link, so the file never left the device: it can be tried again
    for (const failure of [LOST, apiFailure(500, 'SOMETHING_NEW')]) {
      const t = setup({ request: () => fail(failure) });
      expect(await t.flow.createUpload(CASE, FILE).run()).toEqual({
        ok: false,
        reason: 'unavailable',
        retryable: true,
      });
      expect(t.urls).toHaveLength(0);
    }
  });

  it('a file that may be held stays not confirmed when the next try is only turned away', async () => {
    const t = setup({
      confirm: (i) => (i < 3 ? fail(LOST) : i < 6 ? fail(apiFailure(429, 'RATE_LIMITED')) : 'ok'),
    });
    const upload = t.flow.createUpload(CASE, FILE);
    expect(await upload.run()).toMatchObject({ reason: 'unconfirmed' });
    expect(await upload.run()).toMatchObject({ reason: 'unconfirmed', retryable: true });
    expect((await upload.run()).ok).toBe(true);
    expect(t.urls).toHaveLength(1);
    const confirms = t.calls.filter((c) => c.operation === 'confirmMediaUpload');
    expect(new Set(confirms.map((c) => c.key)).size).toBe(1);
  });

  it('a removed file whose link request had no answer: asked again with its key, and its slot is freed', async () => {
    let lost = true;
    const t = setup({ request: () => (lost ? fail(LOST) : undefined) });
    const upload = t.flow.createUpload(CASE, FILE);
    await upload.run();
    // removed while there is still no answer: nothing is known to be free yet
    upload.cancel();
    await upload.discard();
    expect(t.ops()).not.toContain('abandonMediaUpload');
    lost = false;
    await t.flow.freeLeftovers(CASE);
    const requests = t.calls.filter((c) => c.operation === 'requestMediaUpload');
    expect(new Set(requests.map((c) => c.key)).size).toBe(1);
    expect(t.calls.at(-1)).toMatchObject({
      operation: 'abandonMediaUpload',
      params: { assetId: 'asset-1' },
    });
    expect(t.urls).toHaveLength(0);
    const before = t.calls.length;
    await t.flow.freeLeftovers(CASE);
    expect(t.calls).toHaveLength(before);
  });

  it('a removed file is freed again when the first try was lost or met a moved case; a held one is left', async () => {
    for (const [failure, again] of [
      [LOST, true],
      [apiFailure(409, 'VERSION_CONFLICT'), true],
      [apiFailure(409, 'DIAGNOSIS_MEDIA_VERIFIED'), false],
    ] as const) {
      let refused = true;
      const t = setup({
        confirm: () => 'unreadable',
        abandon: () => (refused ? fail(failure) : undefined),
      });
      const upload = t.flow.createUpload(CASE, FILE);
      await upload.run();
      upload.cancel();
      await upload.discard();
      refused = false;
      const before = t.calls.length;
      await t.flow.freeLeftovers(CASE);
      expect(t.calls).toHaveLength(before + (again ? 1 : 0));
      expect(t.urls).toHaveLength(1);
    }
  });

  it('a retried request after a lost answer reuses its key; a new link gets a new key', async () => {
    let first = true;
    const t = setup({
      request: () => {
        if (first) {
          first = false;
          return fail({ kind: 'network', correlationId: '55555555-5555-4555-8555-555555555555' });
        }
        return undefined;
      },
    });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result.ok).toBe(true);
    const requests = t.calls.filter((c) => c.operation === 'requestMediaUpload');
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(new Set(requests.map((c) => c.key)).size).toBe(1);
  });
});

describe('a try without an answer is remembered when a later try is only turned away', () => {
  const LOST = { kind: 'timeout', correlationId: 'ref-1' } as const;
  const TURNED_AWAY = [
    ['a 429 with a long wait', { ...apiFailure(429, 'RATE_LIMITED'), retryAfterMs: 60_000 }],
    ['a 401', apiFailure(401, 'AUTH_CREDENTIAL_INVALID')],
    ['a 403', apiFailure(403, 'AUTH_FORBIDDEN')],
  ] as const;

  it.each(TURNED_AWAY)(
    'the link request: no answer, then %s; the removed file still frees its place',
    async (_name, refusal) => {
      let asked = 0;
      const t = setup({
        request: () => {
          asked += 1;
          return asked === 1 ? fail(LOST) : asked === 2 ? fail(refusal) : undefined;
        },
      });
      const upload = t.flow.createUpload(CASE, FILE);
      expect((await upload.run()).ok).toBe(false);
      expect(asked).toBe(2);
      expect(upload.placeUnknown).toBe(true);
      upload.cancel();
      await upload.discard();
      expect(t.calls.at(-1)).toMatchObject({
        operation: 'abandonMediaUpload',
        params: { assetId: 'asset-1' },
      });
      expect(upload.placeUnknown).toBe(false);
      const requests = t.calls.filter((c) => c.operation === 'requestMediaUpload');
      expect(new Set(requests.map((c) => c.key)).size).toBe(1);
    },
  );

  it.each([
    ['a 429 with a long wait', TURNED_AWAY[0][1], 'unconfirmed'],
    // the ended session is said first: signing in is what helps
    ['a 401', TURNED_AWAY[1][1], 'session'],
    ['a 403', TURNED_AWAY[2][1], 'unconfirmed'],
  ] as const)(
    'the confirmation: no answer, then %s; the file may be held',
    async (_name, refusal, reason) => {
      const t = setup({
        confirm: (i) => (i === 0 ? fail(LOST) : i === 1 ? fail(refusal) : fail(TURNED_AWAY[0][1])),
      });
      const upload = t.flow.createUpload(CASE, FILE);
      expect(await upload.run()).toEqual({ ok: false, reason, retryable: true });
      expect(t.ops().filter((op) => op === 'confirmMediaUpload')).toHaveLength(2);
      // a next try that is only turned away does not change it
      expect(await upload.run()).toMatchObject({ reason: 'unconfirmed' });
      expect(t.urls).toHaveLength(1);
    },
  );

  it('a refusal of the command itself settles it: nothing is held and nothing is asked again', async () => {
    let asked = 0;
    const refused = fail(apiFailure(409, 'DIAGNOSIS_CASE_NOT_EDITABLE'));
    const link = setup({ request: () => (asked++ === 0 ? fail(LOST) : refused) });
    const upload = link.flow.createUpload(CASE, FILE);
    expect(await upload.run()).toMatchObject({ reason: 'not_editable' });
    expect(upload.placeUnknown).toBe(false);
    const before = link.calls.length;
    await upload.discard();
    expect(link.calls).toHaveLength(before);

    const sent = setup({ confirm: (i) => (i === 0 ? fail(LOST) : refused) });
    expect(await sent.flow.createUpload(CASE, FILE).run()).toMatchObject({
      reason: 'not_editable',
      retryable: false,
    });
  });

  it('being turned away alone proves nothing is held: it is not "not confirmed"', async () => {
    const t = setup({ confirm: () => fail(TURNED_AWAY[0][1]) });
    expect(await t.flow.createUpload(CASE, FILE).run()).toMatchObject({ reason: 'unavailable' });
  });
});

describe('a consent changed more than once on one page', () => {
  const LOST = { kind: 'timeout', correlationId: 'ref-1' } as const;
  const WORDING = { wording_set_id: 'capture-set', version: 2 };

  /** A server that keeps the consent, and answers a key it knows with the stored answer. */
  function consentServer() {
    const stored = new Set<string>();
    const server = { status: 'NONE', ran: [] as string[], loseAnswers: false };
    const api = {
      call: (operation: string, input: { idempotencyKey?: string }) => {
        const key = input.idempotencyKey ?? '';
        if (!stored.has(key)) {
          stored.add(key);
          server.ran.push(operation);
          server.status = operation === 'grantConsent' ? 'GRANTED' : 'WITHDRAWN';
        }
        return Promise.resolve(server.loseAnswers ? fail(LOST) : good({}));
      },
    };
    const flow = createCaptureFlow(
      {
        api: api as never,
        session: createSessionController({ provider: scriptedProvider() }),
        reporter: createReporter(() => undefined),
        transport: () => Promise.resolve({ status: 200 }),
        sleep: () => Promise.resolve(),
      },
      () => '/diagnose/capture',
    );
    return { server, flow };
  }

  it('withdrawn without an answer, given again, withdrawn again: the last withdrawal is carried out', async () => {
    const { server, flow } = consentServer();
    await flow.grantConsent('media_capture', WORDING);
    server.loseAnswers = true;
    expect((await flow.withdrawConsent('media_capture')).ok).toBe(false);
    // the tries of one press are one request
    expect(server.ran).toEqual(['grantConsent', 'withdrawConsent']);
    server.loseAnswers = false;
    await flow.grantConsent('media_capture', WORDING);
    expect((await flow.withdrawConsent('media_capture')).ok).toBe(true);
    expect(server.status).toBe('WITHDRAWN');
  });

  it('given without an answer, withdrawn, given again: the last consent is recorded', async () => {
    const { server, flow } = consentServer();
    server.loseAnswers = true;
    await flow.grantConsent('media_capture', WORDING);
    server.loseAnswers = false;
    await flow.withdrawConsent('media_capture');
    expect((await flow.grantConsent('media_capture', WORDING)).ok).toBe(true);
    expect(server.status).toBe('GRANTED');
  });

  it('given again on another page after a withdrawal without an answer: withdrawing again is carried out', async () => {
    const { server, flow } = consentServer();
    server.loseAnswers = true;
    await flow.withdrawConsent('media_capture');
    server.status = 'GRANTED';
    server.loseAnswers = false;
    await flow.withdrawConsent('media_capture');
    expect(server.status).toBe('WITHDRAWN');
  });
});

describe('freeing what removed files hold', () => {
  const LOST = { kind: 'timeout', correlationId: 'ref-1' } as const;
  const DENIED = apiFailure(409, 'DIAGNOSIS_SAFETY_CHECK_DENIED');

  /** A removed file whose link answer was lost, still to be freed; `answer` is what comes next. */
  async function lostPlace(script: Parameters<typeof setup>[0] = {}) {
    const next: { answer: ApiFailure | undefined } = { answer: LOST };
    const t = setup({
      ...script,
      request: () => (next.answer === undefined ? undefined : fail(next.answer)),
    });
    const upload = t.flow.createUpload(CASE, FILE);
    await upload.run();
    upload.cancel();
    await upload.discard();
    return { t, next };
  }

  it('a safety stop met on the way is answered once, and the place is settled', async () => {
    const { t, next } = await lostPlace();
    next.answer = DENIED;
    expect(await t.flow.freeLeftovers(CASE)).toBe('safety_denied');
    const before = t.calls.length;
    expect(await t.flow.freeLeftovers(CASE)).toBeUndefined();
    expect(t.calls).toHaveLength(before);
  });

  it('the removal itself answers the stop', async () => {
    let asked = 0;
    const t = setup({ request: () => fail(asked++ < 3 ? LOST : DENIED) });
    const upload = t.flow.createUpload(CASE, FILE);
    await upload.run();
    upload.cancel();
    expect(await upload.discard()).toBe('safety_denied');
  });

  it('an upload that meets the stop while freeing ends with it, and asks for no link of its own', async () => {
    const { t, next } = await lostPlace();
    next.answer = DENIED;
    const before = t.ops().length;
    const second = t.flow.createUpload(CASE, { ...FILE, localId: 'f2' });
    expect(await second.run()).toEqual({ ok: false, reason: 'safety_denied', retryable: false });
    expect(t.ops().slice(before)).toEqual(['requestMediaUpload']);
  });

  it('a file removed during that wait asks for no link either', async () => {
    const removed: { cancel: () => void } = { cancel: () => undefined };
    const { t, next } = await lostPlace({
      abandon: () => {
        removed.cancel();
        return undefined;
      },
    });
    next.answer = undefined;
    const before = t.ops().length;
    const second = t.flow.createUpload(CASE, { ...FILE, localId: 'f2' });
    removed.cancel = () => {
      second.cancel();
    };
    expect(await second.run()).toMatchObject({ reason: 'cancelled' });
    expect(t.ops().slice(before)).toEqual(['requestMediaUpload', 'abandonMediaUpload']);
  });

  it('nothing is sent once the person may have changed, and nothing is taken as freed', async () => {
    let current = true;
    const bound = {
      current: () => current,
      withRenewal: (work: () => Promise<unknown>) => work(),
    };
    const session = { ...bound, bind: () => bound } as unknown as CaptureDeps['session'];
    // the name of the place is known; freeing it met a moved case and is to be asked again
    let moved = true;
    const t = setup({
      session,
      confirm: () => 'unreadable',
      abandon: () => (moved ? fail(apiFailure(409, 'VERSION_CONFLICT')) : undefined),
    });
    const upload = t.flow.createUpload(CASE, FILE);
    await upload.run();
    upload.cancel();
    await upload.discard();
    moved = false;
    current = false;
    const before = t.calls.length;
    await t.flow.freeLeftovers(CASE);
    expect(t.calls).toHaveLength(before);
    // the place is still known to be unfinished
    current = true;
    await t.flow.freeLeftovers(CASE);
    expect(t.ops().slice(before)).toEqual(['abandonMediaUpload']);
  });

  it('a withdrawal waits for no freeing, and no place is asked for until it has its answer', async () => {
    let answered: (answer: ApiResult<unknown>) => void = () => undefined;
    const { t, next } = await lostPlace({
      withdraw: () =>
        new Promise((resolve) => {
          answered = resolve;
        }),
    });
    const before = t.ops().length;
    const withdrawal = t.flow.withdrawConsent('media_capture');
    const freed = t.flow.freeLeftovers(CASE);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.ops().slice(before)).toEqual(['withdrawConsent']);
    // after it, the server refuses the replay: nothing was made, nothing is left
    next.answer = apiFailure(409, 'DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
    answered(good({}));
    expect((await withdrawal).ok).toBe(true);
    await freed;
    expect(t.ops().slice(before)).toEqual(['withdrawConsent', 'requestMediaUpload']);
    await t.flow.freeLeftovers(CASE);
    expect(t.ops().slice(before)).toHaveLength(2);
  });

  it('a place whose name is known is freed without waiting for a link request', async () => {
    let answered: (answer: ApiResult<unknown>) => void = () => undefined;
    let known = false;
    const t = setup({
      request: () => (known ? undefined : fail(LOST)),
      confirm: () => 'unreadable',
      withdraw: () =>
        new Promise((resolve) => {
          answered = resolve;
        }),
    });
    const first = t.flow.createUpload(CASE, FILE);
    await first.run();
    known = true;
    const second = t.flow.createUpload(CASE, { ...FILE, localId: 'f2' });
    await second.run();
    const before = t.ops().length;
    const withdrawal = t.flow.withdrawConsent('media_capture');
    // the one that needs a link request comes first, and its request waits for the withdrawal
    first.cancel();
    const one = first.discard();
    await new Promise((resolve) => setTimeout(resolve, 5));
    second.cancel();
    const two = second.discard();
    await vi.waitFor(() => {
      expect(t.ops().slice(before)).toEqual(['withdrawConsent', 'abandonMediaUpload']);
    });
    answered(good({}));
    await Promise.all([withdrawal, one, two]);
    expect(t.ops().slice(before + 2)).toEqual(['requestMediaUpload', 'abandonMediaUpload']);
  });

  it('freeing without an answer, then turned away: the place is still to be freed', async () => {
    let tries = 0;
    const t = setup({
      confirm: () => 'unreadable',
      abandon: () => {
        tries += 1;
        return tries === 1
          ? fail(LOST)
          : tries === 2
            ? fail(apiFailure(403, 'AUTH_FORBIDDEN'))
            : undefined;
      },
    });
    const upload = t.flow.createUpload(CASE, FILE);
    await upload.run();
    upload.cancel();
    await upload.discard();
    expect(tries).toBe(2);
    await t.flow.freeLeftovers(CASE);
    expect(tries).toBe(3);
    await t.flow.freeLeftovers(CASE);
    expect(tries).toBe(3);
  });

  it('a file cancelled between two tries of its confirmation is not confirmed again, and is freed', async () => {
    const removed: { cancel: () => void } = { cancel: () => undefined };
    const t = setup({
      confirm: () => {
        removed.cancel();
        return fail(LOST);
      },
    });
    const upload = t.flow.createUpload(CASE, FILE);
    removed.cancel = () => {
      upload.cancel();
    };
    expect(await upload.run()).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(t.ops()).toEqual(['requestMediaUpload', 'confirmMediaUpload', 'abandonMediaUpload']);
  });

  it('a removed file whose place has no known name is counted until it is settled', async () => {
    const { t, next } = await lostPlace();
    expect(t.flow.unnamedLeftovers(CASE)).toBe(1);
    next.answer = undefined;
    await t.flow.freeLeftovers(CASE);
    expect(t.flow.unnamedLeftovers(CASE)).toBe(0);
  });

  it('a withdrawal that fails does not keep the places from being freed afterwards', async () => {
    const { t, next } = await lostPlace({
      withdraw: () => Promise.resolve(fail(apiFailure(403, 'AUTH_FORBIDDEN'))),
    });
    next.answer = undefined;
    const withdrawal = t.flow.withdrawConsent('media_capture');
    await t.flow.freeLeftovers(CASE);
    expect((await withdrawal).ok).toBe(false);
    expect(t.ops().slice(-3)).toEqual([
      'withdrawConsent',
      'requestMediaUpload',
      'abandonMediaUpload',
    ]);
  });

  it('a person change while a link request waits for the withdrawal: it is not sent', async () => {
    let current = true;
    let answered: (answer: ApiResult<unknown>) => void = () => undefined;
    const bound = {
      current: () => current,
      withRenewal: (work: () => Promise<unknown>) => work(),
    };
    const session = { ...bound, bind: () => bound } as unknown as CaptureDeps['session'];
    const { t } = await lostPlace({
      session,
      withdraw: () =>
        new Promise((resolve) => {
          answered = resolve;
        }),
    });
    const before = t.ops().length;
    const withdrawal = t.flow.withdrawConsent('media_capture');
    const freed = t.flow.freeLeftovers(CASE);
    await new Promise((resolve) => setTimeout(resolve, 20));
    current = false;
    answered(good({}));
    await Promise.all([withdrawal, freed]);
    expect(t.ops().slice(before)).toEqual(['withdrawConsent']);
  });
});

describe('submit is the last step and is sent once per intent (the Scope correction)', () => {
  it('submits at the version given and reuses the key on an unchanged retry', async () => {
    const t = setup();
    await t.flow.submit(CASE, 7);
    await t.flow.submit(CASE, 7);
    const submits = t.calls.filter((c) => c.operation === 'submitDiagnosticCase');
    expect(submits.map((c) => c.body)).toEqual([{ expected_version: 7 }, { expected_version: 7 }]);
    // the first succeeded, so its intent is dropped: a second press is a new call, which the screen
    // forbids (canSubmit); a retry after a failure is the case that reuses the key (see commands)
    expect(submits).toHaveLength(2);
  });

  it('a failed submit retried unchanged carries the same Idempotency-Key', async () => {
    let n = 0;
    const calls: (string | undefined)[] = [];
    const api = {
      call: (operation: string, input: { idempotencyKey?: string }) => {
        if (operation === 'submitDiagnosticCase') {
          calls.push(input.idempotencyKey);
          n += 1;
          return Promise.resolve(
            n === 1
              ? fail(apiFailure(422, 'DIAGNOSIS_MEDIA_UNVERIFIED'))
              : good({
                  diagnostic_case_id: CASE,
                  status: 'SUBMITTED',
                  version: 8,
                  status_url: '/s',
                  safety_check: { outcome: 'allow', allows_result: true, reason_codes: [] },
                }),
          );
        }
        return Promise.resolve(good({}));
      },
    };
    const flow = createCaptureFlow(
      {
        api: api as never,
        session: createSessionController({ provider: scriptedProvider() }),
        reporter: createReporter(() => undefined),
        transport: () => Promise.resolve({ status: 200 }),
      },
      () => '/x',
    );
    expect((await flow.submit(CASE, 7)).ok).toBe(false);
    expect((await flow.submit(CASE, 7)).ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(calls[1]);
  });
});

describe('what leaves the flow (AC-07)', () => {
  it('reports carry names and closed reasons only: no link, no signature, no key, no file name', async () => {
    const t = setup({ puts: (i) => (i === 0 ? 'throw' : 200) });
    await t.flow.createUpload(CASE, FILE).run();
    await t.flow.submit(CASE, 7);
    expect(t.reports.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        'upload_started',
        'upload_retried',
        'upload_confirmed',
        'capture_submitted',
      ]),
    );
    const text = JSON.stringify(t.reports);
    for (const forbidden of [SECRET, 'storage.example.test', 'asset-1', 'X-Signature', CASE]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it('positive control: the real reporter drops a report that carries the link', () => {
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    reporter.report({
      kind: 'funnel',
      name: 'upload_failed',
      route: '/diagnose/capture',
      state: `https://storage.example.test/obj?X-Signature=${SECRET}`,
    });
    reporter.report({ kind: 'funnel', name: 'upload_failed', route: '/r', uploadUrl: 'x' });
    expect(seen).toEqual([]);
  });

  it('logs nothing: the flow writes to no console', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const t = setup({ puts: () => 'throw' });
    await t.flow.createUpload(CASE, FILE).run();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('uploads of one case run one at a time (FIX-HO-005 M-1)', () => {
  const SECOND = { localId: 'f2', blob: BLOB, contentType: 'video/webm' };

  it('two files started together never overlap: the second asks for its link after the first is confirmed', async () => {
    const t = setup();
    const a = t.flow.createUpload(CASE, FILE);
    const b = t.flow.createUpload(CASE, SECOND);
    const [one, two] = await Promise.all([a.run(), b.run()]);
    expect(one.ok && two.ok).toBe(true);
    expect(t.ops()).toEqual([
      'requestMediaUpload',
      'confirmMediaUpload',
      'requestMediaUpload',
      'confirmMediaUpload',
    ]);
  });

  it('a version conflict on a request or a confirmation is a re-read and a new try with a new key', async () => {
    let asks = 0;
    let confirms = 0;
    const t = setup({
      request: () => (asks++ === 0 ? fail(apiFailure(409, 'VERSION_CONFLICT')) : undefined),
      confirm: () => (confirms++ === 0 ? 'conflict' : 'ok'),
    });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result.ok).toBe(true);
    const requests = t.calls.filter((c) => c.operation === 'requestMediaUpload');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.key).not.toBe(requests[1]?.key);
    const confirmsSent = t.calls.filter((c) => c.operation === 'confirmMediaUpload');
    expect(confirmsSent).toHaveLength(2);
    expect(confirmsSent[0]?.key).not.toBe(confirmsSent[1]?.key);
  });

  it('a conflict that never clears ends as a retryable failure, not a loop', async () => {
    const t = setup({ request: () => fail(apiFailure(409, 'VERSION_CONFLICT')) });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result).toEqual({ ok: false, reason: 'unavailable', retryable: true });
    expect(t.calls.length).toBeLessThanOrEqual(6);
  });

  it('a second press while a run is pending joins it: one send (m-7)', async () => {
    const t = setup();
    const upload = t.flow.createUpload(CASE, FILE);
    const [one, two] = await Promise.all([upload.run(), upload.run()]);
    expect(one).toBe(two);
    expect(t.urls).toHaveLength(1);
  });
});

describe('cancel stops an upload (FIX-HO-005 M-2)', () => {
  it('a send in progress is aborted, nothing is confirmed, and discard frees the asset', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const t = setup({ gate });
    const upload = t.flow.createUpload(CASE, FILE);
    const running = upload.run();
    await vi.waitFor(() => {
      expect(t.urls).toHaveLength(1);
    });
    upload.cancel();
    release();
    expect(await running).toEqual({ ok: false, reason: 'cancelled', retryable: false });
    expect(t.signals[0]?.aborted).toBe(true);
    expect(t.ops()).not.toContain('confirmMediaUpload');
    await upload.discard();
    expect(t.ops()).toContain('abandonMediaUpload');
  });

  it('a queued upload cancelled before it starts never asks for a link', async () => {
    const t = setup();
    const first = t.flow.createUpload(CASE, FILE);
    const second = t.flow.createUpload(CASE, {
      localId: 'f2',
      blob: BLOB,
      contentType: 'video/webm',
    });
    const running = [first.run(), second.run()];
    second.cancel();
    const [one, two] = await Promise.all(running);
    expect(one?.ok).toBe(true);
    expect(two).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(t.ops().filter((op) => op === 'requestMediaUpload')).toHaveLength(1);
  });
});

describe('links that end early are bounded (FIX-HO-005 M-3)', () => {
  it('a device clock ahead of the server fails the file after MAX_EXPIRIES links, not for ever', async () => {
    const t = setup({ serverBehindMs: 1_000_000 });
    const upload = t.flow.createUpload(CASE, FILE);
    expect(await upload.run()).toEqual({
      ok: false,
      reason: 'attempts_exhausted',
      retryable: false,
    });
    expect(t.ops().filter((op) => op === 'requestMediaUpload')).toHaveLength(MAX_EXPIRIES);
    expect(t.urls).toHaveLength(0);
    // every link was freed
    expect(t.ops().filter((op) => op === 'abandonMediaUpload')).toHaveLength(MAX_EXPIRIES);
  });
});

describe('a closed case is not a version conflict (FIX-HO-005 N-2)', () => {
  it('DIAGNOSIS_CASE_NOT_EDITABLE on a request is not retried and reads as a case that cannot take files', async () => {
    const t = setup({ request: () => fail(apiFailure(409, 'DIAGNOSIS_CASE_NOT_EDITABLE')) });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result).toEqual({ ok: false, reason: 'not_editable', retryable: false });
    expect(t.ops().filter((op) => op === 'requestMediaUpload')).toHaveLength(1);
  });

  it('DIAGNOSIS_CASE_NOT_EDITABLE on a confirmation is not retried either', async () => {
    const t = setup({ confirm: () => 'not_editable' });
    const result = await t.flow.createUpload(CASE, FILE).run();
    expect(result).toEqual({ ok: false, reason: 'not_editable', retryable: false });
    expect(t.ops().filter((op) => op === 'confirmMediaUpload')).toHaveLength(1);
  });
});

describe('cancel while the upload request is in flight (FIX-HO-005 N-3)', () => {
  it('frees the asset the late answer creates, sends nothing, and leaves nothing unverified', async () => {
    let release: () => void = () => undefined;
    const requestGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const t = setup({ requestGate });
    const upload = t.flow.createUpload(CASE, FILE);
    const running = upload.run();
    await vi.waitFor(() => {
      expect(t.ops()).toEqual(['requestMediaUpload']);
    });
    upload.cancel();
    release();
    expect(await running).toEqual({ ok: false, reason: 'cancelled', retryable: false });
    expect(t.urls).toHaveLength(0);
    expect(t.ops()).toEqual(['requestMediaUpload', 'abandonMediaUpload']);
    expect(t.calls[1]?.params?.assetId).toBe('asset-1');
    expect(upload.assetId).toBeUndefined();
  });

  it('frees what a lost answer may have made, and still says why the request was refused', async () => {
    let release: () => void = () => undefined;
    const requestGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // the runner asks three times; the replay that frees the slot is answered
    let asked = 0;
    const t = setup({
      requestGate,
      request: () => {
        asked += 1;
        return asked <= 3 ? fail({ kind: 'timeout', correlationId: 'ref-1' }) : undefined;
      },
    });
    const upload = t.flow.createUpload(CASE, FILE);
    const running = upload.run();
    await vi.waitFor(() => {
      expect(t.ops()).toEqual(['requestMediaUpload']);
    });
    upload.cancel();
    release();
    expect(await running).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(t.calls.at(-1)).toMatchObject({
      operation: 'abandonMediaUpload',
      params: { assetId: 'asset-1' },
    });
    const keys = t.calls.filter((c) => c.operation === 'requestMediaUpload').map((c) => c.key);
    expect(new Set(keys).size).toBe(1);
    expect(t.urls).toHaveLength(0);
  });

  it('a safety stop that answers it is still reported as the stop, and frees nothing', async () => {
    let release: () => void = () => undefined;
    const requestGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const t = setup({
      requestGate,
      request: () => fail(apiFailure(409, 'DIAGNOSIS_SAFETY_CHECK_DENIED')),
    });
    const upload = t.flow.createUpload(CASE, FILE);
    const running = upload.run();
    await vi.waitFor(() => {
      expect(t.ops()).toEqual(['requestMediaUpload']);
    });
    upload.cancel();
    release();
    expect(await running).toMatchObject({ ok: false, reason: 'safety_denied' });
    expect(t.ops()).toEqual(['requestMediaUpload']);
  });
});
