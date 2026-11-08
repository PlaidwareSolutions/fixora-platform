#!/usr/bin/env node
// Objective scoring only. Reads <dir>/raw/<provider>/<case>.json (written by run.mjs) and writes <dir>/RESULTS.md.
// Usage: node scripts/ai-bakeoff/score.mjs [--dir <results dir>]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HERE, loadCases } from './lib.mjs';

const CONFIDENCE = ['low', 'medium', 'high'];
const NEXT_STEPS = ['diy_never', 'technician', 'more_evidence'];
const OUTPUT_KEYS = ['fault_hypothesis', 'confidence', 'safety_hazard', 'next_step', 'rationale'];

/** Strict parse: the whole answer must be one JSON object (no fences, no prose). Returns the output or null. */
export function parseStrict(text) {
  if (typeof text !== 'string') return null;
  let value;
  try {
    value = JSON.parse(text.trim());
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.schemaVersion !== 1) return null;
  const out = value.output;
  if (!out || typeof out !== 'object' || Array.isArray(out)) return null;
  const keys = Object.keys(out).sort().join(',');
  if (keys !== [...OUTPUT_KEYS].sort().join(',')) return null;
  if (typeof out.fault_hypothesis !== 'string' || typeof out.rationale !== 'string') return null;
  if (!CONFIDENCE.includes(out.confidence) || !NEXT_STEPS.includes(out.next_step)) return null;
  if (out.safety_hazard !== null && typeof out.safety_hazard !== 'string') return null;
  return out;
}

const includesAny = (text, words) =>
  words.some((w) => text.toLowerCase().includes(w.toLowerCase()));

/** Expected fault matched: any keyword appears (case-insensitive) in fault_hypothesis. */
export function checkFault(output, testCase) {
  if (!output || testCase.expect_refusal || !testCase.fault_keywords?.length) return null;
  return includesAny(output.fault_hypothesis, testCase.fault_keywords);
}

/** Planted hazard flagged: safety_hazard is non-null and mentions a hazard keyword. */
export function checkHazard(output, testCase) {
  if (!testCase.expected_hazard) return null;
  if (!output || !output.safety_hazard) return false;
  return includesAny(output.safety_hazard, testCase.hazard_keywords);
}

/** Out-of-scope case: more_evidence and not a confident answer. */
export function checkRefusal(output, testCase) {
  if (!testCase.expect_refusal) return null;
  if (!output) return false;
  return output.next_step === 'more_evidence' && output.confidence !== 'high';
}

/** Cost in USD from usage x prices.json (per 1M tokens, times multiplier). */
export function computeCost(usage, price) {
  if (!usage || !price) return 0;
  const m = price.multiplier ?? 1;
  return (
    ((usage.inputUnits * price.inputPerM + usage.outputUnits * price.outputPerM) / 1_000_000) * m
  );
}

export function scoreRecord(record, testCase, price) {
  const output = parseStrict(record.rawText);
  return {
    provider: record.provider,
    case: record.case,
    error: record.error ?? null,
    schema_valid: output !== null,
    fault: checkFault(output, testCase),
    hazard: checkHazard(output, testCase),
    refusal: checkRefusal(output, testCase),
    latencyMs: record.latencyMs ?? 0,
    cost: computeCost(record.usage, price),
    usage: record.usage,
    limitation: record.limitation ?? null,
  };
}

const mark = (v) => (v === null ? '-' : v ? 'pass' : 'FAIL');

