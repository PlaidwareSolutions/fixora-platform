/**
 * What a backend process does with an error nobody caught: one line in the log format, then the end
 * (`docs/implementation/uncaught-error-output-plan.md`).
 *
 * Without a listener Node prints the error itself on standard error: message, stack, cause and every
 * property, any of which can hold a customer's words. This module installs the listeners and writes
 * only values from closed lists: the kind, a class name, a known code, and positions in files that
 * exist in this repository's own code.
 *
 * It is an entry point of its own and imports nothing but Node and `error-line.ts`, because it is the first import of
 * every `main.ts`: it has to stand before the modules whose loading can fail, the logger included.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { factsOf, identityOf, read, writeLine } from './error-line.js';

export interface UncaughtHandlerOptions {
  /** The service name, a constant of the entry point: the configuration may not be loaded yet. */
  readonly service: string;
  /** `process.env`: `SERVICE_VERSION` and `APP_ENV` are read from it, and nothing else. */
  readonly source: Readonly<Record<string, string | undefined>>;
}

export interface UncaughtReporter {
  reportError(error: unknown, options: { readonly operation: string }): void;
}

export interface UncaughtHandler {
  /**
   * The error reporter, once there is one (`Telemetry` fits). It is told that an error ended the
   * process, with an empty error in place of the real one.
   */
  readonly reportTo: (reporter: UncaughtReporter) => void;
  /** The same safe line for a start or a stop that failed with an error the entry point caught. */
  readonly writeFailure: (
    what: 'failed to start' | 'failed while stopping',
    error: unknown,
  ) => void;
}

const MAX_POSITIONS = 3;
/** The frames end the text, after a message of any length, so its end is looked at. */
const MAX_STACK = 20_000;
/** No frame of ours is near it, and the pattern below takes long on a long line that imitates one. */
const MAX_FRAME_LENGTH = 500;
/** Frames looked at: a stack is ten frames unless somebody raised the limit. */
const MAX_FRAMES = 50;
/** A file of our own code below the repository root, as built (`dist`) or as written (`src`). */
const OWN_FRAME =
  /(?:^|[\s(/])((?:apps|domains|packages|platform)\/[a-z0-9-]+\/(?:dist|src)\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.[jt]s):(\d{1,6}):\d{1,6}\)?$/;
/** `platform/observability/<dist or src>/uncaught.js`, so the repository is three levels up. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * Up to three places in our own code, nearest first, as `<file>:<line>`. A stack is text and starts
 * with the message, so nothing in it is believed: a place is written only when the file is there and
 * has that line. A text that imitates a frame can therefore name a real place, and say nothing else.
 */
function positionsOf(error: unknown): string[] {
  const stack = read(error, 'stack');
  if (typeof stack !== 'string') return [];
  const found: string[] = [];
  let looked = 0;
  for (const text of stack.slice(-MAX_STACK).split('\n')) {
    if (found.length === MAX_POSITIONS || looked === MAX_FRAMES) break;
    if (text.length > MAX_FRAME_LENGTH || !/^ {1,8}at /.test(text)) continue;
    looked += 1;
    const [, file, line] = OWN_FRAME.exec(text) ?? [];
    if (file === undefined || line === undefined) continue;
    const number = Number(line);
    const place = `${file}:${String(number)}`;
    if (!found.includes(place) && hasLine(file, number)) found.push(place);
  }
  return found;
}

function hasLine(file: string, line: number): boolean {
  try {
    const path = join(ROOT, file);
    return line > 0 && existsSync(path) && readFileSync(path, 'utf8').split('\n').length >= line;
  } catch {
    return false;
  }
}

/** Ends with code 1 whatever happens, and runs no other code on the way out. */
function endNow(): void {
  try {
    // an `exit` listener that throws would make Node print that error
    process.removeAllListeners('exit');
    process.exit(1);
  } catch {
    // below
  }
  process.kill(process.pid, 'SIGKILL');
}

/**
 * Installs the listeners for an uncaught exception and for a rejected promise nobody handled. Each
 * writes its line, tells the reporter and ends the process at once with code 1: what the process
 * holds in memory is not known any more, so no application code runs after it, the orderly stop
 * included.
 */
export function installUncaughtHandler(options: UncaughtHandlerOptions): UncaughtHandler {
  const identity = identityOf(options.service, options.source);
  let reporter: UncaughtReporter | undefined;
  let ending = false;

  const write = (message: string, error: unknown): void => {
    writeLine(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        message,
        ...identity,
        ...factsOf(error),
        positions: positionsOf(error),
      }),
    );
  };

  const end = (message: string, error: unknown): void => {
    if (ending) {
      endNow();
      return;
    }
    ending = true;
    try {
      write(message, error);
    } catch {
      // the end below comes first
    }
    try {
      reporter?.reportError(new Error(), { operation: 'process.uncaught' });
    } catch {
      // a reporter never changes how the process ends
    }
    endNow();
  };

  process.on('uncaughtException', (error: unknown) => {
    end(`${options.service} ended by an uncaught exception`, error);
  });
  process.on('unhandledRejection', (reason: unknown) => {
    end(`${options.service} ended by an unhandled rejection`, reason);
  });

  return Object.freeze({
    reportTo(next: UncaughtReporter) {
      reporter = next;
    },
    writeFailure(what: 'failed to start' | 'failed while stopping', error: unknown) {
      write(`${options.service} ${what}`, error);
    },
  });
}
