#!/usr/bin/env node
// Runs every provider adapter against every case with one identical prompt and saves raw answers.
// Usage: node scripts/ai-bakeoff/run.mjs [--dry-run] [--out <dir>] [--providers openai,anthropic] [--cases id,id]
// Keys come ONLY from environment variables. A missing key skips that provider (never an error).
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HERE, loadCases, buildPrompt } from './lib.mjs';
import { REAL_PROVIDERS, fake, HttpError } from './providers.mjs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);

const dryRun = flag('--dry-run');
const outDir = resolve(opt('--out') ?? join(HERE, dryRun ? 'results-dry-run' : 'results'));
const onlyProviders = opt('--providers')?.split(',');
const onlyCases = opt('--cases')?.split(',');

async function callWithRetry(provider, prompt, testCase) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await provider.call(prompt, testCase);
    } catch (err) {
      if (attempt === 1 && err instanceof HttpError && err.status >= 500) continue; // retry once on 5xx
      throw err;
    }
  }
}

const providers = (dryRun ? [fake] : REAL_PROVIDERS).filter(
  (p) => !onlyProviders || onlyProviders.includes(p.name),
);
const cases = loadCases().filter((c) => !onlyCases || onlyCases.includes(c.id));

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, 'raw'), { recursive: true });

const meta = {
  dryRun,
  startedAt: new Date().toISOString(),
  cases: cases.map((c) => c.id),
  providers: [],
  skipped: [],
};

for (const provider of providers) {
  if (!provider.available()) {
    const line = `SKIP ${provider.name}: ${provider.needs.join(' + ')} not set in the environment`;
    console.log(line);
    meta.skipped.push({ provider: provider.name, reason: line });
    continue;
  }
  meta.providers.push({ provider: provider.name, model: provider.model() });
  mkdirSync(join(outDir, 'raw', provider.name), { recursive: true });
  for (const testCase of cases) {
    const prompt = buildPrompt(testCase);
    const started = performance.now();
    const record = { provider: provider.name, model: provider.model(), case: testCase.id, dryRun };
    try {
      const result = await callWithRetry(provider, prompt, testCase);
      record.latencyMs = Math.round(performance.now() - started);
      record.usage = result.usage;
      record.rawText = result.text;
      record.limitation = result.limitation ?? null;
      record.error = null;
    } catch (err) {
      record.latencyMs = Math.round(performance.now() - started);
      record.usage = { inputUnits: 0, outputUnits: 0 };
      record.rawText = '';
      record.limitation = null;
      record.error =
        err instanceof HttpError ? `${err.message}: ${err.body}` : String(err?.message ?? err);
    }
    // Quick parsed-or-malformed flag (the scorer is the authority).
    try {
      JSON.parse(record.rawText);
      record.parsed = true;
    } catch {
      record.parsed = false;
    }
    writeFileSync(
      join(outDir, 'raw', provider.name, `${testCase.id}.json`),
      JSON.stringify(record, null, 2) + '\n',
    );
    console.log(
      `${provider.name} x ${testCase.id}: ${record.error ? 'ERROR ' + record.error.slice(0, 80) : record.parsed ? 'parsed' : 'MALFORMED'} ${record.latencyMs}ms in=${record.usage.inputUnits} out=${record.usage.outputUnits}${record.limitation ? ' [' + record.limitation + ']' : ''}`,
    );
  }
}
writeFileSync(join(outDir, 'run.json'), JSON.stringify(meta, null, 2) + '\n');
console.log(
  `\nWrote ${outDir}. Next: node scripts/ai-bakeoff/score.mjs${dryRun ? ' --dir ' + outDir : ''}`,
);
