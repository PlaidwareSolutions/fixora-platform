/**
 * What the server of a web application writes about an error
 * (`docs/implementation/web-uncaught-output-plan.md`): safe lines in place of Next.js's own output,
 * which is the error itself. The process goes on, as Next.js lets it.
 *
 * Called by `register()` of an application's `src/instrumentation.ts`, before the first request.
 * Imports nothing but Node and `error-line.ts`.
 */
import { readFileSync } from 'node:fs';

import { configFindingsOf, factsOf, identityOf, listed, read, writeLine } from './error-line.js';

export interface WebServerErrorOutputOptions {
  /** The service name, a constant of the application. */
  readonly service: string;
  /** `process.env`: `SERVICE_VERSION` and `APP_ENV` are read from it, and nothing else. */
  readonly source: Readonly<Record<string, string | undefined>>;
  /** The build's `app-path-routes-manifest.json`: the only routes a line may name. */
  readonly routesManifest: string;
}

export interface WebServerErrorOutput {
  /** For Next.js's `onRequestError`: where an error was caught. The request itself is not taken. */
  readonly requestFailed: (error: unknown, context: unknown) => void;
}

const ANSWERS: readonly string[] = ['render', 'route', 'action', 'proxy'];

/** The routes of this build, as `/jobs/[id]` and `/jobs/[id]/page`; none when the file is not there. */
function routesOf(manifest: string): readonly string[] {
  try {
    const routes = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, string>;
    return Object.entries(routes).flat();
  } catch {
    return [];
  }
}

/** React's own signal while it draws a page in parts; Next.js leaves it out as well. */
const isPostpone = (value: unknown): boolean =>
  read(value, '$$typeof') === Symbol.for('react.postpone');

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/**
 * Installs the output for the whole process: `console.error` and `console.warn` write a safe line
 * instead of what they are given, and an uncaught exception or rejection is named as such. A text is
 * not believed either, because a thrown text reaches the console as one.
 */
export function installWebServerErrorOutput(
  options: WebServerErrorOutputOptions,
): WebServerErrorOutput {
  const identity = identityOf(options.service, options.source);
  const routes = routesOf(options.routesManifest);
  /** Errors a listener below has written, which Next.js then hands to the console. */
  const written = new WeakSet();

  const write = (
    level: 'error' | 'warn',
    message: string,
    error: unknown,
    more: Readonly<Record<string, string>> = {},
  ): void => {
    writeLine(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        message: `${options.service} ${message}`,
        ...identity,
        ...factsOf(error),
        ...configFindingsOf(error),
        ...more,
      }),
    );
  };

  const fromConsole =
    (level: 'error' | 'warn') =>
    (...values: unknown[]): void => {
      const error = values.find(isObject);
      if (error !== undefined && written.has(error)) return;
      // no error object: a text, which is not believed and not repeated
      const what = error === undefined ? 'a text' : level === 'error' ? 'an error' : 'a warning';
      write(level, `reported ${what}`, error);
    };
  Object.assign(console, { error: fromConsole('error'), warn: fromConsole('warn') });

  const uncaught = (what: string) => (error: unknown) => {
    if (isPostpone(error)) return;
    if (isObject(error)) written.add(error);
    write('error', `goes on after ${what}`, error);
  };
  // before Next.js's own listeners, which print through the console and keep the process going
  process.prependListener('uncaughtException', uncaught('an uncaught exception'));
  process.prependListener('unhandledRejection', uncaught('an unhandled rejection'));

  return Object.freeze({
    requestFailed(error: unknown, context: unknown) {
      const route = listed(routes, read(context, 'routePath'));
      const answer = listed(ANSWERS, read(context, 'routeType'));
      write('error', 'failed to answer a request', error, {
        ...(route === undefined ? {} : { route }),
        ...(answer === undefined ? {} : { answer }),
      });
    },
  });
}
