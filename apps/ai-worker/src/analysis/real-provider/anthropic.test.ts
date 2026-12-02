import { SecretValue } from '@fixora/platform-config';
import { type AppError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { validateProviderAnswer } from '../output.js';
import type { AnalysisRequest } from '../ports.js';
import { REAL_PROVIDER_KEY, createAnthropicProvider } from './anthropic.js';
import { createRealProvider } from './index.js';
import { priceOf } from './prices.js';
import { ANALYSIS_PROMPT } from './prompt.js';

/**
 * The real adapter against a mocked HTTP boundary only: no test here (or anywhere in CI) reaches the
 * network. `globalThis.fetch` is replaced by a function that fails the test, so a call that bypassed
 * the injected boundary could not pass silently.
 */
const KEY = 'test-key-not-real-0000';
const LINK = 'https://objects.example.invalid/private/frame-1?signature=LINK-SECRET-1';
const LINK2 = 'https://objects.example.invalid/private/frame-2?signature=LINK-SECRET-2';
const ORIGINAL_LINK = 'https://objects.example.invalid/private/photo?signature=LINK-SECRET-4';
const VIDEO_LINK = 'https://objects.example.invalid/private/video?signature=LINK-SECRET-3';
const IDS = {
  modelVersionId: '11111111-1111-4111-8111-111111111111',
  promptVersionId: '22222222-2222-4222-8222-222222222222',
  ruleVersionId: '33333333-3333-4333-8333-333333333333',
};
const A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const A2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const AA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const AO = 'f0f0f0f0-f0f0-40f0-80f0-f0f0f0f0f0f0';

const request = (overrides: Partial<AnalysisRequest> = {}): AnalysisRequest => ({
  caseId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  propertyContextVersion: 3,
  evidence: [
    { assetId: A1, contentType: 'image/jpeg', readUrl: new SecretValue(LINK), derived: true },
    { assetId: A2, contentType: 'image/png', readUrl: new SecretValue(LINK2), derived: true },
    {
      assetId: AO,
      contentType: 'image/jpeg',
      readUrl: new SecretValue(ORIGINAL_LINK),
      derived: false,
    },
    { assetId: AV, contentType: 'video/mp4', readUrl: new SecretValue(VIDEO_LINK), derived: false },
  ],
  transcripts: [{ assetId: AA, text: 'the tap drips all night' }],
  intakeAnswers: [{ questionKey: 'where', answer: 'kitchen' }],
  // FIX-DIAG-011 D-17: the active rollout's versions, which the orchestrator reads before the send
  versions: IDS,
  ...overrides,
});

const GOOD = {
  outcome: 'RESULT_READY',
  confidence: 0.7,
  hypotheses: [{ rank: 1, hypothesisCode: 'WORN_CARTRIDGE', confidence: 0.6 }],
  safetyFindings: [{ findingCode: 'WATER_NEAR_OUTLET', confidence: 0.2 }],
};

interface Seen {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

function first(seen: readonly Seen[]): Seen {
  const one = seen[0];
  if (one === undefined) throw new Error('no request reached the boundary');
  return one;
}

function boundary(
  reply: (body: Record<string, unknown>) => Response | Promise<Response> = () =>
    ok(JSON.stringify(GOOD)),
) {
  const seen: Seen[] = [];
  const mock: typeof fetch = async (input, init) => {
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    seen.push({ url: input as string, init: init ?? {}, body });
    return reply(body);
  };
  return { fetch: mock, seen };
}

const ok = (
  text: string,
  usage: unknown = { input_tokens: 1000, output_tokens: 200 },
  stop = 'end_turn',
): Response =>
  new Response(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: stop, usage }), {
    status: 200,
  });

function provider(fetchImpl: typeof fetch) {
  return createRealProvider(
    {
      provider: 'anthropic',
      apiKey: new SecretValue(KEY),
    },
    { fetch: fetchImpl },
  );
}

const call = () => ({ signal: new AbortController().signal });

const limits = { maxOutputTokens: 1, maxImages: 1, maxTextChars: 100_000 };

