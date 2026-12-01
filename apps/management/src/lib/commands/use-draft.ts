'use client';

import { useCallback, useState } from 'react';

import { useServices } from '../app-context';

/**
 * A text field whose value outlives the component (the Operations `useDraft`, FIX-OPSW-005 D7): the
 * value is written through to the in-memory draft store above the gate and read back when the
 * component mounts again after the shell was removed and restored (a step-up sign-in, a second
 * factor). `initial` is the value shown when nothing is kept. Nothing goes to browser storage.
 */
export function useDraft(
  key: string,
  initial = '',
): readonly [string, (value: string) => void, () => void] {
  const { drafts } = useServices();
  const [value, setValue] = useState(() => drafts.get(key) ?? initial);
  const update = useCallback(
    (next: string) => {
      drafts.set(key, next);
      setValue(next);
    },
    [drafts, key],
  );
  const reset = useCallback(() => {
    drafts.delete(key);
    setValue(initial);
  }, [drafts, key, initial]);
  return [value, update, reset] as const;
}
