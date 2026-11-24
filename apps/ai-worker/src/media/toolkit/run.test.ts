import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runTool } from './run.js';

/**
 * FIX-DIAG-009 plan D-8: the runner of the media tools. Node itself stands in for the tool (it is
 * always present), so these run everywhere, FFmpeg or not.
 */
describe('runTool', () => {
  let cwd = '';
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'fixora-run-test-'));
  });
  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true });
  });
  const node = (
    script: string,
    extra: readonly string[] = [],
    signal = new AbortController().signal,
  ) =>
    runTool({
      binary: process.execPath,
      args: ['-e', script, ...extra],
      cwd,
      signal,
      maxStdoutBytes: 1_000,
    });

  test('no shell: an argument is passed as text, never interpreted', async () => {
    const outcome = await node('process.stdout.write(process.argv[1])', ['$(echo hi);`id`|x']);
    expect(outcome).toMatchObject({ kind: 'exited', code: 0 });
    if (outcome.kind === 'exited') expect(outcome.stdout.toString()).toBe('$(echo hi);`id`|x');
  });

  test('an empty environment: nothing of the worker, a proxy or a secret reaches the tool', async () => {
    process.env.FIXORA_RUN_TEST_SENTINEL = 'secret-shaped-value';
    process.env.HTTPS_PROXY = 'http://proxy.invalid:1';
    try {
      const outcome = await node('process.stdout.write(JSON.stringify(process.env))');
      expect(outcome.kind).toBe('exited');
      if (outcome.kind === 'exited') {
        const env = JSON.parse(outcome.stdout.toString()) as Record<string, string>;
        expect(env.FIXORA_RUN_TEST_SENTINEL).toBeUndefined();
        expect(env.HTTPS_PROXY).toBeUndefined();
        expect(env.PATH).toBeUndefined();
      }
    } finally {
      delete process.env.FIXORA_RUN_TEST_SENTINEL;
      delete process.env.HTTPS_PROXY;
    }
  });

  test('a non-zero exit is reported with its code; standard error is dropped', async () => {
    const outcome = await node('process.stderr.write("secret path /tmp/x"); process.exit(3)');
    expect(outcome).toMatchObject({ kind: 'exited', code: 3 });
    if (outcome.kind === 'exited') expect(outcome.stdout.byteLength).toBe(0);
  });

  test('output past the bound kills the run', async () => {
    const outcome = await node(
      'process.stdout.write("x".repeat(5000)); setTimeout(() => {}, 5000)',
    );
    expect(outcome).toEqual({ kind: 'overflow' });
  });

  test('an abort (the step timeout) kills the tool at once', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const running = node('setTimeout(() => {}, 30000)', [], controller.signal);
    setTimeout(() => {
      controller.abort();
    }, 100);
    expect(await running).toEqual({ kind: 'aborted' });
    expect(Date.now() - started).toBeLessThan(5_000);
    // already aborted: nothing is started
    expect(await node('process.exit(0)', [], controller.signal)).toEqual({ kind: 'aborted' });
  });

  test('a binary that is not there cannot be started', async () => {
    const outcome = await runTool({
      binary: join(cwd, 'no-such-ffmpeg'),
      args: ['-version'],
      cwd,
      signal: new AbortController().signal,
      maxStdoutBytes: 100,
    });
    expect(outcome).toEqual({ kind: 'unstartable' });
  });
});
