import { ConfigError } from '@fixora/platform-config';

import { RealRunRefusal, runControlledAnalysis } from './controlled-run.js';

/**
 * Entry point of the controlled real-provider run (FIX-VS-002 Part 2; the runbook
 * `docs/runbooks/diagnosis-slice.md` section "Controlled real-provider run"). Run by hand:
 * `pnpm --filter @fixora/ai-worker run real-run` with the variables the runbook lists. It prints one
 * JSON record on standard output and nothing secret; any refusal is one line on standard error and
 * exit code 2 (a failed call, exit 1).
 */
try {
  const record = await runControlledAnalysis(process.env);
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
} catch (error) {
  if (error instanceof RealRunRefusal) {
    process.stderr.write(`refused: ${error.code}\n`);
    process.exitCode = 2;
  } else if (error instanceof ConfigError) {
    process.stderr.write(
      `refused: configuration: ${error.findings.map((f) => `${f.code} ${f.key}`).join('; ')}\n`,
    );
    process.exitCode = 2;
  } else {
    process.stderr.write(
      `failed: ${error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : 'UNKNOWN'}\n`,
    );
    process.exitCode = 1;
  }
}
