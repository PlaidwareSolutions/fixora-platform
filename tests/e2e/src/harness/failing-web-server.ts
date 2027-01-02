/**
 * Loaded before `next start` by `web-server-errors.spec.ts` (`node --import`): fails inside the real
 * server process when a line on standard input says so. Every error carries a planted sentence in its
 * message, cause, a property, its code and its name. Test-only.
 */
import { createInterface } from 'node:readline';

const PLANTED = 'planted sentence about a kitchen';
const failure = (): Error =>
  Object.assign(new Error(`${PLANTED}, message`, { cause: new Error(`${PLANTED}, cause`) }), {
    name: PLANTED,
    code: `${PLANTED}, code`,
    note: `${PLANTED}, property`,
  });

/** How many more reads of a setting go well before every further one fails; none fails by default. */
let goodReads = Number.POSITIVE_INFINITY;
/** Every page, route and request hook of the five applications reads it through `loadServerConfig`. */
const SETTING = 'SERVICE_VERSION';
process.env = new Proxy(process.env, {
  get(target, key) {
    if (key === SETTING && --goodReads < 0) throw failure();
    return Reflect.get(target, key) as unknown;
  },
  // without it, an assignment would define the property on the proxy, which `process.env` refuses
  set: (target, key, value) => Reflect.set(target, key, value),
});

const commands: Record<string, () => void> = {
  exception: () => {
    setImmediate(() => {
      throw failure();
    });
  },
  rejection: () => {
    void Promise.reject(failure());
  },
  'rejected text': () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the case under test
    void Promise.reject(PLANTED);
  },
  'thrown text': () => {
    setImmediate(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- the case under test
      throw PLANTED;
    });
  },
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const reads = /^good reads (\d+|all)$/.exec(line)?.[1];
  if (reads !== undefined) goodReads = reads === 'all' ? Number.POSITIVE_INFINITY : Number(reads);
  else commands[line]?.();
  process.stdout.write(`did ${line}\n`);
});
