import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { validateDocument, checkPlanningDocs } from './check-planning-docs.mjs';
function withFixture(fn) {
  const root = mkdtempSync(join(tmpdir(), 'fixora-planning-'));
  try {
    mkdirSync(join(root, 'docs/implementation'), { recursive: true });
    mkdirSync(join(root, 'docs/adr'), { recursive: true });
    const put = (file, text) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    fn({ root, put });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
test('validates well formed plan and proposed ADR', () =>
  withFixture(({ root, put }) => {
    put('docs/implementation/FIX-PLAT-008-plan.md', '# Plan\n');
    put('docs/adr/example.md', '# Decision\n**Status:** Proposed\n');
    assert.equal(checkPlanningDocs(root).length, 2);
  }));
test('rejects unresolved conflict markers', () =>
  withFixture(({ root, put }) => {
    const p = 'docs/implementation/example.md';
    put(p, '# Plan\n<<<<<<< branch\n');
    assert.throws(() => validateDocument(root, p), /conflict marker/);
  }));
test('rejects ambiguous ADR status', () =>
  withFixture(({ root, put }) => {
    const p = 'docs/adr/example.md';
    put(p, '# ADR\n**Status:** Proposed\n**Status:** Accepted\n');
    assert.throws(() => validateDocument(root, p), /ADR status/);
  }));
test('rejects relative link escape', () =>
  withFixture(({ root, put }) => {
    const p = 'docs/implementation/example.md';
    put(p, '# Plan\n[x](../../../etc/passwd)\n');
    assert.throws(() => validateDocument(root, p), /escapes repository/);
  }));
test('rejects non-UTF8', () =>
  withFixture(({ root, put }) => {
    const p = 'docs/implementation/example.md';
    put(p, Buffer.from([35, 32, 65, 10, 255]));
    assert.throws(() => validateDocument(root, p), /invalid UTF-8/);
  }));
