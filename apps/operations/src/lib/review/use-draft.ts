'use client';

import { useCallback, useState } from 'react';

import { useServices } from '../app-context';

/**
 * A text field whose value outlives the component (FIX-OPSW-005 D7, hand-off M-2): the value is
 * written through to the in-memory draft store above the gate, and read back when the component
 * mounts again after the shell was removed and restored. Nothing goes to browser storage.
 */
export function useDraft(key: string): readonly [string, (value: string) => void] {
  const { drafts } = useServices();
  const [value, setValue] = useState(() => drafts.get(key) ?? '');
  const update = useCallback(
    (next: string) => {
      drafts.set(key, next);
      setValue(next);
    },
    [drafts, key],
  );
  return [value, update] as const;
}
