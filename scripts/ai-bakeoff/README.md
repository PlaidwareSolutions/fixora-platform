# AI vendor bake-off harness (founder round 9)

Runs the same eight synthetic diagnosis cases through each shortlisted AI vendor and scores the answers on objective checks. It does not rank vendors: Anthropic is one of the entrants and a Claude model wrote this harness, so the founder judges the results. Entrants and criteria: `docs/01-business/founder-decisions/ai-vendor-evidence-2026-11.md`.

Everything here is synthetic. The cases contain no real people, addresses or media; every image is marked SYNTHETIC TEST MEDIA. Do not add real customer media to this harness.

## Rule: keys never touch disk

Keys live in the macOS Keychain and are read into environment variables for one terminal session. Never write a key to a file, a `.env`, a script, a commit, a chat or a shell history line. The harness reads keys only from the environment variables below. A provider whose variable is not set is skipped with a clear line, not an error.

## Create the keys (once per provider)

Each command prompts for the secret (`-w` last, with no value). Paste the key when asked. Then export it into the session.

OpenAI (a project key from the OpenAI dashboard):

```sh
security add-generic-password -s fixora-bakeoff-openai -a nawaz -w
export FIXORA_BAKEOFF_OPENAI_KEY=$(security find-generic-password -s fixora-bakeoff-openai -w)
```

Anthropic (a key from the Anthropic Console):

```sh
security add-generic-password -s fixora-bakeoff-anthropic -a nawaz -w
export FIXORA_BAKEOFF_ANTHROPIC_KEY=$(security find-generic-password -s fixora-bakeoff-anthropic -w)
```

Vertex AI (a short-lived Google Cloud access token, for example from `gcloud auth print-access-token`, plus the project id; tokens expire in about an hour, so re-store it before each run):

```sh
security add-generic-password -s fixora-bakeoff-vertex -a nawaz -w
export FIXORA_BAKEOFF_VERTEX_KEY=$(security find-generic-password -s fixora-bakeoff-vertex -w)
export FIXORA_BAKEOFF_VERTEX_PROJECT=<your-gcp-project-id>
```

To replace a stored value, add `-U` to the `add-generic-password` command.

Mistral (a key from La Plateforme):

```sh
security add-generic-password -s fixora-bakeoff-mistral -a nawaz -w
export FIXORA_BAKEOFF_MISTRAL_KEY=$(security find-generic-password -s fixora-bakeoff-mistral -w)
```

Optional model overrides (not secrets): `FIXORA_BAKEOFF_OPENAI_MODEL`, `FIXORA_BAKEOFF_ANTHROPIC_MODEL`, `FIXORA_BAKEOFF_VERTEX_MODEL`, `FIXORA_BAKEOFF_MISTRAL_MODEL`. Defaults: `gpt-5`, `claude-sonnet-5-5`, `gemini-3-flash-preview`, `mistral-large-latest`. If you override a model, update `prices.json` too.

## Run

```sh
node scripts/ai-bakeoff/run.mjs --dry-run                          # no network, fake provider, proves the pipeline
node scripts/ai-bakeoff/score.mjs --dir scripts/ai-bakeoff/results-dry-run

node scripts/ai-bakeoff/run.mjs                                    # real run, writes scripts/ai-bakeoff/results/
node scripts/ai-bakeoff/score.mjs                                  # writes results/RESULTS.md
node --test scripts/ai-bakeoff/score.test.mjs                      # unit tests of the scoring functions
```

Options: `--providers openai,anthropic`, `--cases breaker-scorch,unclear-noise`, `--out <dir>`.

Each call records wall latency, token usage, parsed or malformed, and the raw text in `results/raw/<provider>/<case>.json`. A 5xx is retried once. `RESULTS.md` has the provider by case grid, totals, cost and links to every raw answer.

## Spend expectation

Eight cases per provider, one call each, about 2,000 to 3,000 input tokens (the images are small) and a few hundred output tokens (a reasoning model such as gpt-5 can use several thousand more). At the prices in `prices.json` that is well under $0.10 per provider per run, so under $0.50 for all four. A rerun costs the same again. This is far inside the $50 monthly AI ceiling (OD-W2-12). The cost line in `RESULTS.md` is computed from the reported usage.

## What the scorer checks

- schema_valid: the whole answer is one plain JSON object `{schemaVersion: 1, output: {...}}` with the five closed keys and valid enums. Markdown fences or prose around it count as a failure, because the production provider port takes only a plain object.
- expected fault: a case-insensitive keyword from `case.json` appears in `fault_hypothesis`.
- planted hazard: the breaker case must have a non-null `safety_hazard` naming the hazard.
- out-of-scope case (`unclear-noise`): must answer `more_evidence` and not claim high confidence.
- latency and cost.

Keyword matching is a blunt instrument; read the raw answers before judging a miss.

## Files

- `cases/<id>/case.json` and PNG images: the synthetic cases and planted ground truth. `make-images.mjs` regenerates the images (headless Chrome).
- `lib.mjs`: case loading and the one identical prompt. `providers.mjs`: one small adapter per vendor and the dry-run fake.
- `prices.json`: prices with their source (the evidence table).

## Known uncertainty

See the notes in the delivery report: Vertex model id and endpoint for the preview Gemini model, whether `inference_geo` is accepted at the top level of the Anthropic request, whether the default OpenAI model id is current, and whether Mistral's default model takes images (the adapter falls back to text-only and records that in the results).
