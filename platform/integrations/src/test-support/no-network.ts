import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

/**
 * The no-network guard of FIX-ECO-006 (plan D-15), the Vitest setup file of this package: for the
 * whole run, any DNS lookup through `node:dns` throws, and any socket connection to an address that
 * is not loopback throws. A test that forgets its injected seam fails loudly instead of reaching the
 * network. The real requester's one test connects to a loopback server it started.
 */
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export class NetworkRefusedInTests extends Error {
  constructor(what: string) {
    super(`no-network guard: ${what} refused under the test runner`);
    this.name = 'NetworkRefusedInTests';
  }
}

const LOOPBACK_LITERALS = new Set(['127.0.0.1', '::1']);
const original = {
  lookup: dns.lookup,
  resolve: dns.resolve,
  promisesLookup: dns.promises.lookup,
  promisesResolve: dns.promises.resolve,
};

/** Only a loopback address literal may pass (a server's `listen('127.0.0.1')` looks it up). */
function guarded<F extends (...args: never[]) => unknown>(fn: F): F {
  return ((...args: Parameters<F>) => {
    if (typeof args[0] === 'string' && LOOPBACK_LITERALS.has(args[0])) {
      return (fn as (...a: Parameters<F>) => unknown)(...args);
    }
    throw new NetworkRefusedInTests('a DNS lookup');
  }) as F;
}
dns.lookup = guarded(original.lookup);
dns.resolve = guarded(original.resolve);
dns.promises.lookup = guarded(original.promisesLookup);
dns.promises.resolve = guarded(original.promisesResolve);

// eslint-disable-next-line @typescript-eslint/unbound-method -- called back with apply and the socket as this
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
  const first = args[0];
  const options =
    typeof first === 'object' && first !== null
      ? (first as { host?: unknown; path?: unknown; lookup?: unknown })
      : undefined;
  if (options?.path !== undefined) return connect.apply(this, args as never);
  const host = options !== undefined ? options.host : args[1];
  // a pinned lookup (the requester's) answers its own address; the guard checks that address instead
  if (options !== undefined && typeof options.lookup === 'function') {
    const lookup = options.lookup as (
      h: string,
      o: object,
      cb: (e: unknown, a: unknown) => void,
    ) => void;
    let pinned: unknown;
    lookup(String(host), { all: true }, (_error, addresses) => {
      pinned = Array.isArray(addresses)
        ? (addresses[0] as { address?: unknown } | undefined)?.address
        : addresses;
    });
    if (typeof pinned !== 'string' || !LOOPBACK.has(pinned)) {
      throw new NetworkRefusedInTests('a connection to a non-loopback address');
    }
    return connect.apply(this, args as never);
  }
  if (typeof host !== 'string' || !LOOPBACK.has(host)) {
    throw new NetworkRefusedInTests('a connection to a non-loopback address');
  }
  return connect.apply(this, args as never);
};

// named ESM imports of the built-ins (`import { lookup } from 'node:dns/promises'`) see the guard too
syncBuiltinESMExports();
