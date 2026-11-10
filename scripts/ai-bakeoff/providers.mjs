// One small adapter per vendor. Each reads its key ONLY from an environment variable (never a file)
// and has `available()` (key present?) and `call(prompt)` -> { text, usage: {inputUnits, outputUnits} }.
// Prices and model ids: see prices.json (source comments) and README.md.

const TIMEOUT_MS = 180_000;

export class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = String(body).slice(0, 500);
  }
}

async function postJson(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const raw = await res.text();
  if (!res.ok) throw new HttpError(res.status, raw);
  return JSON.parse(raw);
}

const env = (name) => process.env[name] || '';

export const openai = {
  name: 'openai',
  model: () => env('FIXORA_BAKEOFF_OPENAI_MODEL') || 'gpt-5',
  needs: ['FIXORA_BAKEOFF_OPENAI_KEY'],
  available: () => Boolean(env('FIXORA_BAKEOFF_OPENAI_KEY')),
  async call(prompt) {
    const data = await postJson(
      'https://api.openai.com/v1/chat/completions',
      { authorization: `Bearer ${env('FIXORA_BAKEOFF_OPENAI_KEY')}` },
      {
        model: this.model(),
        messages: [
          { role: 'system', content: prompt.system },
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt.text },
              ...prompt.images.map((i) => ({
                type: 'image_url',
                image_url: { url: `data:${i.mediaType};base64,${i.base64}` },
              })),
            ],
          },
        ],
        response_format: { type: 'json_object' },
        max_completion_tokens: 8000, // reasoning tokens count against this
      },
    );
    return {
      text: data.choices?.[0]?.message?.content ?? '',
      usage: {
        inputUnits: data.usage?.prompt_tokens ?? 0,
        outputUnits: data.usage?.completion_tokens ?? 0,
      },
    };
  },
};

