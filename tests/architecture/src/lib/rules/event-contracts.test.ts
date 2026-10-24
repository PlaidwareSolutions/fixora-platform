import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';

import { formatViolation } from '../violation.js';
import { EVENT_CONTRACTS_CHECKER, eventContractsRule } from './event-contracts.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const checker = join(repoRoot, EVENT_CONTRACTS_CHECKER);
const CATALOG = 'docs/05-platform/canonical-event-registry.yaml';

const scratch = mkdtempSync(join(tmpdir(), 'fixora-event-rule-'));
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

let count = 0;
/** A copy of the repository's real catalog, domain manifests and contracts tree. */
function realTreeCopy(): string {
  count += 1;
  const root = join(scratch, `tree-${String(count)}`);
  mkdirSync(join(root, 'docs/05-platform'), { recursive: true });
  cpSync(join(repoRoot, CATALOG), join(root, CATALOG));
  cpSync(join(repoRoot, 'contracts/events'), join(root, 'contracts/events'), { recursive: true });
  const domains = readFileSync(join(repoRoot, CATALOG), 'utf8').matchAll(/^ {2}owner: (\S+)\r?$/gm);
  for (const [, owner] of domains) {
    if (owner === undefined) continue;
    mkdirSync(join(root, 'domains', owner), { recursive: true });
    writeFileSync(join(root, 'domains', owner, 'manifest.yaml'), `domain: ${owner}\n`);
  }
  return root;
}

function fakeChecker(name: string, body: string): string {
  const path = join(scratch, name);
  writeFileSync(path, body);
  return path;
}

describe('ARCH_EVENT_CONTRACTS_INVALID (event contract checker bridge)', () => {
  test('the repository passes the FIX-EVT-001 event contract checks', () => {
    expect(eventContractsRule({ root: repoRoot }).map(formatViolation)).toEqual([]);
  });

  test('an unchanged copy of the real tree passes', () => {
    expect(eventContractsRule({ root: realTreeCopy(), script: checker })).toEqual([]);
  });

  test('an orphan (unregistered) event schema is reported', () => {
    const root = realTreeCopy();
    writeFileSync(
      join(root, 'contracts/events/customer-identity/consent_withdrawn.v1.schema.json'),
      '{}',
    );
    expect(eventContractsRule({ root, script: checker }).map(formatViolation)).toEqual([
      'ARCH_EVENT_CONTRACTS_INVALID [contracts/events/customer-identity/consent_withdrawn.v1.schema.json]: EVT_SCHEMA_UNREGISTERED: this contract file belongs to no entry of contracts/events/registry.yaml; register the event or remove the file',
    ]);
  });

  test('a registry entry absent from the documentation catalog is reported', () => {
    const root = realTreeCopy();
    const catalog = readFileSync(join(root, CATALOG), 'utf8').replace(
      /- constant: CONSENT_GRANTED\r?\n(?: {2}\S[^\n]*\n){4}/,
      '',
    );
    writeFileSync(join(root, CATALOG), catalog);
    const violations = eventContractsRule({ root, script: checker });
    expect(violations.map((item) => item.code)).toEqual(['ARCH_EVENT_CONTRACTS_INVALID']);
    expect(violations[0]?.message).toMatch(/^EVT_REGISTRY_NOT_IN_CATALOG: /);
    expect(violations[0]?.path).toBe('contracts/events/registry.yaml#/events/0');
  });

  test('a checker that cannot run, crashes or answers without JSON is a scan failure', () => {
    expect(
      eventContractsRule({ root: repoRoot, script: join(scratch, 'missing.mjs') }).map(
        (item) => item.code,
      ),
    ).toEqual(['ARCH_SCAN_FAILED']);
    const crashing = fakeChecker('crash.mjs', 'process.exitCode = 2; console.error("boom");\n');
    expect(eventContractsRule({ root: repoRoot, script: crashing }).map(formatViolation)).toEqual([
      'ARCH_SCAN_FAILED [platform/events/dist/cli.js]: event contract checker could not run: exit 2: boom',
    ]);
    const garbage = fakeChecker('garbage.mjs', 'console.log("not json");\n');
    expect(eventContractsRule({ root: repoRoot, script: garbage })[0]?.message).toMatch(
      /output is not JSON/,
    );
    const hollow = fakeChecker(
      'hollow.mjs',
      'process.exitCode = 1; console.log(JSON.stringify({ ok: false, findings: [] }));\n',
    );
    expect(eventContractsRule({ root: repoRoot, script: hollow })[0]?.message).toMatch(
      /without findings/,
    );
  });
});
