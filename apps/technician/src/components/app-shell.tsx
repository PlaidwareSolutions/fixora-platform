'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { useServices, useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { AppInfo, PwaNotices } from './pwa/pwa-notices';
import { SyncNavLink } from './sync-center';

/**
 * The app frame (FIX-TECH-001 D7; Client Standard section 8): a skip link, the header with the
 * navigation and the sign-out action, and the main landmark. Navigation shows only what a signed-in
 * technician can open; it never decides access (every screen reads the server).
 */
export function AppShell({ children }: { readonly children: ReactNode }) {
  const status = useSessionStatus();
  const { session } = useServices();
  const router = useRouter();
  const signedIn = status === 'signed_in' || status === 'session_expired';
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell">
        <Link href={signedIn ? ROUTES.home : ROUTES.entry} className="brand">
          Fixora Technician
        </Link>
        <nav aria-label="Main">
          <ul>
            {signedIn ? (
              <li>
                <Link href={ROUTES.home}>My profile</Link>
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <Link href={ROUTES.offers}>Job offers</Link>
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <Link href={ROUTES.jobs}>My jobs</Link>
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <Link href={ROUTES.schedule}>Schedule</Link>
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <Link href={ROUTES.availability}>Availability</Link>
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <Link href={ROUTES.credentials}>Credentials</Link>
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <Link href={ROUTES.earnings}>Earnings</Link>
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <SyncNavLink />
              </li>
            ) : null}
            {signedIn ? (
              <li>
                <button
                  type="button"
                  onClick={() => {
                    void session.signOut().then(() => {
                      router.replace(ROUTES.entry);
                    });
                  }}
                >
                  Sign out
                </button>
              </li>
            ) : null}
          </ul>
        </nav>
      </header>
      <main id="main">
        {/* FIX-TECH-015: the update and local-state notices; the build identity in the footer */}
        <PwaNotices />
        {children}
      </main>
      <footer className="shell-footer">
        <AppInfo />
      </footer>
    </>
  );
}
