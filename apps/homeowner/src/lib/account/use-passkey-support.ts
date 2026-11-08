import { useSyncExternalStore } from 'react';

import { passkeysSupported } from './passkeys';

const never = (): (() => void) => () => undefined;

/** Whether this browser can use passkeys: false in the server render, read from the browser after. */
export function usePasskeySupport(): boolean {
  return useSyncExternalStore(
    never,
    () => passkeysSupported(window),
    () => false,
  );
}
