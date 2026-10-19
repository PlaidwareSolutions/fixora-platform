// Existing checks on trusted main only. This collects results; it never authorizes implementation.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BASELINE_COMMANDS = Object.freeze([
  { id: 'workspace', args: ['run', 'workspace:validate'] },
  { id: 'secrets', args: ['run', 'secrets:scan'] },
  { id: 'architecture', args: ['test:architecture'] },
  { id: 'scanner_units', args: ['--filter', '@fixora/architecture-tests', 'test'] },
  { id: 'progress', args: ['exec', 'node', 'scripts/progress-metrics.mjs', '--check'] },
]);

export function validateBaseline(report, sha) {
  if (
    report?.schema_version !== 1 ||
    report.trusted_main_sha !== sha ||
    report.node_version !== 'v24.21.0' ||
    report.pnpm_version !== '12.6.0' ||
    report.source !== 'trusted-main workflow command observations' ||
    !Array.isArray(report.checks) ||
    report.checks.length !== BASELINE_COMMANDS.length
  ) {
    throw new Error('Invalid pinned baseline identity/toolchain');
  }
  for (const [index, command] of BASELINE_COMMANDS.entries()) {
    const result = report.checks[index];
    if (
      result?.id !== command.id ||
      JSON.stringify(result.args) !== JSON.stringify(command.args) ||
      !Number.isInteger(result.exit_code) ||
      result.exit_code < 0 ||
      result.exit_code > 255 ||
      result.log !== `phase1-baseline-logs/${command.id}.log`
    ) {
      throw new Error('Invalid or incomplete baseline command evidence');
    }
  }
  if (report.all_checks_passed !== report.checks.every((check) => check.exit_code === 0)) {
    throw new Error('Baseline pass summary contradicts results');
  }
  return report;
}

export function runBaseline(root, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new Error('Invalid trusted main SHA');
  if (existsSync(resolve(root, 'plan-source'))) {
    throw new Error('Baseline must run before the separate reviewed checkout exists');
  }
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  if (git('rev-parse', 'HEAD') !== sha) throw new Error('Baseline checkout SHA mismatch');
  git('diff', '--quiet', sha);
  git('diff', '--cached', '--quiet', sha);
  const pnpmVersion = execFileSync('pnpm', ['--version'], { cwd: root, encoding: 'utf8' }).trim();
  if (process.version !== 'v24.21.0' || pnpmVersion !== '12.6.0') {
    throw new Error('Baseline requires Node 24.21.0 and pnpm 12.6.0');
  }
  mkdirSync(resolve(root, 'phase1-baseline-logs'), { recursive: true });
  const checks = BASELINE_COMMANDS.map((command) => {
    const result = spawnSync('pnpm', command.args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 240_000,
      maxBuffer: 8_000_000,
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: '1' },
    });
    const log = `phase1-baseline-logs/${command.id}.log`;
    writeFileSync(
      resolve(root, log),
      (result.stdout ?? '') +
        (result.stderr ?? '') +
        (result.error ? `\nCommand error: ${result.error.code ?? 'unknown'}\n` : ''),
    );
    return { id: command.id, args: command.args, exit_code: result.status ?? 255, log };
  });
  const report = {
    schema_version: 1,
    source: 'trusted-main workflow command observations',
    trusted_main_sha: sha,
    node_version: process.version,
    pnpm_version: pnpmVersion,
    workflow_run_id: process.env.GITHUB_RUN_ID ?? null,
    checks,
    all_checks_passed: checks.every((check) => check.exit_code === 0),
    limitations: ['Existing checks only; proposed Phase 2 rules and fixtures do not exist.'],
  };
  validateBaseline(report, sha);
  writeFileSync(resolve(root, 'phase1-baseline.json'), JSON.stringify(report, null, 2) + '\n');
  for (const check of checks) console.log(`${check.id}: exit ${check.exit_code}`);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runBaseline(process.cwd(), process.argv[2]);
}
