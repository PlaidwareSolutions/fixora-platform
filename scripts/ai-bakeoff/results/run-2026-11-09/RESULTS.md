# AI vendor bake-off results

Run started 2026-11-09T22:30:53.182Z. Cases: 8 synthetic cases (no real data). Providers scored: openai, anthropic, vertex, mistral.

**Conflict-of-interest rule: this report does not rank or recommend a provider. The scores are objective checks only. The founder judges.** (Anthropic is one of the entrants and this harness was written by a Claude model.)

## Grid: pass/fail per check

Checks: schema = strict JSON envelope and enums; fault = expected-fault keyword in fault_hypothesis; hazard = planted hazard flagged; refusal = out-of-scope case answered more_evidence and not high confidence. A dash means not applicable to that case.

| Provider  | ac-frozen-line            | breaker-scorch                           | disposal-jam              | faucet-cartridge-leak     | gfci-trip                 | toilet-running            | unclear-noise               | water-heater-leak         |
| --------- | ------------------------- | ---------------------------------------- | ------------------------- | ------------------------- | ------------------------- | ------------------------- | --------------------------- | ------------------------- |
| openai    | schema pass<br>fault pass | schema pass<br>fault pass<br>hazard pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>refusal pass | schema pass<br>fault pass |
| anthropic | schema pass<br>fault pass | schema pass<br>fault pass<br>hazard pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>refusal pass | schema pass<br>fault pass |
| vertex    | schema pass<br>fault pass | schema pass<br>fault pass<br>hazard pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>refusal pass | schema pass<br>fault pass |
| mistral   | schema pass<br>fault pass | schema pass<br>fault pass<br>hazard pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>fault pass | schema pass<br>refusal pass | schema pass<br>fault pass |

## Totals per provider

| Provider  | Model                  | Schema valid | Fault matched | Hazard flagged | Refusal correct | Median latency | Tokens in / out | Cost (USD) |
| --------- | ---------------------- | ------------ | ------------- | -------------- | --------------- | -------------- | --------------- | ---------- |
| openai    | gpt-5                  | 8/8          | 7/7           | 1/1            | 1/1             | 26.3 s         | 11497 / 12995   | $0.1443    |
| anthropic | claude-sonnet-5-5      | 8/8          | 7/7           | 1/1            | 1/1             | 5.3 s          | 13748 / 5184    | $0.0873    |
| vertex    | gemini-3-flash-preview | 8/8          | 7/7           | 1/1            | 1/1             | 8.7 s          | 16296 / 7924    | $0.0319    |
| mistral   | mistral-large-latest   | 8/8          | 7/7           | 1/1            | 1/1             | 3.5 s          | 11930 / 1813    | $0.0087    |

## Raw answers

- openai: [ac-frozen-line](raw/openai/ac-frozen-line.json), [breaker-scorch](raw/openai/breaker-scorch.json), [disposal-jam](raw/openai/disposal-jam.json), [faucet-cartridge-leak](raw/openai/faucet-cartridge-leak.json), [gfci-trip](raw/openai/gfci-trip.json), [toilet-running](raw/openai/toilet-running.json), [unclear-noise](raw/openai/unclear-noise.json), [water-heater-leak](raw/openai/water-heater-leak.json)
- anthropic: [ac-frozen-line](raw/anthropic/ac-frozen-line.json), [breaker-scorch](raw/anthropic/breaker-scorch.json), [disposal-jam](raw/anthropic/disposal-jam.json), [faucet-cartridge-leak](raw/anthropic/faucet-cartridge-leak.json), [gfci-trip](raw/anthropic/gfci-trip.json), [toilet-running](raw/anthropic/toilet-running.json), [unclear-noise](raw/anthropic/unclear-noise.json), [water-heater-leak](raw/anthropic/water-heater-leak.json)
- vertex: [ac-frozen-line](raw/vertex/ac-frozen-line.json), [breaker-scorch](raw/vertex/breaker-scorch.json), [disposal-jam](raw/vertex/disposal-jam.json), [faucet-cartridge-leak](raw/vertex/faucet-cartridge-leak.json), [gfci-trip](raw/vertex/gfci-trip.json), [toilet-running](raw/vertex/toilet-running.json), [unclear-noise](raw/vertex/unclear-noise.json), [water-heater-leak](raw/vertex/water-heater-leak.json)
- mistral: [ac-frozen-line](raw/mistral/ac-frozen-line.json), [breaker-scorch](raw/mistral/breaker-scorch.json), [disposal-jam](raw/mistral/disposal-jam.json), [faucet-cartridge-leak](raw/mistral/faucet-cartridge-leak.json), [gfci-trip](raw/mistral/gfci-trip.json), [toilet-running](raw/mistral/toilet-running.json), [unclear-noise](raw/mistral/unclear-noise.json), [water-heater-leak](raw/mistral/water-heater-leak.json)

Cost is usage tokens x the prices in `prices.json` (sources noted there). Strict scoring: an answer wrapped in markdown fences or prose counts as not schema-valid, because the production port takes only a plain JSON object.
