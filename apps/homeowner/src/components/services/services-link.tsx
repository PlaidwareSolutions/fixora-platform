'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';

import { useServices, useSessionState } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { mayChangeCount, openCount } from '../../lib/services/open-count';

/** The menu's "Services", with the number of open ones while it is known. */
export function ServicesLink() {
  const path = usePathname();
  const { session } = useServices();
  const { epoch } = useSessionState();
  const count = useSyncExternalStore(openCount.subscribe, openCount.get, () => undefined);
  useEffect(() => {
    if (mayChangeCount(path)) openCount.set(undefined);
  }, [path]);
  // another person, or no one: the number was not theirs
  useEffect(
    () => () => {
      openCount.set(undefined);
    },
    [session, epoch],
  );
  return <ServicesLinkView count={count} here={path === ROUTES.services} />;
}

export function ServicesLinkView({
  count,
  here,
}: {
  readonly count: number | undefined;
  readonly here: boolean;
}) {
  const shown = count !== undefined && count > 0;
  return (
    <Link href={ROUTES.services} aria-current={here ? 'page' : undefined}>
      Services
      {shown ? (
        <>
          {' '}
          <span className="badge">
            {count > 99 ? '99+' : count}
            <span className="unseen"> open</span>
          </span>
        </>
      ) : null}
    </Link>
  );
}
