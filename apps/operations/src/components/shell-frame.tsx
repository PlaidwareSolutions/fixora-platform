'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { type KeptDenial, navigationFor } from '../lib/access';
import { NAV_ICON, currentEntry } from '../lib/nav-icons';
import { ShellContext } from '../lib/shell-context';
import { MainMenu } from './main-menu';
import { AboutThisApp, SignOutButton, useFieldInPlace } from '@fixora/staff-shell';

/**
 * The shell for a granted person (FIX-OPSW-001 D13): skip link, header with the navigation the
 * server's permission list shows, sign-out, and the main landmark. Rendered only by the gate.
 */
export function ShellFrame({
  permissions,
  userId,
  degraded,
  onRetry,
  children,
}: {
  readonly permissions: readonly string[];
  readonly userId?: string | undefined;
  /** The last access re-ask could not be answered: the grant is kept and screens switch actions off. */
  readonly degraded?: KeptDenial | undefined;
  /** Asks the server for access again. */
  readonly onRetry?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const path = usePathname();
  useFieldInPlace();
  return (
    <div className="workspace">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell">
        <span className="brand">Fixora operations</span>
        <MainMenu path={path}>
          <ul>
            {navigationFor(permissions).map((entry) => (
              <li key={entry.path} data-icon={NAV_ICON[entry.path]}>
                <Link href={entry.path} aria-current={currentEntry(path, entry.path, '/ops')}>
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
      <main id="main">
        {degraded === undefined ? null : (
          <p className="notice" role="status" data-testid="degraded">
            Fixora could not be reached to re-check your access. You can keep reading and typing,
            but actions are switched off until it answers. Come back to this tab or go online to try
            again.{' '}
            {onRetry === undefined ? null : (
              <button type="button" className="secondary" onClick={onRetry}>
                Try again
              </button>
            )}
          </p>
        )}
        <ShellContext.Provider value={{ permissions, userId, degraded, retryAccess: onRetry }}>
          {children}
        </ShellContext.Provider>
        <AboutThisApp />
      </main>
    </div>
  );
}