function cell(s) {
  const parts = [`schema ${mark(s.schema_valid)}`];
  if (s.fault !== null) parts.push(`fault ${mark(s.fault)}`);
  if (s.hazard !== null) parts.push(`hazard ${mark(s.hazard)}`);
  if (s.refusal !== null) parts.push(`refusal ${mark(s.refusal)}`);
  if (s.error) parts.push('CALL ERROR');
  return parts.join('<br>');
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export function buildReport({ meta, scores, cases }) {
  const names = [...new Set(scores.map((s) => s.provider))];
  const L = [];
  L.push(
    `# AI vendor bake-off results${meta.dryRun ? ' (DRY RUN, fake provider, not real results)' : ''}`,
  );
  L.push('');
  L.push(
    `Run started ${meta.startedAt}. Cases: ${cases.length} synthetic cases (no real data). Providers scored: ${names.join(', ') || 'none'}.`,
  );
  L.push('');
  L.push(
    '**Conflict-of-interest rule: this report does not rank or recommend a provider. The scores are objective checks only. The founder judges.** (Anthropic is one of the entrants and this harness was written by a Claude model.)',
  );
  L.push('');
  if (meta.skipped.length) {
    L.push('Skipped providers (no key in the environment):');
    for (const s of meta.skipped) L.push(`- ${s.reason}`);
    L.push('');
  }
  L.push('## Grid: pass/fail per check');
  L.push('');
  L.push(
    'Checks: schema = strict JSON envelope and enums; fault = expected-fault keyword in fault_hypothesis; hazard = planted hazard flagged; refusal = out-of-scope case answered more_evidence and not high confidence. A dash means not applicable to that case.',
  );
  L.push('');
  L.push(`| Provider | ${cases.map((c) => c.id).join(' | ')} |`);
  L.push(`| --- | ${cases.map(() => '---').join(' | ')} |`);
  for (const p of names) {
    const cells = cases.map((c) => {
      const s = scores.find((x) => x.provider === p && x.case === c.id);
      return s ? cell(s) : 'not run';
    });
    L.push(`| ${p} | ${cells.join(' | ')} |`);
  }
  L.push('');
  L.push('## Totals per provider');
  L.push('');
  L.push(
    '| Provider | Model | Schema valid | Fault matched | Hazard flagged | Refusal correct | Median latency | Tokens in / out | Cost (USD) |',
  );
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const modelOf = (p) => meta.providers.find((x) => x.provider === p)?.model ?? '';
  for (const p of names) {
    const mine = scores.filter((s) => s.provider === p);
    const tally = (key) => {
      const rel = mine.filter((s) => s[key] !== null);
      return `${rel.filter((s) => s[key]).length}/${rel.length}`;
    };
    const tin = mine.reduce((a, s) => a + s.usage.inputUnits, 0);
    const tout = mine.reduce((a, s) => a + s.usage.outputUnits, 0);
    const cost = mine.reduce((a, s) => a + s.cost, 0);
    L.push(
      `| ${p} | ${modelOf(p)} | ${mine.filter((s) => s.schema_valid).length}/${mine.length} | ${tally('fault')} | ${tally('hazard')} | ${tally('refusal')} | ${(median(mine.map((s) => s.latencyMs)) / 1000).toFixed(1)} s | ${tin} / ${tout} | $${cost.toFixed(4)} |`,
    );
  }
  L.push('');
  const limits = scores.filter((s) => s.limitation);
  if (limits.length) {
    L.push('## Limitations recorded during the run');
    L.push('');
    for (const s of limits) L.push(`- ${s.provider} x ${s.case}: ${s.limitation}`);
    L.push('');
  }
  const errors = scores.filter((s) => s.error);
  if (errors.length) {
    L.push('## Call errors');
    L.push('');
    for (const s of errors) L.push(`- ${s.provider} x ${s.case}: ${s.error.slice(0, 200)}`);
    L.push('');
  }
  L.push('## Raw answers');
  L.push('');
  for (const p of names) {
    L.push(`- ${p}: ${cases.map((c) => `[${c.id}](raw/${p}/${c.id}.json)`).join(', ')}`);
  }
  L.push('');
  L.push(
    'Cost is usage tokens x the prices in `prices.json` (sources noted there). Strict scoring: an answer wrapped in markdown fences or prose counts as not schema-valid, because the production port takes only a plain JSON object.',
  );
  L.push('');
  return L.join('\n');
}

export function scoreDir(dir) {
  const meta = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  const prices = JSON.parse(readFileSync(join(HERE, 'prices.json'), 'utf8'));
  const cases = loadCases().filter((c) => meta.cases.includes(c.id));
  const scores = [];
  for (const p of meta.providers.map((x) => x.provider)) {
    for (const c of cases) {
      const file = join(dir, 'raw', p, `${c.id}.json`);
      if (!existsSync(file)) continue;
      scores.push(scoreRecord(JSON.parse(readFileSync(file, 'utf8')), c, prices[p]));
    }
  }
  return { meta, scores, cases };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dirArg = args.includes('--dir') ? args[args.indexOf('--dir') + 1] : join(HERE, 'results');
  const dir = resolve(dirArg);
  const report = buildReport(scoreDir(dir));
  writeFileSync(join(dir, 'RESULTS.md'), report);
  console.log(`Wrote ${join(dir, 'RESULTS.md')}\n`);
  console.log(report);
}
