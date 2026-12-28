'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';

import { useServices, useSessionStatus } from '../lib/app-context';
import { ROUTES } from '../lib/routes';
import { holdStrayTaps } from '../lib/second-tap';
import { ConnectionBanner } from './connection-banner';
import { CountedLink, NavCountsReader, useNavCounts } from './nav-counts';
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
  const path = usePathname();
  const here = (route: string) => (path === route ? { 'aria-current': 'page' as const } : {});
  useEffect(() => holdStrayTaps(window), []);
  const counts = useNavCounts();
  const signedIn = status === 'signed_in' || status === 'session_expired';
  return (
    <div className={signedIn ? 'has-dock workspace' : 'welcome'}>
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
              <li className="dock" data-slot="1" data-icon="inbox">
                <CountedLink
                  href={ROUTES.offers}
                  name="Job offers"
                  count={counts.offers}
                  one="open"
                  many="open"
                  current={path === ROUTES.offers}
                />
              </li>
            ) : null}
            {signedIn ? (
              <li className="dock" data-slot="2" data-icon="calendar">
                <Link href={ROUTES.schedule} {...here(ROUTES.schedule)}>
                  Schedule
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li className="dock" data-slot="3" data-icon="calendar">
                <Link href={ROUTES.calendar} {...here(ROUTES.calendar)}>
                  Calendar
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li className="dock" data-slot="4" data-icon="tools">
                <Link href={ROUTES.jobs} {...here(ROUTES.jobs)}>
                  My jobs
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li className="dock" data-slot="5" data-icon="account">
                <Link href={ROUTES.home} {...here(ROUTES.home)}>
                  My profile
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li data-icon="history">
                <Link href={ROUTES.availability} {...here(ROUTES.availability)}>
                  Availability
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li data-icon="badge">
                <Link href={ROUTES.credentials} {...here(ROUTES.credentials)}>
                  Credentials
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li data-icon="wallet">
                <Link href={ROUTES.earnings} {...here(ROUTES.earnings)}>
                  Earnings
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li data-icon="sync">
                <SyncNavLink />
              </li>
            ) : null}
            {signedIn ? (
              <li data-icon="bell">
                <CountedLink
                  href={ROUTES.notifications}
                  name="Notifications"
                  count={counts.unread}
                  one="unread"
                  many="unread"
                  current={path === ROUTES.notifications}
                  testId="nav-notifications"
                />
              </li>
            ) : null}
            {signedIn ? (
              <li data-icon="exit">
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
        {signedIn ? <ConnectionBanner /> : null}
        {status === 'signed_in' ? <NavCountsReader /> : null}
        {children}
      </main>
      <footer className="shell-footer">
        <AppInfo />
      </footer>
    </div>
  );
}
