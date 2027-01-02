import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, test } from 'vitest';

const PROGRAM = fileURLToPath(new URL('./test-support/uncaught-process.ts', import.meta.url));

interface Ended {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/** A test that ran out of time leaves its process behind: it is stopped here. */
const running = new Set<ChildProcess>();
afterEach(() => {
  for (const child of running) child.kill('SIGKILL');
});

/** Runs one case in a process of its own and returns everything it printed. */
function run(name: string, env: Record<string, string> = {}): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PROGRAM, name], {
      env: { PATH: process.env.PATH, SERVICE_VERSION: 'abc123', APP_ENV: 'staging', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.add(child);
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
    child.once('error', reject);
    child.once('close', (code) => {
      running.delete(child);
      resolve({ code, out, err });
    });
  });
}

const parsed = ({ out }: Ended): Record<string, unknown> =>
  JSON.parse(out.trim()) as Record<string, unknown>;

const OWN = /^platform\/observability\/src\/test-support\/uncaught-process\.ts:\d+$/;

describe('an error nobody caught', () => {
  test.each([
    ['exception', 'an uncaught exception', 'Error'],
    ['rejection', 'an unhandled rejection', 'Error'],
    ['rejected text', 'an unhandled rejection', 'NotAnError'],
    ['aggregate', 'an uncaught exception', 'AggregateError'],
    ['named after content', 'an uncaught exception', 'Error'],
    ['a class of our own', 'an uncaught exception', 'Error'],
    ['imitated frames', 'an uncaught exception', 'Error'],
    ['hostile error', 'an uncaught exception', 'NotAnError'],
    ['second error while ending', 'an uncaught exception', 'Error'],
    ['an exit listener that never returns', 'an uncaught exception', 'Error'],
  ])('%s: one line, nothing of the error, code 1', async (name, kind, errorClass) => {
    const ended = await run(name);
    expect(ended.code).toBe(1);
    expect(ended.err).toBe('');
    expect(ended.out.toLowerCase()).not.toContain('planted');
    const line = parsed(ended);
    expect(Object.keys(line)).toEqual([
      'timestamp',
      'level',
      'message',
      'service_name',
      'service_version',
      'environment',
      'error_class',
      'positions',
    ]);
    expect(line).toMatchObject({
      level: 'error',
      message: `fixora-test ended by ${kind}`,
      service_name: 'fixora-test',
      service_version: 'abc123',
      environment: 'staging',
      error_class: errorClass,
    });
  });

  test('names the place in our own code, and a class and a code that are on the lists', async () => {
    const line = parsed(await run('known class and code'));
    expect(line).toMatchObject({ error_class: 'TypeError', cause_code: 'ECONNRESET' });
    const positions = line.positions as string[];
    expect(positions.length).toBeGreaterThan(0);
    for (const position of positions) expect(position).toMatch(OWN);
  });

  test('the class of an error of the database driver, which calls itself "error"', async () => {
    const ended = await run('the error of the database driver');
    expect(ended.out).not.toContain('planted');
    expect(parsed(ended)).toMatchObject({ error_class: 'DatabaseError', cause_code: '42501' });
  });

  test('our own code stands beside the code of its cause', async () => {
    expect(parsed(await run('our own code with the cause of another'))).toMatchObject({
      error_class: 'AppError',
      error_code: 'DATABASE_UNAVAILABLE',
      cause_code: 'CERT_HAS_EXPIRED',
    });
  });

  test('a very long line that imitates our paths does not hold the end', async () => {
    const before = Date.now();
    const ended = await run('a long line that imitates our paths');
    expect(ended.code).toBe(1);
    // without the limit the pattern alone takes far longer; the process itself starts in well under 1 s
    expect(Date.now() - before).toBeLessThan(4_000);
  });

  test('a long message does not hide the place', async () => {
    const ended = await run('a long message before the frames');
    expect(ended.out).not.toContain('planted');
    expect(parsed(ended).positions).not.toEqual([]);
  });

  test('a text that imitates frames names no place that does not exist', async () => {
    const positions = parsed(await run('imitated frames')).positions as string[];
    expect(positions.length).toBeGreaterThan(0);
    for (const position of positions) expect(position).toMatch(OWN);
  });

  test('settings that are not a version or an environment are not repeated', async () => {
    const line = parsed(
      await run('exception', { SERVICE_VERSION: 'a planted sentence', APP_ENV: 'planted' }),
    );
    expect(line).toMatchObject({ service_version: 'unknown', environment: 'unknown' });
  });

  test('the reporter is told, and gets an empty error', async () => {
    const ended = await run('reporter');
    expect(ended.code).toBe(1);
    expect(ended.out).not.toContain('planted');
    const [, told] = ended.out.trim().split('\n');
    expect(JSON.parse(told ?? '')).toEqual({ told: 'process.uncaught', text: 'Error' });
  });

  test('a start that failed gets the same line', async () => {
    const ended = await run('caught at the start');
    expect(ended).toMatchObject({ code: 1, err: '' });
    expect(ended.out).not.toContain('planted');
    expect(parsed(ended)).toMatchObject({ message: 'fixora-test failed to start' });
  });
});
