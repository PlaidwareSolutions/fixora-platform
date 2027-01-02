import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Test-only (lint forbids the `./testing` entry outside test files). A real worker process, started
 * from its built entry point and started again after an end with a code other than 0, as the host
 * does (`restartPolicyType` in `deploy/railway/*.json`). A job named in
 * `plant({ crash })` ends the process while it is being processed; one in `plant({ hold })` takes
 * that many milliseconds longer, and the end of one in `plant({ record })` is recorded that much
 * later, or its recording ends the process. They are planted by a preload, in the source of `event-worker.js`
 * as the process loads it, together with a short interval between two looks for stalled jobs, for
 * which no service has a setting. The preload refuses to go on if it does not find its place.
 */
const HOST_MAX_RESTARTS = 10;

export interface TestHostedProcessOptions {
  /** The built entry point, for example `<root>/apps/worker/dist/main.js`. */
  readonly entry: string;
  readonly env: NodeJS.ProcessEnv;
  /** The message of the log line that says the process works. */
  readonly running: string;
  readonly stalledIntervalMs: number;
  /** Changes to one built file as the process loads it, for a time that no service has a setting for. */
  readonly change?: {
    /** The end of the file's path, for example `/apps/ai-worker/dist/processing.js`. */
    readonly file: string;
    readonly places: readonly (readonly [from: string, to: string])[];
  };
}

export interface TestJobPlant {
  /** Event ids whose job ends the process, each time. */
  readonly crash?: readonly string[];
  /**
   * Event ids whose job stays in hand until the process ends. A job in `crash` ends it only once they
   * all are, however long that takes: this wait is before the time limit of a job begins.
   */
  readonly beside?: readonly string[];
  /** Event ids and how long their job waits before it is processed, each time. */
  readonly hold?: Readonly<Record<string, number>>;
  /** Event ids and how long the recording of their end waits, or that it ends the process, each time. */
  readonly record?: Readonly<Record<string, number | 'end'>>;
}

export interface TestHostedProcess {
  /** Every complete line written, across restarts. */
  readonly lines: readonly Readonly<Record<string, unknown>>[];
  /** How often the process ended without being asked to. */
  readonly ends: number;
  /** Whether the host has given up since `start`: it ended once more than it is started again. */
  readonly givenUp: boolean;
  plant(next: TestJobPlant): void;
  start(): Promise<void>;
  signal(name: NodeJS.Signals): void;
  /** SIGTERM, and the exit code. */
  stop(): Promise<number | null>;
  /** SIGKILL, as a host that does not wait, and no start after it until `start`. */
  kill(): Promise<void>;
  /** Kills what still runs and removes the files. */
  close(): Promise<void>;
}

