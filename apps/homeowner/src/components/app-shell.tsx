'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { useServices, useSessionStatus } from '../lib/app-context';
import { HISTORY_WORDS } from '../lib/history/words';
import { recordScreensShown } from '../lib/records/release';
import { RECORD_WORDS } from '../lib/records/words';
import { ROUTES } from '../lib/routes';
import { NotificationsLink } from './notifications/notifications-link';
import { PwaNotices } from './pwa/pwa-notices';
import { ServicesLink } from './services/services-link';
import { SignOutButton } from './sign-out-button';

/**
 * The app frame: a skip link, the header with the navigation and the sign-out action, and the main
 * landmark. Shared file: FIX-HO-002 and FIX-HO-003 append navigation entries (plan D19).
 */
export function AppShell({ children }: { readonly children: ReactNode }) {
  const status = useSessionStatus();
  const { settings } = useServices();
  const path = usePathname();
  const here = (route: string) => (path === route ? { 'aria-current': 'page' as const } : {});
  const signedIn = status === 'signed_in' || status === 'session_expired';
  return (
    <div className={signedIn ? 'has-dock' : undefined}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell">
        <Link href={signedIn ? ROUTES.home : ROUTES.entry} className="brand">
          Fixora
        </Link>
        <nav aria-label="Main">
          <ul>
            {signedIn ? (
              <li className="dock" data-slot="1" data-icon="home">
                <Link href={ROUTES.home} {...here(ROUTES.home)}>
                  Home
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li className="dock" data-slot="2" data-icon="tools">
                <ServicesLink />
              </li>
            ) : null}
            {signedIn ? (
              // on a phone: the home passport on the home page, and "My homes" on the Account page
              <li className="menu-only">
                <Link href={ROUTES.property} {...here(ROUTES.property)}>
                  Property
                </Link>
              </li>
            ) : null}
            {signedIn && recordScreensShown(settings.appEnv) ? (
              // FIX-HO-016 D-17: not in a production build (D-2)
              <li className="menu-only">
                <Link href={ROUTES.maintenance}>{RECORD_WORDS.navLabel}</Link>
              </li>
            ) : null}
            {signedIn ? (
              // FIX-HO-015 D-10: the service history of a home
              <li className="dock" data-slot="4" data-icon="history">
                <Link href={ROUTES.history} {...here(ROUTES.history)}>
                  {HISTORY_WORDS.navLabel}
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li className="dock" data-slot="3" data-icon="add">
                <Link href={ROUTES.diagnose} {...here(ROUTES.diagnose)}>
                  Diagnose
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li className="dock" data-slot="5" data-icon="account">
                <Link href={ROUTES.account} {...here(ROUTES.account)}>
                  Account
                </Link>
              </li>
            ) : null}
            {signedIn ? (
              <li className="menu-only">
                <Link href={ROUTES.accountPrivacy} {...here(ROUTES.accountPrivacy)}>
                  Privacy
                </Link>
              </li>
            ) : null}
            {status === 'signed_in' ? (
              <li className="bell">
                <NotificationsLink />
              </li>
            ) : null}
            {signedIn && path !== ROUTES.account ? (
              // the design's portrait at the top right of a phone; no name is stored, so no initials
              <li className="to-account">
                <Link href={ROUTES.account}>Open account</Link>
              </li>
            ) : null}
            <li className={signedIn ? 'menu-only' : undefined}>
              <Link href={ROUTES.support}>Support</Link>
            </li>
            {signedIn && path !== ROUTES.account ? (
              // the Account page has its own, in the design's place
              <li className="menu-only">
                <SignOutButton />
              </li>
            ) : null}
          </ul>
        </nav>
      </header>
      <main id="main">
        <PwaNotices />
        {children}
      </main>
    </div>
  );
}
