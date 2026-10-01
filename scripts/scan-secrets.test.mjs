/**
 * FIX-SEC-001 scanner tests: one positive run against the real repository index, temporary git
 * repositories with deliberately offending files for every finding code, fail-closed conditions,
 * and the guarantee that no output ever contains a matched value. Offending values are assembled
 * at runtime, never written as literals here.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { CLEAN_MESSAGE, formatFinding, scanContent, scanIndex, scanPath } from './scan-secrets.mjs';
import { SAMPLES } from './test-support/secret-samples.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const scannerPath = join(here, 'scan-secrets.mjs');

const codes = (outcome) => outcome.findings.map((finding) => finding.code);

function git(root, args) {
  execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A temporary git repository with `files` added to the index (not committed). */
function makeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'fixora-secrets-'));
  git(root, ['init', '-q']);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  git(root, ['add', '-f', '--', ...Object.keys(files)]);
  return root;
}

function run(args) {
  return spawnSync(process.execPath, [scannerPath, ...args], { encoding: 'utf8' });
}

const cleanFiles = {
  'README.md': '# fixture\n',
  '.env.example': '# template\nAPP_ENV=\nPUBLIC_APP_ENV=\n',
  'src/index.ts': "export const value = 'ok';\n",
};

describe('FIX-SEC-001 tracked-file secret scanner', () => {
  const roots = [];
  const repo = (files) => {
    const root = makeRepo(files);
    roots.push(root);
    return root;
  };
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  test('the real repository index passes', () => {
    const outcome = scanIndex(repoRoot);
    assert.deepEqual(outcome.findings, []);
    assert.equal(outcome.ok, true);
    assert.ok(outcome.files > 100);
  });

  test('a clean temporary repository passes through the command line', () => {
    const root = repo(cleanFiles);
    const result = run(['--root', root]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(CLEAN_MESSAGE));
  });

  test('a tracked .env file and a key file are rejected by name', () => {
    const root = repo({
      ...cleanFiles,
      '.env': 'APP_ENV=development\n',
      'apps/api/.env.local': '# local\n',
      'certs/server.pem': 'not key material\n',
    });
    const outcome = scanIndex(root);
    assert.deepEqual(codes(outcome).sort(), [
      'SECRET_ENV_FILE_TRACKED',
      'SECRET_ENV_FILE_TRACKED',
      'SECRET_KEY_FILE_TRACKED',
    ]);
    assert.deepEqual(scanPath('.env.example'), []);
  });

  test('a template with a value or a build-time key is rejected with its line', () => {
    const root = repo({
      ...cleanFiles,
      'apps/web/.env.example': '# header\nAPP_ENV=development\nNEXT_PUBLIC_API_URL=\n',
    });
    const outcome = scanIndex(root);
    assert.deepEqual(
      outcome.findings.map((finding) => [finding.code, finding.path, finding.line]),
      [
        ['SECRET_TEMPLATE_VALUE', 'apps/web/.env.example', 2],
        ['SECRET_TEMPLATE_BUILD_TIME_KEY', 'apps/web/.env.example', 3],
      ],
    );
    assert.ok(!JSON.stringify(outcome).includes('development'));
  });

  test('every governed content pattern is rejected in a tracked file, with path and line', () => {
    for (const [name, sample] of Object.entries(SAMPLES)) {
      const root = repo({
        ...cleanFiles,
        'src/leak.ts': `const a = 1;\nconst leak = '${sample}';\n`,
      });
      const outcome = scanIndex(root);
      assert.equal(outcome.findings.length, 1, name);
      assert.equal(outcome.findings[0].path, 'src/leak.ts');
      assert.equal(outcome.findings[0].line, 2);
      assert.equal(outcome.findings[0].name, name);
      assert.equal(outcome.ok, false);
    }
  });

  test('neither the JSON result nor the human output contains the matched value or line', () => {
    const sample = SAMPLES['GitHub token'];
    const root = repo({ ...cleanFiles, 'notes.md': `line one\nthe token is ${sample} here\n` });
    const json = run(['--root', root, '--json']);
    assert.equal(json.status, 1);
    assert.ok(!json.stdout.includes(sample));
    assert.ok(!json.stdout.includes('the token is'));
    const human = run(['--root', root]);
    assert.equal(human.status, 1);
    assert.ok(!human.stderr.includes(sample));
    assert.ok(!human.stderr.includes('the token is'));
    assert.match(human.stderr, /SECRET_PROVIDER_TOKEN \[notes\.md:2\] GitHub token/);
    assert.match(human.stderr, /1 finding\(s\)/);
    assert.equal(
      formatFinding({ code: 'SECRET_KEY_FILE_TRACKED', path: 'a.pem', name: 'key' }),
      'SECRET_KEY_FILE_TRACKED [a.pem] key',
    );
  });

  test('binary content is skipped safely and counted', () => {
    const sample = SAMPLES['AWS access key identifier'];
    const root = repo({
      ...cleanFiles,
      'assets/blob.bin': Buffer.concat([
        Buffer.from([0x89, 0x50, 0x00, 0x47]),
        Buffer.from(sample),
      ]),
    });
    const outcome = scanIndex(root);
    assert.deepEqual(outcome.findings, []);
    assert.equal(outcome.binarySkipped, 1);
    assert.equal(outcome.files, 4);
  });

  test('a directory that is not a git repository fails closed', () => {
    const root = mkdtempSync(join(tmpdir(), 'fixora-secrets-nogit-'));
    roots.push(root);
    const outcome = scanIndex(root);
    assert.deepEqual(codes(outcome), ['SECRET_SCAN_FAILED']);
    assert.equal(outcome.failed, true);
    const result = run(['--root', root]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /SECRET_SCAN_FAILED/);
  });

  test('an indexed file missing from the working tree fails closed', () => {
    const root = repo(cleanFiles);
    rmSync(join(root, 'src/index.ts'));
    const outcome = scanIndex(root);
    assert.deepEqual(
      outcome.findings.map((finding) => [finding.code, finding.path]),
      [['SECRET_SCAN_FAILED', 'src/index.ts']],
    );
    assert.equal(run(['--root', root]).status, 2);
  });

  test('scanContent applies template rules only to templates', () => {
    assert.deepEqual(scanContent('src/x.ts', 'APP_ENV=development\n'), []);
    assert.equal(
      scanContent('.env.example', 'APP_ENV=development\n')[0].code,
      'SECRET_TEMPLATE_VALUE',
    );
  });

  test('--help prints usage and an unknown option is an error', () => {
    assert.equal(run(['--help']).status, 0);
    assert.equal(run(['--bogus']).status, 2);
  });
});
