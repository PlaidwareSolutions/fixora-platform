import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { AiWorkerBootstrapOptions } from './bootstrap.js';

const { startAiWorker } = vi.hoisted(() => ({
  startAiWorker: vi.fn<(options: AiWorkerBootstrapOptions) => Promise<void>>(),
}));
vi.mock('./bootstrap.js', () => ({ startAiWorker }));
// the real one would end the test process
vi.mock('./uncaught.js', () => ({ uncaught: { reportTo: vi.fn(), writeFailure: vi.fn() } }));

/**
 * The entry point's signal handling (FIX-DEP-001): a signal before start-up completes exits at once,
 * since a start-up await (a connect to an unreachable host) would otherwise hold the process; a
 * signal after it aborts the bootstrap, which closes everything. The bootstrap is replaced by a
 * start-up that never finishes, and the signal handlers are captured, not installed.
 */
describe('fixora-ai-worker main', () => {
  const handlers = new Map<string, () => void>();
  let exit: ReturnType<typeof vi.spyOn>;
  let stderr: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    handlers.clear();
    startAiWorker.mockReset();
    startAiWorker.mockReturnValue(new Promise<void>(() => undefined));
    vi.spyOn(process, 'once').mockImplementation(((event: string, listener: () => void) => {
      handlers.set(event, listener);
      return process;
    }) as typeof process.once);
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as typeof process.exit);
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function run(): Promise<AiWorkerBootstrapOptions> {
    await import('./main.js');
    expect(startAiWorker).toHaveBeenCalledTimes(1);
    const options = startAiWorker.mock.calls[0]?.[0];
    if (options === undefined) throw new Error('startAiWorker was not called');
    return options;
  }

  test.each(['SIGTERM', 'SIGINT'])(
    '%s before start-up completes exits 1 at once',
    async (signal) => {
      await run();
      handlers.get(signal)?.();
      expect(exit).toHaveBeenCalledWith(1);
      expect(stderr).toHaveBeenCalledWith(
        `fixora-ai-worker stopped by ${signal} before start-up completed\n`,
      );
    },
  );

  test.each(['SIGTERM', 'SIGINT'])(
    '%s after start-up aborts the bootstrap and leaves the exit to it',
    async (signal) => {
      const options = await run();
      options.onStarted?.();
      expect(options.signal.aborted).toBe(false);
      handlers.get(signal)?.();
      expect(options.signal.aborted).toBe(true);
      expect(exit).not.toHaveBeenCalled();
    },
  );
});
