/**
 * Test support of the FIX-VS-001 server-side proof: the real `fixora-worker` as a child process of
 * its built entry point (`apps/worker/dist/main.js`), against the PostgreSQL and Redis of the suite.
 * It is the real bootstrap (dispatcher, BullMQ publisher, consumer runner, the FIX-ID-004 consumers),
 * so a stop is a real SIGTERM and a start a real start-up. Its standard output is JSON, one log
 * record per line, kept in memory for the suite to read (correlation, log scan). Test-only: excluded
 * from the build.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const WORKER_ENTRY = resolve(repositoryRoot, 'apps', 'worker', 'dist', 'main.js');

/** One parsed log record of the worker. */
export type WorkerLine = Readonly<Record<string, unknown>>;

/** Parses the complete lines of a chunk of standard output; a line that is not a JSON object is kept as `{ raw }`. */
export function parseLogLines(text: string): WorkerLine[] {
  const lines: WorkerLine[] = [];
  for (const raw of text.split('\n')) {
    if (raw.trim() === '') continue;
    try {
      const value: unknown = JSON.parse(raw);
      lines.push(
        typeof value === 'object' && value !== null && !Array.isArray(value)
          ? (value as WorkerLine)
          : { raw },
      );
    } catch {
      lines.push({ raw });
    }
  }
  return lines;
}

export interface WorkerProcessOptions {
  readonly databaseUrl: string;
  readonly redisUrl: string;
  /** Further variables of the worker (FIX-FUL-009: `FULFILLMENT_MATCHING_ENABLED`); none by default. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface WorkerProcess {
  /** Every record written since the suite began, across restarts. */
  readonly lines: readonly WorkerLine[];
  /** The raw text written to standard output and error, for a log scan. */
  readonly text: () => string;
  readonly running: boolean;
  /** Starts the process and resolves once it reports the consumer runner running. */
  start(): Promise<void>;
  /** SIGTERM; resolves with the exit code once the process has closed everything. */
  stop(): Promise<number | null>;
  /** Resolves with the first line (new or old) that satisfies `predicate`, or rejects at the deadline. */
  waitFor(
    predicate: (line: WorkerLine) => boolean,
    description: string,
    ms?: number,
  ): Promise<WorkerLine>;
}

/** The configuration source: short intervals so the suite is quick, the production keys and shapes. */
export function workerSource(options: WorkerProcessOptions): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    APP_ENV: 'development',
    NODE_ENV: 'test',
    SERVICE_NAME: 'fixora-worker',
    SERVICE_VERSION: 'vs001',
    DATABASE_URL: options.databaseUrl,
    REDIS_URL: options.redisUrl,
    OUTBOX_DISPATCH_POLL_INTERVAL_MS: '100',
    OUTBOX_DISPATCH_BATCH_SIZE: '10',
    OUTBOX_DISPATCH_MAX_ATTEMPTS: '3',
    OUTBOX_DISPATCH_BACKOFF_BASE_MS: '100',
    OUTBOX_DISPATCH_BACKOFF_MAX_MS: '1000',
    OUTBOX_DISPATCH_PUBLISH_TIMEOUT_MS: '2000',
    RETENTION_EXPIRY_INTERVAL_MS: '3600000',
    RETENTION_EXPIRY_BATCH_SIZE: '500',
    RETENTION_EXPIRY_MAX_BATCHES_PER_RUN: '100',
    RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
    POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000',
    POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '60000',
    EVENT_CONSUMER_CONCURRENCY: '2',
    EVENT_CONSUMER_MAX_ATTEMPTS: '3',
    EVENT_CONSUMER_BACKOFF_BASE_MS: '100',
    EVENT_CONSUMER_BACKOFF_MAX_MS: '200',
    EVENT_CONSUMER_JOB_TIMEOUT_MS: '5000',
    EVENT_CONSUMER_JOB_RETENTION_MS: '60000',
    ACCOUNT_DELETION_INTERVAL_MS: '86400000',
    ACCOUNT_DELETION_RUN_BOUND_MS: '60000',
    ...options.env,
  };
}

const isLive = (process: ChildProcess | undefined): boolean =>
  process?.exitCode === null && process.signalCode === null;

/** Children still running: killed when the test process exits, so a failed run leaves no worker behind. */
const live = new Set<ChildProcess>();
process.once('exit', () => {
  for (const child of live) child.kill('SIGKILL');
});

export function createWorkerProcess(options: WorkerProcessOptions): WorkerProcess {
  const lines: WorkerLine[] = [];
  let output = '';
  let child: ChildProcess | undefined;
  let pending = '';

  const take = (chunk: Buffer): void => {
    const text = chunk.toString('utf8');
    output += text;
    pending += text;
    const cut = pending.lastIndexOf('\n');
    if (cut === -1) return;
    lines.push(...parseLogLines(pending.slice(0, cut)));
    pending = pending.slice(cut + 1);
  };

  const waitFor = async (
    predicate: (line: WorkerLine) => boolean,
    description: string,
    ms = 20_000,
  ): Promise<WorkerLine> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const found = lines.find(predicate);
      if (found !== undefined) return found;
      if (Date.now() > deadline) throw new Error(`worker: timed out waiting for ${description}`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    }
  };

  return {
    lines,
    text: () => output,
    get running() {
      return isLive(child);
    },
    async start() {
      if (isLive(child)) {
        throw new Error('worker: already running');
      }
      if (!existsSync(WORKER_ENTRY)) {
        throw new Error(
          `worker: ${WORKER_ENTRY} is missing; run \`pnpm build\` first (turbo.json makes @fixora/api#test:integration depend on @fixora/worker#build)`,
        );
      }
      const before = lines.length;
      const started = spawn(process.execPath, [WORKER_ENTRY], {
        cwd: repositoryRoot,
        env: workerSource(options),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = started;
      live.add(started);
      started.once('exit', () => live.delete(started));
      started.stdout.on('data', take);
      started.stderr.on('data', take);
      const failed = new Promise<never>((_, reject) => {
        started.once('error', (error) => {
          reject(new Error(`worker: could not be spawned: ${error.message}`));
        });
      });
      failed.catch(() => undefined);
      const exited = new Promise<never>((_, reject) => {
        started.once('exit', (code) => {
          reject(new Error(`worker: exited with ${String(code)} before it was running`));
        });
      });
      exited.catch(() => undefined);
      await Promise.race([
        waitFor(
          (line) =>
            lines.indexOf(line) >= before &&
            line.message === 'fixora-worker consumer runner running',
          'the consumer runner start-up line',
          30_000,
        ),
        exited,
        failed,
      ]);
    },
    async stop() {
      const running = child;
      if (running === undefined || !isLive(running)) {
        return running?.exitCode ?? null;
      }
      const closed = new Promise<number | null>((resolveClose) => {
        running.once('close', (code) => {
          resolveClose(code);
        });
      });
      running.kill('SIGTERM');
      const killer = setTimeout(() => running.kill('SIGKILL'), 20_000);
      try {
        return await closed;
      } finally {
        clearTimeout(killer);
        if (pending !== '') {
          lines.push(...parseLogLines(pending));
          pending = '';
        }
      }
    },
    waitFor,
  };
}
