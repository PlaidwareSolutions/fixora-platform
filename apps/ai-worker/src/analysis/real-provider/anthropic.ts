import type { SecretValue } from '@fixora/platform-config';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { AI_PROVIDER_FAILED, AI_PROVIDER_NO_INPUT, AI_PROVIDER_REJECTED } from '../errors.js';
import { STRUCTURED_OUTPUT_VERSION } from '../output.js';
import type {
  AnalysisEvidence,
  AnalysisRequest,
  MultimodalReasoningProvider,
  ProviderAnswer,
} from '../ports.js';
import type { PortCall } from '../../media/ports.js';
import { type ModelPrice, costMicroUsd } from './prices.js';
import { ANALYSIS_PROMPT } from './prompt.js';

/**
 * The real `MultimodalReasoningProvider` (FIX-DIAG-007 Part 2; ADR-0016; Constitution section 11
 * rule 6): the one place the vendor's HTTP surface is named. Plain `fetch`, no SDK (the repository
 * holds none, and the bake-off adapter in `scripts/ai-bakeoff/providers.mjs` is the precedent for
 * the wire shape, not shared code). What this file does and does not do:
 *
 * - Derived images only (re-encoded video frames; see `isImage`) are sent **by their short-lived signed read link**: the worker never downloads or holds
 *   the bytes. Video and audio objects are not sent (the provider reads images; their derived frames
 *   and transcripts are the evidence). Nothing is sent but the evidence of the request (FD-14
 *   statement 7 is the contract's to carry; this adapter only sends the minimum).
 * - The model returns only the content of its analysis. The adapter fills in what is **not** the
 *   model's to say: the provider key, the three registered version ids (the active rollout's, which
 *   the request carries since FIX-DIAG-011; a request without them is refused before any send), the property-context version
 *   and the input references (exactly the evidence it sent). A model that names any of them, adds a
 *   key or shapes anything wrongly yields an answer the orchestrator records as `MALFORMED_OUTPUT`.
 *   The domain stays the strict validator (`RecordAIAnalysis`).
 * - Usage and cost are reported on the answer even when the answer is unusable: a billed call is a
 *   cost whatever came back.
 * - The key is revealed only to build the request header, and no link, key, body, transcript or
 *   answer is put in an error, a log or a metric label. A failed HTTP call is a stable code and the
 *   status class only.
 */

/** The `providerKey` the domain stores and matches against the registered `ModelVersion`. */
export const REAL_PROVIDER_KEY = 'anthropic';
const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';
const IMAGE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

/** Engineering bounds of one request; not business values, and no default is assumed by the adapter. */
export interface RequestLimits {
  /** The most tokens the model may produce. */
  readonly maxOutputTokens: number;
  /** The most images sent in one request (the vendor's own limit is higher). */
  readonly maxImages: number;
  /** The most characters of transcripts and household answers sent. */
  readonly maxTextChars: number;
}

export interface AnthropicProviderOptions {
  readonly apiKey: SecretValue;
  readonly price: ModelPrice;
  readonly limits: RequestLimits;
  /** Test seam: the HTTP boundary. `fetch` by default; no test ever reaches the network. */
  readonly fetch?: typeof fetch;
}

function assertLimits(limits: RequestLimits): void {
  for (const name of ['maxOutputTokens', 'maxImages', 'maxTextChars'] as const) {
    const value: unknown = limits[name];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(
        `createRealProvider: limits.${name} must be a positive integer; there is no default`,
      );
    }
  }
}

/**
 * Only a **derived** image is sent (review m-2): the frames the media pipeline re-encodes from a
 * video. An original photo is not, because it would carry the phone's EXIF (GPS position, device) to
 * the vendor and nothing here strips it. Sending uploaded photos waits for a normalising step that
 * produces derived images (plan 13.5, H-Image).
 */
const isImage = (evidence: AnalysisEvidence): boolean =>
  evidence.derived && IMAGE_TYPES.includes(evidence.contentType);

interface Content {
  readonly outcome: unknown;
  readonly confidence: unknown;
  readonly hypotheses: unknown[];
  readonly safetyFindings: unknown[];
}

const hasOnly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).every((key) => keys.includes(key));

/**
 * The model's content in the exact closed shape the adapter asked for, or `undefined`. Every item
 * keeps only the keys the model may supply; anything else is refused here, so a provider-owned key
 * the model claims (a version id, an input reference) can never reach the domain.
 */
function readContent(parsed: unknown): Content | undefined {
  if (!isRecord(parsed) || Array.isArray(parsed)) return undefined;
  if (!hasOnly(parsed, ['outcome', 'confidence', 'hypotheses', 'safetyFindings'])) return undefined;
  const hypotheses = parsed.hypotheses === undefined ? [] : parsed.hypotheses;
  const findings = parsed.safetyFindings === undefined ? [] : parsed.safetyFindings;
  if (!Array.isArray(hypotheses) || !Array.isArray(findings)) return undefined;
  const hypothesesOut: unknown[] = [];
  for (const item of hypotheses as unknown[]) {
    if (!isRecord(item) || !hasOnly(item, ['rank', 'hypothesisCode', 'confidence'])) {
      return undefined;
    }
    hypothesesOut.push({
      rank: item.rank,
      hypothesisCode: item.hypothesisCode,
      confidence: item.confidence,
    });
  }
  const findingsOut: unknown[] = [];
  for (const item of findings as unknown[]) {
    if (!isRecord(item) || !hasOnly(item, ['findingCode', 'confidence'])) return undefined;
    // the model may only infer: a finding is never "system derived" and carries no rule of its own
    findingsOut.push({
      findingCode: item.findingCode,
      sourceType: 'AI_INFERRED',
      confidence: item.confidence,
    });
  }
  return {
    outcome: parsed.outcome,
    confidence: parsed.confidence,
    hypotheses: hypothesesOut,
    safetyFindings: findingsOut,
  };
}

