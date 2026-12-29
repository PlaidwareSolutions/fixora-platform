'use client';

import { useState } from 'react';

/** The read that follows an answer: it answered, is still running, or failed. */
export type ReadSince = 'landed' | 'running' | 'failed';

/**
 * What became of the read that follows an answer. A screen asks for it together with showing the
 * answer, and a read in flight before is dropped, so nothing counts as newer until no read is running.
 * Once one has landed, a later refresh does not take that back unless it fails. (The staff apps have
 * the same rule in `@fixora/staff-shell`.)
 */
export function useReadSince(
  answer: object | undefined,
  reads: { readonly failed: boolean; readonly running: boolean },
): ReadSince {
  const [landed, setLanded] = useState<object | undefined>(undefined);
  const known = answer === undefined || landed === answer;
  if (!known && !reads.running && !reads.failed) setLanded(answer);
  if (!known && reads.running) return 'running';
  return reads.failed ? 'failed' : 'landed';
}

/**
 * What an answer says, and what the page shows since: the newest only once a newer read has landed.
 * `then` is the next step that needs the newest on the page.
 */
export function withNewest(said: string, since: ReadSince, then = ''): string {
  if (since === 'running') return `${said} Reading the newest details.`;
  if (since === 'failed')
    return `${said} The newest details could not be read just now. Refresh to see what Fixora has on record.`;
  return `${said} This page now shows what Fixora has on record.${then === '' ? '' : ` ${then}`}`;
}
