import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';

import { makeFixture, removeFixture } from './test-support/fixture.js';
import { WORKSPACE_VALIDATOR, workspaceValidatorRule } from './validator.js';
import { formatViolation } from './violation.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
const scratch = mkdtempSync(join(tmpdir(), 'fixora-validator-'));
const roots: string[] = [];
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
  for (const root of roots) removeFixture(root);
});

function fakeValidator(name: string, body: string): string {
  const path = join(scratch, name);
  writeFileSync(path, body);
  return path;
}

describe('ARCH_WORKSPACE_INVALID (workspace validator bridge)', () => {
  test('the repository passes the FIX-REPO-001 to FIX-REPO-004 validator', () => {
    expect(workspaceValidatorRule({ root: repoRoot }).map(formatViolation)).toEqual([]);
  });

  test('a workspace the validator rejects yields one ARCH_WORKSPACE_INVALID per finding', () => {
    const root = makeFixture();
    roots.push(root);
    const violations = workspaceValidatorRule({
      root,
      script: join(repoRoot, WORKSPACE_VALIDATOR),
    });
    expect(violations.length).toBeGreaterThan(0);
    expect(new Set(violations.map((item) => item.code))).toEqual(
      new Set(['ARCH_WORKSPACE_INVALID']),
    );
    expect(violations.every((item) => /^REPO_[A-Z_]+: /.test(item.message))).toBe(true);
  });

  test('a validator that cannot run, crashes or answers without JSON is a scan failure', () => {
    const missing = workspaceValidatorRule({
      root: repoRoot,
      script: join(scratch, 'missing.mjs'),
    });
    expect(missing.map((item) => item.code)).toEqual(['ARCH_SCAN_FAILED']);

    const crashing = fakeValidator('crash.mjs', 'process.exitCode = 2; console.error("boom");\n');
    expect(
      workspaceValidatorRule({ root: repoRoot, script: crashing }).map(formatViolation),
    ).toEqual([
      'ARCH_SCAN_FAILED [scripts/validate-workspace.mjs]: workspace validator could not run: exit 2: boom',
    ]);

    const garbage = fakeValidator('garbage.mjs', 'console.log("not json");\n');
    expect(workspaceValidatorRule({ root: repoRoot, script: garbage })[0]?.message).toMatch(
      /output is not JSON/,
    );

    const shapeless = fakeValidator(
      'shapeless.mjs',
      'console.log(JSON.stringify({ fine: true }));\n',
    );
    expect(workspaceValidatorRule({ root: repoRoot, script: shapeless })[0]?.message).toMatch(
      /no "ok" flag/,
    );

    const hollow = fakeValidator(
      'hollow.mjs',
      'process.exitCode = 1; console.log(JSON.stringify({ ok: false, findings: [] }));\n',
    );
    expect(workspaceValidatorRule({ root: repoRoot, script: hollow })[0]?.message).toMatch(
      /without findings/,
    );
  });

  test('findings are mapped with their code, message and path', () => {
    const script = fakeValidator(
      'findings.mjs',
      'process.exitCode = 1; console.log(JSON.stringify({ ok: false, findings: [{ code: "REPO_X", message: "bad", path: "p.json" }, { code: "REPO_Y", message: "worse" }] }));\n',
    );
    expect(workspaceValidatorRule({ root: repoRoot, script }).map(formatViolation)).toEqual([
      'ARCH_WORKSPACE_INVALID [p.json]: REPO_X: bad',
      'ARCH_WORKSPACE_INVALID: REPO_Y: worse',
    ]);
  });
});
