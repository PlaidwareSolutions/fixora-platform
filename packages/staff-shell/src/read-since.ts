'use client';

import { useState } from 'react';

import type { ReadSince } from './repeatable.js';

/** The reads of the screen a notice stands on. */
export interface ScreenReads {
  /** The last read of the record did not answer. A lost connection alone is not that. */
  readonly failed: boolean;
  /** A read is in flight. */
  readonly running: boolean;
}

/**
 * What became of the read that follows an answer. A screen asks for that read together with showing
 * the answer, and a read in flight before is superseded, so nothing counts as read again until no
 * read is running. Once one has answered, a later read does not take that back unless it fails.
 * `unsaid` is for a notice that no read follows: the refusal of a read, or of a form of its own.
 */
export function useReadSince(answer: object, reads: ScreenReads | 'unsaid'): ReadSince {
  const [landed, setLanded] = useState<object | undefined>(undefined);
  if (reads === 'unsaid') return 'unsaid';
  const known = landed === answer;
  if (!known && !reads.running && !reads.failed) setLanded(answer);
  if (!known && reads.running) return 'running';
  return reads.failed ? 'failed' : 'landed';
}
