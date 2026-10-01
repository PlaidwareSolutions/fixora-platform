/**
 * FIX-SEC-001 bundle inspection tests: temporary browser build output with and without forbidden
 * material, the baseline protection that no template can remove, fail-closed conditions, and the
 * guarantee that findings never echo content. Offending values are assembled at runtime.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  BASELINE_SERVER_KEYS,
  STATIC_OUTPUT,
  inspectBundles,
  inspectClient,
  serverKeysFor,
  webClientDirs,
} from './check-browser-bundles.mjs';
import { SAMPLES } from './test-support/secret-samples.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const scriptPath = join(here, 'check-browser-bundles.mjs');
const CLIENT = 'apps/alpha';

function write(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

/** A temporary root with one web client whose static output holds the given chunk text. */
function makeOutput({ chunk = 'console.log("clean")', rootTemplate, clientTemplate } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fixora-bundles-'));
  if (rootTemplate !== undefined) write(root, '.env.example', rootTemplate);
  if (clientTemplate !== undefined) write(root, `${CLIENT}/.env.example`, clientTemplate);
  write(root, `${CLIENT}/${STATIC_OUTPUT}/chunks/main-abc123.js`, chunk);
  write(root, `${CLIENT}/${STATIC_OUTPUT}/css/app.css`, 'body{margin:0}');
  return root;
}

const run = (args) => spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8' });
const codes = (outcome) => outcome.findings.map((finding) => [finding.code, finding.name]);

describe('FIX-SEC-001 browser-bundle inspection', () => {
  const roots = [];
  const output = (options) => {
    const root = makeOutput(options);
    roots.push(root);
    return root;
  };
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  test('the approved web clients are the five Next.js deployables', () => {
    assert.deepEqual(webClientDirs(), [
      'apps/homeowner',
      'apps/technician',
      'apps/operations',
      'apps/contractor',
      'apps/management',
    ]);
  });

  test('clean output passes, through the command line as well', () => {
    const root = output();
    const outcome = inspectBundles({ root, clients: [CLIENT] });
    assert.deepEqual(outcome.findings, []);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.clients[0].files, 2);
    const result = run(['--root', root, '--client', CLIENT]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /OK browser build output of 1 web client/);
  });

  test('a baseline server key is caught even when every template omits it', () => {
    const root = output({
      chunk: 'const x = "APP_ENV";',
      rootTemplate: '# nothing\n',
      clientTemplate: '# nothing\nPUBLIC_APP_ENV=\n',
    });
    assert.deepEqual(codes(inspectBundles({ root, clients: [CLIENT] })), [
      ['BUNDLE_SERVER_KEY', 'APP_ENV'],
    ]);
    assert.deepEqual(serverKeysFor(root, CLIENT), [...BASELINE_SERVER_KEYS].sort());
    const bare = output({ chunk: 'const x = "DATABASE_URL";' });
    assert.ok(!existsSync(join(bare, '.env.example')));
    assert.deepEqual(codes(inspectBundles({ root: bare, clients: [CLIENT] })), [
      ['BUNDLE_SERVER_KEY', 'DATABASE_URL'],
    ]);
  });

  test('a key named by a template is caught; PUBLIC_ keys and NODE_ENV are not', () => {
    const root = output({
      chunk: 'const a = "EXTRA_SERVER_KEY"; const b = "PUBLIC_APP_ENV"; const c = "NODE_ENV";',
      rootTemplate: 'APP_ENV=\nNODE_ENV=\n',
      clientTemplate: 'EXTRA_SERVER_KEY=\nPUBLIC_APP_ENV=\n',
    });
    assert.deepEqual(serverKeysFor(root, CLIENT), [
      'APP_ENV',
      'DATABASE_URL',
      'EXTRA_SERVER_KEY',
      'SERVICE_NAME',
      'SERVICE_VERSION',
    ]);
    assert.deepEqual(codes(inspectBundles({ root, clients: [CLIENT] })), [
      ['BUNDLE_SERVER_KEY', 'EXTRA_SERVER_KEY'],
    ]);
  });

  test('a key is matched as a whole word only', () => {
    const root = output({ chunk: 'const a = "PUBLIC_APP_ENV"; const b = "MY_SERVICE_NAME_X";' });
    assert.deepEqual(inspectBundles({ root, clients: [CLIENT] }).findings, []);
  });

  test('a NEXT_PUBLIC_ key in browser output is caught', () => {
    const root = output({ chunk: 'const url = process.env.NEXT_PUBLIC_API_URL;' });
    assert.deepEqual(codes(inspectBundles({ root, clients: [CLIENT] })), [
      ['BUNDLE_BUILD_TIME_KEY', 'NEXT_PUBLIC_'],
    ]);
  });

  test('governed credential material in browser output is caught and never echoed', () => {
    const sample = SAMPLES['AWS access key identifier'];
    const root = output({ chunk: `const k = "${sample}";` });
    const outcome = inspectBundles({ root, clients: [CLIENT] });
    assert.deepEqual(codes(outcome), [['BUNDLE_CREDENTIAL_MATERIAL', 'AWS access key identifier']]);
    assert.ok(!JSON.stringify(outcome).includes(sample));
    const result = run(['--root', root, '--client', CLIENT]);
    assert.equal(result.status, 1);
    assert.ok(!result.stderr.includes(sample));
    assert.match(
      result.stderr,
      /BUNDLE_CREDENTIAL_MATERIAL \[apps\/alpha\/\.next\/static\/chunks\/main-abc123\.js\] AWS access key identifier/,
    );
  });

  test('binary output files are skipped and counted', () => {
    const root = output();
    write(
      root,
      `${CLIENT}/${STATIC_OUTPUT}/media/font.woff2`,
      Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01]),
    );
    const outcome = inspectClient(root, CLIENT);
    assert.deepEqual(outcome.findings, []);
    assert.equal(outcome.binarySkipped, 1);
    assert.equal(outcome.files, 3);
  });

  test('missing browser build output fails closed with exit code 2', () => {
    const root = mkdtempSync(join(tmpdir(), 'fixora-bundles-empty-'));
    roots.push(root);
    write(root, `${CLIENT}/package.json`, '{}');
    const outcome = inspectBundles({ root, clients: [CLIENT] });
    assert.deepEqual(
      outcome.findings.map((finding) => [finding.code, finding.path]),
      [['BUNDLE_OUTPUT_MISSING', `${CLIENT}/.next/static`]],
    );
    assert.equal(outcome.failed, true);
    assert.equal(run(['--root', root, '--client', CLIENT]).status, 2);
  });

  test('the real repository output passes when it has been built', (t) => {
    const missing = webClientDirs().filter(
      (dir) => !existsSync(join(repoRoot, dir, STATIC_OUTPUT)),
    );
    if (missing.length > 0) {
      t.skip(`run pnpm build first; no browser output for ${missing.join(', ')}`);
      return;
    }
    const outcome = inspectBundles({ root: repoRoot });
    assert.deepEqual(outcome.findings, []);
    assert.equal(outcome.clients.length, 5);
  });

  test('--help prints usage and an unknown option is an error', () => {
    assert.equal(run(['--help']).status, 0);
    assert.equal(run(['--bogus']).status, 2);
  });
});
