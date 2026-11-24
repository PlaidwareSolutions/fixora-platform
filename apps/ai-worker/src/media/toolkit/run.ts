import { spawn } from 'node:child_process';

/**
 * One run of a media tool (FIX-DIAG-009 plan D-8). The binary is an absolute path resolved at
 * start-up; the arguments are built by `ffmpeg-args.ts` from constants, the adapter's own temp paths
 * and validated integers, never from a key, a link or a client value. No shell, an empty environment
 * (no proxy variable reaches the tool), standard input closed. Standard output is collected up to
 * `maxStdoutBytes` (the run is killed beyond it); standard error is drained and dropped, never logged
 * (it can name a temp path). An abort of `signal` kills the process with `SIGKILL` at once.
 */
export interface ToolRun {
  readonly binary: string;
  readonly args: readonly string[];
  /** The working directory: the call's own temp directory. */
  readonly cwd: string;
  readonly signal: AbortSignal;
  readonly maxStdoutBytes: number;
}

export type ToolOutcome =
  | { readonly kind: 'exited'; readonly code: number; readonly stdout: Buffer }
  /** The run was killed because its standard output passed the bound. */
  | { readonly kind: 'overflow' }
  /** The signal aborted (the step timeout): the process was killed. */
  | { readonly kind: 'aborted' }
  /** The binary could not be started (absent, not executable). */
  | { readonly kind: 'unstartable' };

/** The environment a tool runs with: nothing inherited. Exported for the argument tests. */
export const TOOL_ENVIRONMENT: Readonly<Record<string, string>> = Object.freeze({});

export function runTool(run: ToolRun): Promise<ToolOutcome> {
  return new Promise((resolve) => {
    if (run.signal.aborted) {
      resolve({ kind: 'aborted' });
      return;
    }
    let settled = false;
    const finish = (outcome: ToolOutcome): void => {
      if (settled) return;
      settled = true;
      run.signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const child = spawn(run.binary, [...run.args], {
      cwd: run.cwd,
      env: { ...TOOL_ENVIRONMENT },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let overflowed = false;
    let abortedByCaller = false;
    function onAbort(): void {
      abortedByCaller = true;
      child.kill('SIGKILL');
    }
    run.signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (overflowed) return;
      size += chunk.byteLength;
      if (size > run.maxStdoutBytes) {
        overflowed = true;
        chunks.length = 0;
        child.kill('SIGKILL');
        return;
      }
      chunks.push(chunk);
    });
    // drained so the tool never blocks on a full pipe; the text is dropped
    child.stderr.on('data', () => undefined);
    child.on('error', () => {
      finish(abortedByCaller ? { kind: 'aborted' } : { kind: 'unstartable' });
    });
    child.on('close', (code) => {
      if (abortedByCaller) finish({ kind: 'aborted' });
      else if (overflowed) finish({ kind: 'overflow' });
      else finish({ kind: 'exited', code: code ?? -1, stdout: Buffer.concat(chunks) });
    });
  });
}
