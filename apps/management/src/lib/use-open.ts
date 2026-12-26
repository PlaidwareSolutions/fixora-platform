'use client';

import { type SyntheticEvent, useCallback, useState } from 'react';

import { useServices } from './app-context';

/**
 * Whether a closed-by-default part of a screen is open. Kept beside what was typed in it (the
 * in-memory draft store, per person), so a form is still open when the screen comes back after a
 * sign-in in place or a lost connection.
 */
export function useOpen(id: string): {
  readonly open: boolean;
  readonly onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void;
} {
  const { drafts } = useServices();
  const key = `open:${id}`;
  const [open, setOpen] = useState(() => drafts.get(key) === 'yes');
  const onToggle = useCallback(
    (event: SyntheticEvent<HTMLDetailsElement>) => {
      // a disclosure inside this one reports its own change
      if (event.target !== event.currentTarget) return;
      const next = event.currentTarget.open;
      if (next) drafts.set(key, 'yes');
      else drafts.delete(key);
      setOpen(next);
    },
    [drafts, key],
  );
  return { open, onToggle };
}

/** The key of a command panel's open state: writing 'yes' opens it the next time it mounts. */
export const openPanelKey = (id: string): string => `open:panel:${id}`;