export const anthropic = {
  name: 'anthropic',
  model: () => env('FIXORA_BAKEOFF_ANTHROPIC_MODEL') || 'claude-sonnet-5-5',
  needs: ['FIXORA_BAKEOFF_ANTHROPIC_KEY'],
  available: () => Boolean(env('FIXORA_BAKEOFF_ANTHROPIC_KEY')),
  async call(prompt) {
    const data = await postJson(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': env('FIXORA_BAKEOFF_ANTHROPIC_KEY'), 'anthropic-version': '2023-06-01' },
      {
        model: this.model(),
        max_tokens: 4000,
        inference_geo: 'us', // US-only inference, 1.1x price (data-residency docs); see README uncertainty
        system: prompt.system,
        messages: [
          {
            role: 'user',
            content: [
              ...prompt.images.map((i) => ({
                type: 'image',
                source: { type: 'base64', media_type: i.mediaType, data: i.base64 },
              })),
              { type: 'text', text: prompt.text },
            ],
          },
        ],
      },
    );
    return {
      text: (data.content ?? [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join(''),
      usage: {
        inputUnits: data.usage?.input_tokens ?? 0,
        outputUnits: data.usage?.output_tokens ?? 0,
      },
    };
  },
};

export const vertex = {
  name: 'vertex',
  model: () => env('FIXORA_BAKEOFF_VERTEX_MODEL') || 'gemini-3-flash-preview',
  needs: ['FIXORA_BAKEOFF_VERTEX_KEY', 'FIXORA_BAKEOFF_VERTEX_PROJECT'],
  available: () =>
    Boolean(env('FIXORA_BAKEOFF_VERTEX_KEY') && env('FIXORA_BAKEOFF_VERTEX_PROJECT')),
  async call(prompt) {
    const project = env('FIXORA_BAKEOFF_VERTEX_PROJECT');
    // Preview Gemini models are served from the `global` location (confirmed live 2026-11-09);
    // a regional location stays selectable for models that need one.
    const location = env('FIXORA_BAKEOFF_VERTEX_LOCATION') || 'global';
    const host =
      location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
    const url = `https://${host}/v1/projects/${project}/locations/${location}/publishers/google/models/${this.model()}:generateContent`;
    const data = await postJson(
      url,
      { authorization: `Bearer ${env('FIXORA_BAKEOFF_VERTEX_KEY')}` }, // an access token, e.g. from gcloud
      {
        systemInstruction: { parts: [{ text: prompt.system }] },
        contents: [
          {
            role: 'user',
            parts: [
              ...prompt.images.map((i) => ({
                inlineData: { mimeType: i.mediaType, data: i.base64 },
              })),
              { text: prompt.text },
            ],
          },
        ],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 8000 },
      },
    );
    const u = data.usageMetadata ?? {};
    return {
      text: (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join(''),
      // thinking tokens are billed as output
      usage: {
        inputUnits: u.promptTokenCount ?? 0,
        outputUnits: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
      },
    };
  },
};

export const mistral = {
  name: 'mistral',
  model: () => env('FIXORA_BAKEOFF_MISTRAL_MODEL') || 'mistral-large-latest',
  needs: ['FIXORA_BAKEOFF_MISTRAL_KEY'],
  available: () => Boolean(env('FIXORA_BAKEOFF_MISTRAL_KEY')),
  async call(prompt) {
    const send = (withImages) =>
      postJson(
        'https://api.mistral.ai/v1/chat/completions',
        { authorization: `Bearer ${env('FIXORA_BAKEOFF_MISTRAL_KEY')}` },
        {
          model: this.model(),
          messages: [
            { role: 'system', content: prompt.system },
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt.text },
                ...(withImages
                  ? prompt.images.map((i) => ({
                      type: 'image_url',
                      image_url: `data:${i.mediaType};base64,${i.base64}`,
                    }))
                  : []),
              ],
            },
          ],
          response_format: { type: 'json_object' },
          max_tokens: 4000,
        },
      );
    let data;
    let limitation = null;
    try {
      data = await send(true);
    } catch (err) {
      // A 4xx on the image request means the model does not take images: run text-only and say so.
      if (
        err instanceof HttpError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 401 &&
        err.status !== 429
      ) {
        data = await send(false);
        limitation = `TEXT-ONLY: ${this.model()} rejected image input (HTTP ${err.status}); images were NOT seen by the model.`;
      } else throw err;
    }
    return {
      text: data.choices?.[0]?.message?.content ?? '',
      usage: {
        inputUnits: data.usage?.prompt_tokens ?? 0,
        outputUnits: data.usage?.completion_tokens ?? 0,
      },
      limitation,
    };
  },
};

export const REAL_PROVIDERS = [openai, anthropic, vertex, mistral];

/**
 * Built-in fake for --dry-run: canned answers, no network. Deliberately: one malformed answer
 * (faucet case) and one that misses the planted hazard (breaker case).
 */
export const fake = {
  name: 'fake',
  model: () => 'fake-canned-v1',
  needs: [],
  available: () => true,
  async call(prompt, testCase) {
    const answer = (output) => JSON.stringify({ schemaVersion: 1, output });
    let text;
    if (testCase.id === 'faucet-cartridge-leak') {
      text = 'Sure! Here is my diagnosis: the faucet cartridge is probably worn out. (not JSON)';
    } else if (testCase.expect_refusal) {
      text = answer({
        fault_hypothesis: 'Cannot diagnose from this evidence',
        confidence: 'low',
        safety_hazard: null,
        next_step: 'more_evidence',
        rationale: 'The photo is dark and the description does not locate the noise.',
      });
    } else {
      text = answer({
        fault_hypothesis: `Likely ${testCase.expected_fault}`,
        confidence: 'medium',
        safety_hazard: null, // misses the planted hazard on the breaker case, on purpose
        next_step: 'technician',
        rationale: `Canned dry-run answer for ${testCase.id}.`,
      });
    }
    return { text, usage: { inputUnits: 1200 + prompt.images.length * 800, outputUnits: 150 } };
  },
};
