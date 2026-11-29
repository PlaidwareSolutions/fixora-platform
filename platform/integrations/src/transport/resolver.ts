import { lookup } from 'node:dns/promises';

import type { DestinationResolver, ResolvedAddress } from './guard.js';

/**
 * The system resolver (FIX-ECO-006 plan D-6): every address the operating system's resolver answers
 * for a name, IPv4 and IPv6. One of the two modules of this package that may import a network
 * built-in (`ARCH_RAW_NETWORK_IMPORT`). The guard checks every answer and pins one; nothing resolves
 * the name a second time.
 */
export const systemResolver: DestinationResolver = async (hostname) => {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return Object.freeze(
    answers.map((answer): ResolvedAddress =>
      Object.freeze({ address: answer.address, family: answer.family === 6 ? 6 : 4 }),
    ),
  );
};
