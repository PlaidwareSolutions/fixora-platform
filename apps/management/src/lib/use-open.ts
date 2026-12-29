'use client';

import { usePathname } from 'next/navigation';
import { type SyntheticEvent, useCallback, useState } from 'react';

import { useServices } from './app-context';

/**
 * Whether a closed-by-default part of a screen is open. Kept beside what was typed in it (the
 * in-memory draft store, per person), so a form is still open when the screen comes back after a
 * sign-in in place or a lost connection. The page's address is part of the key: a panel opened on one
 * policy or campaign is not open on the next. `inUse` opens it at first for something begun inside it.
 */
export function useOpen(
  id: string,
  inUse = false,
): {
  readonly open: boolean;
  /** Opens it for something in use that came into it. */
  readonly show: () => void;
  readonly onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void;
} {
  const { drafts } = useServices();
  const key = openKey(usePathname(), id);
  const [open, setOpen] = useState(() => inUse || drafts.get(key) === 'yes');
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
  const show = useCallback(() => {
    setOpen(true);
  }, []);
  return { open, show, onToggle };
}

const openKey = (path: string | null, id: string): string => `open:${path ?? ''}:${id}`;

/** The key of a command panel's open state on one page: writing 'yes' opens it when it next mounts. */
export const openPanelKey = (path: string | null, id: string): string =>
  openKey(path, `panel:${id}`);
