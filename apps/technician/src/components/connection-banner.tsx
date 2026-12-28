'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { useServices } from '../lib/app-context';
import { isOnline, onLineChange } from '../lib/connectivity';
import { ROUTES } from '../lib/routes';

/** The words of the banner (static-markup testable). `kept` is undefined while it is not known whose. */
export function ConnectionBannerView({
  online,
  kept,
  onSync,
}: {
  readonly online: boolean;
  readonly kept: number;
  /** On the Sync page itself the list is on the page. */
  readonly onSync: boolean;
}) {
  const shown = !online || (kept > 0 && !onSync);
  return (
    <div
      className={shown ? 'line-banner' : undefined}
      data-line={online ? 'online' : 'offline'}
      data-testid="line-banner"
    >
      <p aria-live="polite" aria-atomic="true">
        {online ? null : (
          <>
            <strong>No connection.</strong> This page may be out of date.{' '}
          </>
        )}
        {kept === 0 || onSync
          ? null
          : `${String(kept)} saved on this device, not confirmed by Fixora yet.`}
      </p>
      {kept === 0 || onSync ? null : (
        <Link href={ROUTES.sync} data-testid="line-banner-sync">
          See what waits
        </Link>
      )}
    </div>
  );
}

/**
 * On every page while a person is signed in: whether this device says it has a connection, and how
 * much of the person's own work waits on it. A hint from the device, never a claim about the server;
 * another person's kept work is not counted (the owner is the server's word, `lib/offline-replay.ts`).
 */
export function ConnectionBanner() {
  const { offline } = useServices();
  const path = usePathname();
  const online = useSyncExternalStore(onLineChange, isOnline, () => true);
  const [kept, setKept] = useState(0);
  useEffect(() => {
    const count = (): void => {
      const owner = offline.replayer.knownOwner();
      setKept(owner === undefined ? 0 : offline.queue.list(owner).length);
    };
    count();
    const stopQueue = offline.queue.subscribe(count);
    const stopReplayer = offline.replayer.onChange(count);
    return () => {
      stopQueue();
      stopReplayer();
    };
  }, [offline]);
  return <ConnectionBannerView online={online} kept={kept} onSync={path === ROUTES.sync} />;
}
