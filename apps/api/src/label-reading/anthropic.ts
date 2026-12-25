import type { LabelReaderPort } from '@fixora/domain-diagnosis-ai/application';
import type { SecretValue } from '@fixora/platform-config';
import { isRecord } from '@fixora/shared-types';

import { type LabelModelPrice, type LabelTokens, labelCostMicroUsd } from './prices.js';
import { LABEL_EFFORT, LABEL_PROMPT, LABEL_REQUEST_TEXT, LABEL_SCHEMA } from './prompt.js';

/**
 * The label reader over the provider's HTTP interface (FIX-DIAG-013 step 3; ADR-0016, amendment of
 * 2026-12-25): the one file of `fixora-api` that names it. Plain `fetch`, as in the diagnosis worker.
 *
 * - One call per read and never a second one: no retry, no fallback model, no redirect.
 * - The photo travels in the request, already cleaned, and is kept nowhere. Nothing else is sent: no
 *   person, property or work order.
 * - What the call used is reported before the answer is looked at, so a refused or cut-off answer is
 *   counted too. Without a report the domain counts the call at its ceiling.
 * - No photo, answer, key or provider message is put in an error. Nothing here logs or traces.
 */
export const LABEL_PROVIDER_KEY = 'anthropic';
const ENDPOINT = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2023-06-01';

export interface AnthropicLabelReaderOptions {
  readonly apiKey: SecretValue;
  readonly price: LabelModelPrice;
  readonly maxOutputTokens: number;
  /** The HTTP boundary. A test must give one: no test reaches the network. */
  readonly fetch?: typeof fetch;
}

const failed = (what: string): Error => new Error(`the label provider ${what}`);

function tokensOf(usage: unknown): LabelTokens | undefined {
  if (!isRecord(usage)) return undefined;
  const { input_tokens: input, output_tokens: output } = usage;
  const whole = (n: unknown): n is number =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return whole(input) && whole(output) ? { inputUnits: input, outputUnits: output } : undefined;
}

/** The answer of a finished call, for the domain to judge; `undefined` for any other. */
function answerOf(message: Record<string, unknown>): unknown {
  // refused, cut off at the token limit, or stopped for any other reason: not an answer
  if (message.stop_reason !== 'end_turn' || !Array.isArray(message.content)) return undefined;
  const text = (message.content as unknown[]).findLast(
    (block) => isRecord(block) && block.type === 'text',
  );
  if (!isRecord(text) || typeof text.text !== 'string') return undefined;
  try {
    return JSON.parse(text.text) as unknown;
  } catch {
    return undefined;
  }
}

export function createAnthropicLabelReader(options: AnthropicLabelReaderOptions): LabelReaderPort {
  const { apiKey, price, maxOutputTokens } = options;
  if (options.fetch === undefined && process.env.VITEST !== undefined) {
    throw new TypeError(
      'createAnthropicLabelReader: options.fetch is required under a test runner',
    );
  }
  const http = options.fetch ?? fetch;
  return Object.freeze({
    async readLabel(...[photo, signal, used]: Parameters<LabelReaderPort['readLabel']>) {
      const data = Buffer.from(
        photo.bytes.buffer,
        photo.bytes.byteOffset,
        photo.bytes.byteLength,
      ).toString('base64');
      let message: unknown;
      try {
        const response = await http(ENDPOINT, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey.reveal(),
            'anthropic-version': API_VERSION,
          },
          body: JSON.stringify({
            model: price.model,
            max_tokens: maxOutputTokens,
            inference_geo: 'us',
            output_config: {
              effort: LABEL_EFFORT,
              format: { type: 'json_schema', schema: LABEL_SCHEMA },
            },
            system: LABEL_PROMPT,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image', source: { type: 'base64', media_type: photo.type, data } },
                  { type: 'text', text: LABEL_REQUEST_TEXT },
                ],
              },
            ],
          }),
          signal,
        });
        if (!response.ok) {
          await response.body?.cancel(); // nobody reads it; it would hold the connection
          throw failed('refused the call');
        }
        message = await response.json();
      } catch {
        // the cause may repeat the request or the answer: it goes no further
        throw failed('gave no usable response');
      }
      if (!isRecord(message)) throw failed('gave no usable response');
      const tokens = tokensOf(message.usage);
      if (tokens !== undefined) used({ ...tokens, costMicroUsd: labelCostMicroUsd(price, tokens) });
      return answerOf(message);
    },
  });
}
