'use client';

import { useEffect, useRef, useState } from 'react';

import { holdsAny } from '../access';
import { useShell } from '../shell-context';
import { readCompany } from './credential-api';
import { COMPANY_READ_PERMISSION } from './permissions';
import { useCredentialDeps } from './use-credential-data';

/** How many names are asked for at once. */
const AT_ONCE = 5;

/**
 * The legal names of the companies a list points to, by the company's own read. An account without
 * its key (G-OPSW-007-7) asks for none and sees the codes, as before. The names come after the list, a
 * few at a time and shown together, so that its rows seldom move; one that cannot be read leaves its
 * code. The list never waits for a name and is never refused for one. `rows` is a new array when the
 * list was read again, and what is still missing is asked for then.
 */
export function useCompanyNames(
  rows: readonly { readonly contractor_id: string }[] | undefined,
): ReadonlyMap<string, string> {
  const deps = useCredentialDeps();
  const { permissions = [] } = useShell();
  const mayRead = holdsAny(permissions, COMPANY_READ_PERMISSION);
  const known = useRef(new Map<string, string>());
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!mayRead || deps === undefined || rows === undefined) return;
    const left = new AbortController();
    const gone = (): boolean => left.signal.aborted;
    const missing = [...new Set(rows.map((row) => row.contractor_id))].filter(
      (id) => !known.current.has(id),
    );
    void (async () => {
      for (let from = 0; from < missing.length; from += AT_ONCE) {
        if (gone()) return;
        await Promise.all(
          missing.slice(from, from + AT_ONCE).map(async (id) => {
            const company = await readCompany(deps, id);
            if (company.ok) known.current.set(id, company.data.legal_name);
          }),
        );
        if (gone()) return;
        setNames(new Map(known.current));
      }
    })();
    return () => {
      left.abort();
    };
  }, [deps, mayRead, rows]);
  return names;
}
