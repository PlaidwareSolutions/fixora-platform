/**
 * FIX-SEC-001 pattern tests. Every offending value is assembled at runtime from parts (see
 * `test-support/secret-samples.mjs`), so no file contains a literal that matches a governed
 * pattern; the tracked-file scanner reads these files too.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BUILD_TIME_PREFIX,
  CONTENT_PATTERNS,
  SECRET_CODES,
  contentFindings,
  isKeyFile,
  isTemplateFile,
  isTrackedEnvFile,
  looksBinary,
  templateKeys,
  templateLineFinding,
} from './secret-patterns.mjs';
import { SAMPLES } from './test-support/secret-samples.mjs';

const join = (...parts) => parts.join('');

describe('content patterns', () => {
  test('every pattern has a sample and every sample matches exactly its pattern', () => {
    const names = CONTENT_PATTERNS.map((entry) => entry.name);
    assert.deepEqual(Object.keys(SAMPLES).sort(), [...names].sort());
    for (const [name, sample] of Object.entries(SAMPLES)) {
      const found = contentFindings(`prefix text ${sample} suffix text`);
      assert.deepEqual(
        found.map((finding) => finding.name),
        [name],
        `${name} should match only its own pattern`,
      );
      const { code } = CONTENT_PATTERNS.find((entry) => entry.name === name);
      assert.ok(SECRET_CODES.includes(code), name);
      assert.equal(found[0].code, code);
    }
  });

  test('a finding carries a code and a name only, never the matched value', () => {
    for (const [, sample] of Object.entries(SAMPLES)) {
      for (const finding of contentFindings(sample)) {
        assert.deepEqual(Object.keys(finding).sort(), ['code', 'name']);
        assert.ok(!JSON.stringify(finding).includes(sample.slice(-8)));
      }
    }
  });

  test('ordinary code, prose, URLs without a password and runtime-assembled fixtures pass', () => {
    const clean = [
      'export const DATABASE_URL = field.string({ owner: OWNER }).secret();',
      'A PostgreSQL connection URL of this environment, injected by Railway.',
      'postgres://localhost:5432/fixora',
      'postgresql://fixora@db.internal:5432/fixora',
      'const url = `postgres://fixora:${PASSWORD}@localhost:5432/fixora`;',
      "const url = ['postgres://fixora:', PASSWORD, '@localhost'].join('');",
      'https://user:token@example.test/path',
      'ghp_ is the GitHub token prefix; AKIA is the AWS prefix',
      'token=abc password=hunter2 secret: short',
      'integrity: sha512-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456789==',
      '-----BEGIN CERTIFICATE-----',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
    ];
    for (const line of clean) assert.deepEqual(contentFindings(line), [], line);
  });

  test('no pattern matches its own source text', () => {
    for (const { pattern, name } of CONTENT_PATTERNS) {
      assert.deepEqual(
        contentFindings(pattern.source).map((finding) => finding.name),
        [],
        name,
      );
    }
  });

  test('the Cloudflare token pattern covers the user and account forms, not the bare prefix', () => {
    const body = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    for (const prefix of ['ut_', 'at_']) {
      assert.deepEqual(
        contentFindings(`CLOUDFLARE_API_TOKEN=${join('cf', prefix, body)}`).map((f) => f.name),
        ['Cloudflare API token'],
        prefix,
      );
    }
    for (const line of [
      'cfut_ is the prefix of a Cloudflare user token; cfat_ of an account token',
      join('cf', 'ut_', 'short'),
      join('cf', 'xx_', body),
      'export CLOUDFLARE_API_TOKEN="$(security find-generic-password -s fixora-cloudflare-dev -w)"',
    ]) {
      assert.deepEqual(contentFindings(line), [], line);
    }
  });

  test('the credential URL pattern covers every listed scheme, case-insensitively', () => {
    for (const scheme of [
      'postgres',
      'POSTGRESQL',
      'redis',
      'rediss',
      'mysql',
      'mongodb',
      'amqp',
    ]) {
      const sample = join(scheme, ':', '//app:', 'not-a-real-password', '@host/db');
      assert.deepEqual(
        contentFindings(sample).map((finding) => finding.code),
        ['SECRET_CREDENTIAL_URL'],
        scheme,
      );
    }
  });
});

describe('file-name rules', () => {
  test('environment files other than the template are tracked-file findings', () => {
    assert.equal(isTrackedEnvFile('.env'), true);
    assert.equal(isTrackedEnvFile('apps/api/.env.local'), true);
    assert.equal(isTrackedEnvFile('.env.production'), true);
    assert.equal(isTrackedEnvFile('.env.example.local'), true);
    assert.equal(isTrackedEnvFile('.env.example'), false);
    assert.equal(isTrackedEnvFile('apps/api/.env.example'), false);
    assert.equal(isTrackedEnvFile('scripts/env.mjs'), false);
    assert.equal(isTrackedEnvFile('docs/environment.md'), false);
  });

  test('key and certificate-store files are findings by extension', () => {
    for (const path of ['server.pem', 'keys/private.key', 'a/b/store.P12', 'cert.pfx']) {
      assert.equal(isKeyFile(path), true, path);
    }
    for (const path of ['keys.ts', 'README.md', 'keyboard.key.md', 'pem/index.ts']) {
      assert.equal(isKeyFile(path), false, path);
    }
  });

  test('templates are recognised by their exact basename', () => {
    assert.equal(isTemplateFile('.env.example'), true);
    assert.equal(isTemplateFile('apps/worker/.env.example'), true);
    assert.equal(isTemplateFile('.env'), false);
    assert.equal(isTemplateFile('env.example'), false);
  });
});

describe('template rules', () => {
  test('comments, blank lines and empty assignments are the only accepted lines', () => {
    for (const line of [
      '',
      '   ',
      '# comment',
      '  # indented comment',
      'APP_ENV=',
      'PUBLIC_APP_ENV=',
    ]) {
      assert.equal(templateLineFinding(line), null, JSON.stringify(line));
    }
  });

  test('a value, a spaced assignment, an export or a stray token is a template value finding', () => {
    for (const line of [
      'APP_ENV=development',
      'APP_ENV = ',
      'export APP_ENV=',
      'APP_ENV',
      'KEY="x"',
    ]) {
      assert.equal(templateLineFinding(line)?.code, 'SECRET_TEMPLATE_VALUE', line);
    }
  });

  test('a build-time substituted key is rejected even when empty', () => {
    assert.equal(
      templateLineFinding(`${BUILD_TIME_PREFIX}API_URL=`)?.code,
      'SECRET_TEMPLATE_BUILD_TIME_KEY',
    );
  });

  test('template keys are listed from every assignment line, values ignored', () => {
    const text = [
      '# header',
      'APP_ENV=',
      'PUBLIC_APP_ENV=',
      'DATABASE_URL=x',
      '  SERVICE_NAME = y',
      'not a key',
    ].join('\n');
    assert.deepEqual(templateKeys(text), [
      'APP_ENV',
      'PUBLIC_APP_ENV',
      'DATABASE_URL',
      'SERVICE_NAME',
    ]);
  });
});

describe('binary detection', () => {
  test('a NUL byte within the first 8000 bytes marks binary content', () => {
    assert.equal(looksBinary(Buffer.from('plain text\n')), false);
    assert.equal(looksBinary(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01])), true);
    assert.equal(looksBinary(Buffer.concat([Buffer.alloc(8000, 0x61), Buffer.from([0])])), false);
  });
});
