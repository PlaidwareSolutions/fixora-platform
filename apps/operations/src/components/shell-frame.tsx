'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { navigationFor } from '../lib/access';
import { SignOutButton } from './sign-out-button';

/**
 * The shell for a granted person (FIX-OPSW-001 D13): skip link, header with the navigation the
 * server's permission list shows, sign-out, and the main landmark. Rendered only by the gate.
 */
export function ShellFrame({
  permissions,
  children,
}: {
  readonly permissions: readonly string[];
  readonly children: ReactNode;
}) {
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell">
        <span className="brand">Fixora operations</span>
        <nav aria-label="Main">
          <ul>
            {navigationFor(permissions).map((entry) => (
              <li key={entry.path}>
                <Link href={entry.path}>{entry.label}</Link>
              </li>
            ))}
            <li>
              <SignOutButton />
            </li>
          </ul>
        </nav>
      </header>
      <main id="main">{children}</main>
    </>
  );
}
