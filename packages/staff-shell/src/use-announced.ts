'use client';

import { type CSSProperties, useEffect, useState } from 'react';

/** Long enough for a screen reader to notice the empty message, too short for a person to. */
const NOTICED_MS = 100;

/**
 * For a message that comes onto the page together with its own `role="status"`. A screen reader says
 * what changes inside a status it already knows; one that arrives with its words in it is often said
 * by nobody (VoiceOver with Safari). So the status arrives first and its words a moment later. The
 * words keep their place meanwhile, so nothing on the page moves. Give the result as the `style` of
 * the element around the words, inside the status.
 */
export function useAnnounced(): CSSProperties | undefined {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setShown(true);
    }, NOTICED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return shown ? undefined : { visibility: 'hidden' };
}