/** The first JSON value of the text (a code fence around it is tolerated), or `undefined`. */
function parseJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  try {
    return JSON.parse(fenced?.[1] ?? trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function unitsOf(usage: unknown): { inputUnits: number; outputUnits: number } | undefined {
  if (!isRecord(usage)) return undefined;
  const { input_tokens: input, output_tokens: output } = usage;
  const ok = (n: unknown): n is number =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return ok(input) && ok(output) ? { inputUnits: input, outputUnits: output } : undefined;
}

export function createAnthropicProvider(
  options: AnthropicProviderOptions,
): MultimodalReasoningProvider {
  assertLimits(options.limits);
  const { apiKey, price, limits } = options;
  // review M-1(c): under a test runner the ambient network is never an option; the seam is required
  if (options.fetch === undefined && process.env.VITEST !== undefined) {
    throw new TypeError('createAnthropicProvider: options.fetch is required under a test runner');
  }
  const http = options.fetch ?? fetch;

  /** What is sent, and the evidence references that stand for it; nothing else leaves the process. */
  function buildRequest(request: AnalysisRequest) {
    const images = request.evidence.filter(isImage).slice(0, limits.maxImages);
    const text = [
      ...request.transcripts.map(
        (t, index) => `Narration transcript ${String(index + 1)}:\n${t.text}`,
      ),
      `Household answers (JSON):\n${JSON.stringify(
        request.intakeAnswers.map((a) => ({ question: a.questionKey, answer: a.answer })),
      )}`,
    ].join('\n\n');
    if (images.length === 0 && request.transcripts.length === 0) {
      throw new AppError(AI_PROVIDER_NO_INPUT);
    }
    if (text.length > limits.maxTextChars) throw new AppError(AI_PROVIDER_REJECTED);
    const references = [
      ...new Set([...images.map((i) => i.assetId), ...request.transcripts.map((t) => t.assetId)]),
    ].map((id) => ({ kind: 'media_asset', id }));
    const content = [
      ...images.flatMap((image, index) => [
        { type: 'text', text: `Image ${String(index + 1)} of ${String(images.length)}:` },
        { type: 'image', source: { type: 'url', url: image.readUrl.reveal() } },
      ]),
      { type: 'text', text },
    ];
    return {
      references,
      body: {
        model: price.model,
        max_tokens: limits.maxOutputTokens,
        // US-only inference (ADR-0016; FD-14): priced at the multiplier of the price list
        inference_geo: 'us',
        system: ANALYSIS_PROMPT,
        messages: [{ role: 'user', content }],
      },
    };
  }

  return Object.freeze({
    async analyze(request: AnalysisRequest, call: PortCall): Promise<ProviderAnswer> {
      // FIX-DIAG-011 D-17: the versions are the active rollout's, read by the orchestrator just
      // before this call; without them nothing is sent (a request it will never accept)
      const versions = request.versions;
      if (versions === undefined) throw new AppError(AI_PROVIDER_REJECTED);
      const { body, references } = buildRequest(request);
      let response: Response;
      try {
        response = await http(ENDPOINT, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey.reveal(),
            'anthropic-version': API_VERSION,
          },
          body: JSON.stringify(body),
          signal: call.signal,
        });
      } catch (error) {
        // an abort is the caller's timeout; anything else is a transport failure. No message is kept.
        if (call.signal.aborted) throw error;
        throw new AppError(AI_PROVIDER_FAILED);
      }
      if (!response.ok) {
        // 429 and 5xx may pass; any other 4xx (a rejected key, a request it will never accept) will not
        const retryable = response.status === 429 || response.status >= 500;
        throw new AppError(retryable ? AI_PROVIDER_FAILED : AI_PROVIDER_REJECTED);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(await response.text()) as unknown;
      } catch {
        throw new AppError(AI_PROVIDER_FAILED);
      }
      const record = isRecord(payload) ? payload : {};
      const units = unitsOf(record.usage);
      const text = (Array.isArray(record.content) ? (record.content as unknown[]) : [])
        .filter(
          (block): block is Record<string, unknown> => isRecord(block) && block.type === 'text',
        )
        .map((block) => (typeof block.text === 'string' ? block.text : ''))
        .join('');
      // an answer the model did not finish, refused or did not write as the closed shape is unusable
      const content = record.stop_reason === 'end_turn' ? readContent(parseJson(text)) : undefined;
      const output =
        content === undefined
          ? null
          : {
              ...content,
              providerKey: REAL_PROVIDER_KEY,
              modelVersionId: versions.modelVersionId,
              promptVersionId: versions.promptVersionId,
              ruleVersionId: versions.ruleVersionId,
              inputReferences: references,
              propertyContextVersion: request.propertyContextVersion,
            };
      return {
        schemaVersion: STRUCTURED_OUTPUT_VERSION,
        output,
        ...(units === undefined ? {} : { usage: units, costMicroUsd: costMicroUsd(price, units) }),
      };
    },
  });
}