const preload = (
  file: string,
  intervalMs: number,
  change: TestHostedProcessOptions['change'],
): string =>
  `data:text/javascript,${encodeURIComponent(`
    import { readFileSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    const planted = () => JSON.parse(readFileSync(${JSON.stringify(file)}, 'utf8'));
    const inHand = new Set();
    globalThis.fixoraPlantedGathering = async (job) => {
      const { crash = [], beside = [] } = planted();
      const id = job.data?.event_id;
      if (beside.includes(id)) {
        inHand.add(id);
        await new Promise(() => {});
      }
      if (crash.includes(id)) {
        while (!beside.every((other) => inHand.has(other))) await new Promise((done) => setTimeout(done, 5));
      }
    };
    globalThis.fixoraPlantedJob = async (job) => {
      const { crash = [], hold = {} } = planted();
      const id = job.data?.event_id;
      if (crash.includes(id)) {
        setImmediate(() => { throw new Error('planted'); });
        await new Promise(() => {});
      }
      if (hold[id] !== undefined) await new Promise((done) => setTimeout(done, hold[id]));
    };
    globalThis.fixoraPlantedRecord = async (job) => {
      const ms = (planted().record ?? {})[job.data?.event_id];
      if (ms === 'end') {
        setImmediate(() => { throw new Error('planted'); });
        await new Promise(() => {});
      }
      if (ms !== undefined) await new Promise((done) => setTimeout(done, ms));
    };
    const put = (source, from, to) => {
      if (source.split(from).length !== 2) throw new Error('the place to plant in is gone: ' + from);
      return source.replace(from, () => to);
    };
    registerHooks({
      load(url, context, next) {
        const loaded = next(url, context);
        const change = ${JSON.stringify(change ?? null)};
        if (change !== null && url.endsWith(change.file)) {
          const source = change.places.reduce((text, [from, to]) => put(text, from, to), String(loaded.source));
          return { ...loaded, source };
        }
        if (!url.endsWith('/platform/queues/dist/event-worker.js')) return loaded;
        let source = String(loaded.source);
        source = put(source, 'await withTimeout(options.process(current)',
          'await globalThis.fixoraPlantedGathering(current); ' +
          'await withTimeout(globalThis.fixoraPlantedJob(current).then(() => options.process(current))');
        source = put(source, 'assertSettings(options.settings);',
          'assertSettings(options.settings); const record = options.onExhausted; ' +
          'options = { ...options, onExhausted: (job, error) => globalThis.fixoraPlantedRecord(job).then(() => record(job, error)) };');
        source = put(source, 'maxStalledCount:', 'stalledInterval: ${String(intervalMs)}, maxStalledCount:');
        return { ...loaded, source };
      },
    });
  `)}`;

const live = new Set<ChildProcess>();
process.once('exit', () => {
  for (const child of live) child.kill('SIGKILL');
});

export function createTestHostedProcess(options: TestHostedProcessOptions): TestHostedProcess {
  if (!existsSync(options.entry)) {
    throw new Error(`${options.entry} is missing; run \`pnpm build\` first`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'fixora-hosted-process-'));
  const file = join(dir, 'plant.json');
  const plant = (next: TestJobPlant): void => {
    writeFileSync(file, JSON.stringify(next));
  };
  plant({});
  const lines: Readonly<Record<string, unknown>>[] = [];
  let child: ChildProcess | undefined;
  let gone: Promise<number | null> = Promise.resolve(null);
  let asked = false;
  let ends = 0;
  let restarts = 0;
  let givenUp = false;

  const spawnOne = (): void => {
    const next = spawn(
      process.execPath,
      ['--import', preload(file, options.stalledIntervalMs, options.change), options.entry],
      { env: options.env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    child = next;
    live.add(next);
    let rest = '';
    const take = (chunk: Buffer): void => {
      const parts = (rest + chunk.toString('utf8')).split('\n');
      rest = parts.pop() ?? '';
      for (const part of parts) {
        try {
          lines.push(JSON.parse(part) as Record<string, unknown>);
        } catch {
          lines.push({ raw: part });
        }
      }
    };
    next.stdout.on('data', take);
    next.stderr.on('data', take);
    gone = new Promise((resolve) => {
      next.once('close', (code) => {
        live.delete(next);
        resolve(code);
        if (asked || code === 0) return;
        ends += 1;
        restarts += 1;
        if (restarts > HOST_MAX_RESTARTS) givenUp = true;
        else spawnOne();
      });
    });
  };
  const end = async (name: NodeJS.Signals): Promise<number | null> => {
    asked = true;
    child?.kill(name);
    return gone;
  };

  return {
    lines,
    get ends() {
      return ends;
    },
    get givenUp() {
      return givenUp;
    },
    plant,
    async start() {
      asked = false;
      restarts = 0;
      const before = lines.length;
      spawnOne();
      const until = Date.now() + 30_000;
      while (!lines.slice(before).some((line) => line.message === options.running)) {
        if (Date.now() > until) {
          throw new Error(`the process did not start: ${JSON.stringify(lines.slice(before))}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    signal(name) {
      child?.kill(name);
    },
    stop: () => end('SIGTERM'),
    async kill() {
      await end('SIGKILL');
    },
    async close() {
      await end('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
