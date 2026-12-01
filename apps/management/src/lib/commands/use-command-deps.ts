'use client';

import { useMemo } from 'react';

import { useServices } from '../app-context';
import type { CommandDeps } from './command-api';

/** The call dependencies of a screen, or `undefined` before the API client exists. */
export function useCommandDeps(): CommandDeps | undefined {
  const { api, session, drafts } = useServices();
  return useMemo(
    () => (api === undefined ? undefined : { api, session, drafts }),
    [api, session, drafts],
  );
}
