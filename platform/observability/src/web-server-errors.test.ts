import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const PROGRAM = fileURLToPath(new URL('./test-support/web-server-process.ts', import.meta.url));
let folder = '';
let manifest = '';

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'fixora-web-errors-'));
  manifest = join(folder, 'app-path-routes-manifest.json');
  writeFileSync(manifest, JSON.stringify({ '/jobs/[id]/page': '/jobs/[id]' }));
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Runs one case, sees that the process went on and printed no planted word, and returns its lines. */
function linesOf(name: string, routes = manifest): Record<string, unknown>[] {
  const ended = spawnSync(process.execPath, [PROGRAM, name, routes], {
    env: { PATH: process.env.PATH, SERVICE_VERSION: 'abc123', APP_ENV: 'staging' },
    encoding: 'utf8',
    timeout: 10_000,
  });
  expect(ended.status).toBe(0);
  expect(ended.stderr).toBe('');
  expect(ended.stdout).not.toContain('planted');
  const lines = ended.stdout.trim().split('\n');
  expect(lines.pop()).toBe('still running');
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

const same = {
  level: 'error',
  service_name: 'test-web',
  service_version: 'abc123',
  environment: 'staging',
};

describe('the error output of a web application', () => {
  test.each([
    ['exception', 'an uncaught exception'],
    ['rejection', 'an unhandled rejection'],
  ])('%s: one line, although Next.js prints the error as well', (name, what) => {
    const lines = linesOf(name);
    expect(lines).toEqual([
      {
        ...same,
        timestamp: expect.any(String) as string,
        message: `test-web goes on after ${what}`,
        error_class: 'Error',
      },
    ]);
  });

  test("React's own signal is no uncaught error", () => {
    expect(linesOf('postpone').some(({ message }) => String(message).includes('goes on'))).toBe(
      false,
    );
  });

  test('whatever reaches the console becomes a line, a text too', () => {
    const lines = linesOf('console');
    expect(lines.map(({ level, message, error_class }) => [level, message, error_class])).toEqual([
      ['error', 'test-web reported an error', 'Error'],
      ['error', 'test-web reported an error', 'Error'],
      ['error', 'test-web reported a text', 'NotAnError'],
      ['warn', 'test-web reported a warning', 'NotAnError'],
      ['error', 'test-web reported a text', 'NotAnError'],
    ]);
  });

  test('wrong settings are named, without a value or a text', () => {
    expect(linesOf('settings')).toMatchObject([
      { error_class: 'ConfigError', config_findings: ['CONFIG_MISSING PUBLIC_API_BASE_URL'] },
    ]);
  });

  test('a failed request names a route of the build and the kind of answer, and nothing else', () => {
    const lines = linesOf('request');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      message: 'test-web failed to answer a request',
      route: '/jobs/[id]',
      answer: 'render',
    });
    for (const line of lines.slice(1)) {
      expect(line).not.toHaveProperty('route');
      expect(line).not.toHaveProperty('answer');
    }
  });

  test('without the list of routes the line stands, and names none', () => {
    const [line] = linesOf('request', join(folder, 'missing.json'));
    expect(line).toMatchObject({ answer: 'render' });
    expect(line).not.toHaveProperty('route');
  });
});
