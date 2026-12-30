'use client';

import { type CSSProperties, useEffect, useState } from 'react';

/** Long enough for a screen reader to notice the empty message, too short for a person to. */
const NOTICED_MS = 100;

/**
 * Whether the words of `answer` may be given to a screen reader now: a moment after the answer was
 * handed in. Another one starts again, also with the same words: a second answer that reads like the
 * first is said too. `undefined`: nothing to say yet.
 */
export function useGiven(answer: object | undefined): boolean {
  const [given, setGiven] = useState<object | undefined>(undefined);
  useEffect(() => {
    if (answer === undefined) return;
    const timer = setTimeout(() => {
      setGiven(answer);
    }, NOTICED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [answer]);
  return answer !== undefined && given === answer;
}

/**
 * For a message that comes onto the page together with its own `role="status"`. A screen reader says
 * what changes inside a status it already knows; one that arrives with its words in it is often said
 * by nobody (VoiceOver with Safari). So the status arrives first and its words a moment later. The
 * words keep their place meanwhile, so nothing on the page moves. Give the result as the `style` of
 * the element around the words, inside the status.
 */
export function useAnnounced(answer: object): CSSProperties | undefined {
  return useGiven(answer) ? undefined : { visibility: 'hidden' };
}