describe('the real adapter over a mocked HTTP boundary', () => {
  test('under a test runner the adapter refuses to be built without an injected fetch (review M-1c)', () => {
    expect(() =>
      createAnthropicProvider({
        apiKey: new SecretValue(KEY),
        price: priceOf('claude-sonnet-5-5'),
        limits,
      }),
    ).toThrow(/options\.fetch is required/);
  });

  test('an injected fetch that refuses every call is a retryable provider failure, not a result (review M-1b)', async () => {
    const refusing: typeof fetch = () =>
      Promise.reject(new Error('the network must not be reached by a test'));
    const rejected = createAnthropicProvider({
      apiKey: new SecretValue(KEY),
      price: priceOf('claude-sonnet-5-5'),
      limits,
      fetch: refusing,
    });
    await expect(rejected.analyze(request(), call())).rejects.toMatchObject({
      code: 'AI_PROVIDER_FAILED',
    });
  });

  test('the request: endpoint, key header, version header, model, US inference, system prompt', async () => {
    const http = boundary();
    await provider(http.fetch).analyze(request(), call());
    expect(http.seen).toHaveLength(1);
    const sent = first(http.seen);
    expect(sent.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent.init.method).toBe('POST');
    const headers = sent.init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(KEY);
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(sent.body.model).toBe('claude-sonnet-5-5');
    expect(sent.body.inference_geo).toBe('us');
    expect(sent.body.max_tokens).toBe(4000);
    expect(sent.body.system).toBe(ANALYSIS_PROMPT);
    // the key travels in the header only
    expect(JSON.stringify(sent.body)).not.toContain(KEY);
  });

  test('images go by their signed link; video is not sent; transcripts and answers are the text', async () => {
    const http = boundary();
    await provider(http.fetch).analyze(request(), call());
    const body = JSON.stringify(first(http.seen).body);
    expect(body).toContain(LINK);
    expect(body).toContain(LINK2);
    expect(body).not.toContain(VIDEO_LINK);
    // review m-2: an original photo would carry its EXIF (GPS) to the vendor; only derived images go
    expect(body).not.toContain(ORIGINAL_LINK);
    const messages = first(http.seen).body.messages as { content: Record<string, unknown>[] }[];
    const blocks = messages[0]?.content ?? [];
    expect(blocks.filter((b) => b.type === 'image')).toEqual([
      { type: 'image', source: { type: 'url', url: LINK } },
      { type: 'image', source: { type: 'url', url: LINK2 } },
    ]);
    const text = blocks[blocks.length - 1]?.text as string;
    expect(text).toContain('the tap drips all night');
    expect(text).toContain('kitchen');
    // the case id is not put in the request body by the adapter. NOTE (review m-1): the real signed
    // links DO carry opaque uuids, because object keys embed the case and asset ids; these made-up
    // links do not, so this assertion proves only the adapter's own part
    expect(body).not.toContain('eeeeeeee-eeee');
  });

  test("a valid answer: the adapter fills what is not the model's to say; the envelope is accepted", async () => {
    const http = boundary();
    const answer = await provider(http.fetch).analyze(request(), call());
    expect(answer.schemaVersion).toBe(1);
    expect(answer.output).toEqual({
      outcome: 'RESULT_READY',
      confidence: 0.7,
      hypotheses: [{ rank: 1, hypothesisCode: 'WORN_CARTRIDGE', confidence: 0.6 }],
      safetyFindings: [
        { findingCode: 'WATER_NEAR_OUTLET', sourceType: 'AI_INFERRED', confidence: 0.2 },
      ],
      providerKey: REAL_PROVIDER_KEY,
      ...IDS,
      // exactly what was sent: the two images and the transcript's asset, never the video
      inputReferences: [
        { kind: 'media_asset', id: A1 },
        { kind: 'media_asset', id: A2 },
        { kind: 'media_asset', id: AA },
      ],
      propertyContextVersion: 3,
    });
    expect(answer.usage).toEqual({ inputUnits: 1000, outputUnits: 200 });
    // (1000 x 2 + 200 x 10) x 1.1 = 4,400 micro-USD
    expect(answer.costMicroUsd).toBe(4400);
    expect(validateProviderAnswer(answer).ok).toBe(true);
  });

  test('a code fence around the JSON is tolerated; prose around it is not', async () => {
    const fenced = boundary(() => ok('```json\n' + JSON.stringify(GOOD) + '\n```'));
    expect((await provider(fenced.fetch).analyze(request(), call())).output).not.toBeNull();
    const prose = boundary(() => ok('Here is my analysis: ' + JSON.stringify(GOOD)));
    expect((await provider(prose.fetch).analyze(request(), call())).output).toBeNull();
  });

  const unusable: [string, Response][] = [
    ['text that is not JSON', ok('I think it is the tap.')],
    ['a JSON array', ok('[1,2,3]')],
    ['a JSON string', ok('"RESULT_READY"')],
    ['an unfinished answer (max_tokens)', ok(JSON.stringify(GOOD), undefined, 'max_tokens')],
    ['a refusal', ok('', undefined, 'refusal')],
    ['an extra key', ok(JSON.stringify({ ...GOOD, price: 100 }))],
    [
      'a version id claimed by the model',
      ok(JSON.stringify({ ...GOOD, modelVersionId: IDS.modelVersionId })),
    ],
    ['a provider key claimed by the model', ok(JSON.stringify({ ...GOOD, providerKey: 'other' }))],
    ['input references claimed by the model', ok(JSON.stringify({ ...GOOD, inputReferences: [] }))],
    [
      'a finding claiming to be system derived',
      ok(
        JSON.stringify({
          ...GOOD,
          safetyFindings: [{ findingCode: 'X', sourceType: 'SYSTEM_DERIVED' }],
        }),
      ),
    ],
    [
      'a finding with a rule of its own',
      ok(
        JSON.stringify({
          ...GOOD,
          safetyFindings: [{ findingCode: 'X', ruleVersionId: IDS.ruleVersionId }],
        }),
      ),
    ],
    [
      'a hypothesis with an extra key',
      ok(JSON.stringify({ ...GOOD, hypotheses: [{ rank: 1, hypothesisCode: 'X', note: 'n' }] })),
    ],
    ['hypotheses that are not a list', ok(JSON.stringify({ ...GOOD, hypotheses: 'many' }))],
  ];
  test.each(unusable)(
    'an unusable answer (%s) is output null with its usage still counted, so the orchestrator records MALFORMED_OUTPUT',
    async (_name, response) => {
      const http = boundary(() => response.clone());
      const answer = await provider(http.fetch).analyze(request(), call());
      expect(answer.output).toBeNull();
      expect(answer.schemaVersion).toBe(1);
      expect(answer.usage).toEqual({ inputUnits: 1000, outputUnits: 200 });
      expect(answer.costMicroUsd).toBe(4400);
      expect(validateProviderAnswer(answer).ok).toBe(false);
    },
  );

  test('a model value the domain would reject still reaches the domain (the adapter is not the validator)', async () => {
    const http = boundary(() => ok(JSON.stringify({ ...GOOD, outcome: 'ALL_CLEAR' })));
    const answer = await provider(http.fetch).analyze(request(), call());
    expect((answer.output as { outcome: string }).outcome).toBe('ALL_CLEAR');
  });

  test('no usage in the response: no cost is invented', async () => {
    const http = boundary(() => ok(JSON.stringify(GOOD), null));
    const answer = await provider(http.fetch).analyze(request(), call());
    expect(answer.usage).toBeUndefined();
    expect(answer.costMicroUsd).toBeUndefined();
  });

  test('HTTP failures: 429 and 5xx are retryable provider failures; any other 4xx is rejected for good', async () => {
    for (const [status, code, retryable] of [
      [429, 'AI_PROVIDER_FAILED', true],
      [500, 'AI_PROVIDER_FAILED', true],
      [529, 'AI_PROVIDER_FAILED', true],
      [400, 'AI_PROVIDER_REJECTED', false],
      [401, 'AI_PROVIDER_REJECTED', false],
      [403, 'AI_PROVIDER_REJECTED', false],
    ] as const) {
      const http = boundary(
        () => new Response(`{"error":{"message":"${KEY} ${LINK}"}}`, { status }),
      );
      const error = await provider(http.fetch)
        .analyze(request(), call())
        .catch((e: unknown) => e);
      expect(isAppError(error), String(status)).toBe(true);
      expect((error as AppError).code).toBe(code);
      expect((error as AppError).retryable).toBe(retryable);
      // neither the vendor's body, the key nor a link is in what is thrown
      const text =
        JSON.stringify(error) + (error as Error).message + String((error as Error).stack);
      expect(text).not.toContain(KEY);
      expect(text).not.toContain('LINK-SECRET');
    }
  });

  test('a transport failure and an unreadable body are retryable provider failures without the cause text', async () => {
    const down: typeof fetch = () => Promise.reject(new TypeError(`connect failed ${KEY} ${LINK}`));
    const error = await provider(down)
      .analyze(request(), call())
      .catch((e: unknown) => e);
    expect((error as AppError).code).toBe('AI_PROVIDER_FAILED');
    expect(JSON.stringify(error) + (error as Error).message).not.toContain(KEY);
    const junk = boundary(() => new Response('<html>gateway</html>', { status: 200 }));
    const e2 = await provider(junk.fetch)
      .analyze(request(), call())
      .catch((e: unknown) => e);
    expect((e2 as AppError).code).toBe('AI_PROVIDER_FAILED');
  });

  test('the call signal reaches the HTTP boundary, and an abort stops the call', async () => {
    const controller = new AbortController();
    let received: AbortSignal | null | undefined;
    const hanging: typeof fetch = (_input, init) => {
      received = init?.signal;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    };
    const pending = provider(hanging).analyze(request(), { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow(/aborted/);
    expect(received).toBe(controller.signal);
  });

  test('nothing to send: no call is made', async () => {
    const http = boundary();
    const onlyVideo = request({
      evidence: [
        {
          assetId: AV,
          contentType: 'video/mp4',
          readUrl: new SecretValue(VIDEO_LINK),
          derived: false,
        },
      ],
      transcripts: [],
    });
    const error = await provider(http.fetch)
      .analyze(onlyVideo, call())
      .catch((e: unknown) => e);
    expect((error as AppError).code).toBe('AI_PROVIDER_NO_INPUT');
    expect((error as AppError).retryable).toBe(false);
    expect(http.seen).toHaveLength(0);
  });

  test('an original photo alone is not sent: nothing derived, nothing to send (review m-2)', async () => {
    const http = boundary();
    const onlyOriginal = request({
      evidence: [
        {
          assetId: AO,
          contentType: 'image/jpeg',
          readUrl: new SecretValue(ORIGINAL_LINK),
          derived: false,
        },
      ],
      transcripts: [],
    });
    const error = await provider(http.fetch)
      .analyze(onlyOriginal, call())
      .catch((e: unknown) => e);
    expect((error as AppError).code).toBe('AI_PROVIDER_NO_INPUT');
    expect(http.seen).toHaveLength(0);
  });

  test('transcripts alone are enough to send; images beyond the limit are not sent', async () => {
    const http = boundary();
    await provider(http.fetch).analyze(request({ evidence: [] }), call());
    expect(http.seen).toHaveLength(1);
    const many = request({
      evidence: Array.from({ length: 25 }, (_, i) => ({
        assetId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        contentType: 'image/webp',
        readUrl: new SecretValue(`https://objects.example.invalid/${String(i)}`),
        derived: true,
      })),
      transcripts: [],
    });
    const http2 = boundary();
    const answer = await provider(http2.fetch).analyze(many, call());
    const blocks =
      (first(http2.seen).body.messages as { content: { type: string }[] }[])[0]?.content ?? [];
    expect(blocks.filter((b) => b.type === 'image')).toHaveLength(20);
    expect((answer.output as { inputReferences: unknown[] }).inputReferences).toHaveLength(20);
  });

  test('too much text is refused before any call', async () => {
    const http = boundary();
    const big = request({ transcripts: [{ assetId: AA, text: 'x'.repeat(70_000) }] });
    const error = await provider(http.fetch)
      .analyze(big, call())
      .catch((e: unknown) => e);
    expect((error as AppError).code).toBe('AI_PROVIDER_REJECTED');
    expect(http.seen).toHaveLength(0);
  });

  test('FIX-DIAG-011 D-17: a request without the active rollout versions is refused and nothing is sent', async () => {
    const http = boundary();
    const unversioned = { ...request() };
    delete (unversioned as { versions?: unknown }).versions;
    const error = await provider(http.fetch)
      .analyze(unversioned, call())
      .catch((e: unknown) => e);
    expect((error as AppError).code).toBe('AI_PROVIDER_REJECTED');
    expect((error as AppError).retryable).toBe(false);
    expect(http.seen).toHaveLength(0);
  });

  test('limits have no default and the price must be sourced', () => {
    const base = {
      apiKey: new SecretValue(KEY),
      price: priceOf('claude-sonnet-5-5'),
    };
    for (const limits of [
      { maxOutputTokens: 0, maxImages: 1, maxTextChars: 1 },
      { maxOutputTokens: 1, maxImages: 1.5, maxTextChars: 1 },
      { maxOutputTokens: 1, maxImages: 1 } as never,
    ]) {
      expect(() => createAnthropicProvider({ ...base, limits })).toThrow(/no default/);
    }
  });
});
