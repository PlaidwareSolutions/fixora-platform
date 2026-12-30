'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useSyncExternalStore } from 'react';

import { type KeptDenial, navigationFor } from '../lib/access';
import { NAV_ICON, currentEntry } from '../lib/nav-icons';
import { ShellContext, actionsAllowed } from '../lib/shell-context';
import { NotForRealData } from './common/not-for-real-data';
import { MainMenu } from './main-menu';
import { SignOutButton, useFieldInPlace } from '@fixora/staff-shell';

/**
 * The shell for a granted person (FIX-OPSW-001 D13; FIX-MGMT-001 D7, D9): skip link, header with the
 * navigation the server's permission list shows, sign-out, the main landmark, and the notices that
 * switch authoritative actions off (offline, or the last access re-ask could not be answered).
 * Rendered only by the gate.
 */

const subscribeOnline = (listener: () => void): (() => void) => {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
};

/** Whether the browser says it is offline; false during the server render. */
export function useOffline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => !navigator.onLine,
    () => false,
  );
}

export function ShellFrame(props: {
  readonly permissions: readonly string[];
  readonly userId?: string | undefined;
  /** The last access re-ask could not be answered: the grant is kept and screens switch actions off. */
  readonly degraded?: KeptDenial | undefined;
  /** Asks the server for access again. */
  readonly onRetry?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const offline = useOffline();
  return <ShellView {...props} offline={offline} />;
}

/** The shell's rendering for a known connectivity (exported for the component tests). */
export function ShellView({
  permissions,
  userId,
  degraded,
  offline,
  onRetry,
  children,
}: {
  readonly permissions: readonly string[];
  readonly userId?: string | undefined;
  readonly degraded?: KeptDenial | undefined;
  readonly offline: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const allowed = actionsAllowed({ offline, degraded });
  const path = usePathname();
  useFieldInPlace();
  return (
    <div className="workspace">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell">
        <span className="brand">Fixora management</span>
        <MainMenu path={path}>
          <NotForRealData place="menu" />
          <ul>
            {navigationFor(permissions).map((entry) => (
              <li key={entry.path} data-icon={NAV_ICON[entry.path]}>
                <Link href={entry.path} aria-current={currentEntry(path, entry.path, '/manage')}>
                  {entry.label}
                </Link>
              </li>
            ))}
            <li data-icon="exit">
              <SignOutButton />
            </li>
          </ul>
        </MainMenu>
      </header>
      <aside className="test-top" aria-label="Test version">
        <NotForRealData place="page" />
      </aside>
      <main id="main">
        {offline ? (
          <p className="notice" role="status" data-testid="offline">
            You are offline. Changes are switched off until you are back online; Fixora is then
            asked again before anything can be changed.
          </p>
        ) : null}
        {degraded === undefined ? null : (
          <p className="notice" role="status" data-testid="degraded">
            Fixora could not be reached to re-check your access. You can keep reading and typing,
            but actions are switched off until it answers. Come back to this tab or go online to try
            again.{' '}
            {onRetry === undefined ? null : (
              <button type="button" onClick={onRetry}>
                Try again
              </button>
            )}
          </p>
        )}
        {/* data-actions states what every screen is told (D9), so a browser test can read it */}
        <div data-actions={allowed ? 'on' : 'off'}>
          <ShellContext.Provider
            value={{
              userId,
              permissions,
              degraded,
              offline,
              actionsAllowed: allowed,
              retryAccess: onRetry,
            }}
          >
            {children}
          </ShellContext.Provider>
        </div>
      </main>
    </div>
  );
}
