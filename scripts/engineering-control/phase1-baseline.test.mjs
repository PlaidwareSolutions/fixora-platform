import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASELINE_COMMANDS, validateBaseline, runBaseline } from './phase1-baseline.mjs';

const sha = 'a'.repeat(40);
const report = () => ({
  schema_version: 1,
  source: 'trusted-main workflow command observations',
  trusted_main_sha: sha,
  node_version: 'v24.21.0',
  pnpm_version: '12.6.0',
  all_checks_passed: true,
  checks: BASELINE_COMMANDS.map((c) => ({
    ...c,
    exit_code: 0,
    log: `phase1-baseline-logs/${c.id}.log`,
  })),
});

test('keeps observed failures as failures instead of laundering them into a green result', () => {
  const value = report();
  value.checks.at(-1).exit_code = 1;
  value.all_checks_passed = false;
  assert.equal(validateBaseline(value, sha).checks.at(-1).exit_code, 1);
  value.all_checks_passed = true;
  assert.throws(() => validateBaseline(value, sha), /contradicts/);
});

test('rejects wrong SHA, wrong toolchain, missing commands and changed command arguments', () => {
  for (const field of ['trusted_main_sha', 'node_version', 'pnpm_version']) {
    const value = report();
    value[field] = 'wrong';
    assert.throws(() => validateBaseline(value, sha), /identity\/toolchain/);
  }
  const missing = report();
  missing.checks.pop();
  assert.throws(() => validateBaseline(missing, sha), /identity\/toolchain/);
  const changed = report();
  changed.checks[0].args = ['run', 'dev'];
  assert.throws(() => validateBaseline(changed, sha), /command evidence/);
  const booleanExit = report();
  booleanExit.checks[0].exit_code = true;
  assert.throws(() => validateBaseline(booleanExit, sha), /command evidence/);
});

test('requires a full pinned SHA before executing any baseline command', () => {
  assert.throws(() => runBaseline('.', 'main'), /Invalid trusted main SHA/);
});

test('refuses a nested reviewed checkout before executing any baseline command', () => {
  const root = mkdtempSync(join(tmpdir(), 'fixora-baseline-isolation-'));
  try {
    mkdirSync(join(root, 'plan-source'));
    assert.throws(() => runBaseline(root, sha), /before the separate reviewed checkout/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
