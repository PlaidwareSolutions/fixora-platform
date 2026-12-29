'use client';

import { useCallback } from 'react';

import type { CaseDeps, CaseResult } from '../cases/case-api';
import { useCaseDeps } from '../cases/use-case-data';
import type { CaseRead } from '../cases/use-case-data';
import { useRead } from '../use-read';

/**
 * One service-exception list's read (FIX-OPSW-011 Part 2, D-10), through the shared `useRead`: on
 * open, on visibility, when back online and on Refresh, with no timer (OD-W8-20). `after` is the
 * page the screen shows (undefined is the first page); `enabled` false sends nothing, so a list the
 * person's key does not allow is never asked for.
 */

export type ListReader<T> = (deps: CaseDeps, after: string | undefined) => Promise<CaseResult<T>>;

export const EXCEPTIONS_ROUTE = '/ops/exceptions';

export function useExceptionList<T>(
  reader: ListReader<T>,
  after: string | undefined,
  enabled: boolean,
  reportName: string,
  route: string = EXCEPTIONS_ROUTE,
): CaseRead<T> {
  const deps = useCaseDeps();
  const read = useCallback((d: CaseDeps) => reader(d, after), [reader, after]);
  return useRead(deps, enabled ? read : undefined, { name: reportName, route });
}
