'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useServices, useSessionStatus } from '../lib/app-context';
import { NAV_ICON, currentEntry } from '../lib/nav-icons';
import { noticesChanged, noticesWanted, unreadBadge } from '../lib/notifications';
import { ROLE_LABEL, navFor } from '../lib/org-context';
import { useOrganization } from '../lib/organization';
import { ROUTES } from '../lib/routes';
import { UnreadContext, useUnread } from '../lib/use-unread';
import { MainMenu, UnreadBadge } from './main-menu';

/**
 * The app frame (FIX-CON-001 D-8): a skip link, the header with the role-aware navigation and the
 * sign-out action, and the main landmark (focusable so the skip link and a route change can place
 * focus in it). Navigation entries come from the derived role; hiding an
 * entry is a convenience, the server refuses what a role may not do.
 */
export function AppShell({ children }: { readonly children: ReactNode }) {
  const status = useSessionStatus();
  const { session } = useServices();
  const { view } = useOrganization();
  const router = useRouter();
  const pathname = usePathname();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  // FIX-CON-012: after a client-side navigation, keyboard and screen-reader users start at the new
  // page, not on the link they pressed (which has just left the screen). The first render keeps the
  // browser's own start of page.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus({ preventScroll: true });
  }, [pathname]);
  // removing somebody opens from Team and roles, so that entry is the one marked
  const section = pathname === ROUTES.members ? `${ROUTES.team}/members` : pathname;
  const signedIn = status === 'signed_in' || status === 'session_expired';
  const entries = view.phase === 'ready' ? navFor(view.role) : [];
  const unread = useUnread(
    entries.some(({ href }) => href === ROUTES.notifications),
    pathname,
  );
  // an entry pressed on its own page: nothing opens, so the menu closes, the page goes back to its
  // top with the focus as after a navigation, and the notifications are read again
  const [presses, setPresses] = useState(0);
  const pressed = (href: string) => {
    if (href !== pathname) return;
    setPresses((value) => value + 1);
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    if (href !== ROUTES.notifications) return;
    noticesWanted.tell();
    noticesChanged.tell();
  };
  const said = unreadBadge(unread.count)?.words;
  return (
    <div className={signedIn ? 'workspace' : undefined}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="shell">
        <Link href={signedIn ? ROUTES.dashboard : ROUTES.entry} className="brand">
          Fixora for contractors
        </Link>
        <MainMenu opened={`${pathname}#${String(presses)}`} unread={unread.count}>
          <ul>
            {entries.map((entry) => (
              <li key={entry.href} data-icon={NAV_ICON[entry.href]}>
                <Link
                  href={entry.href}
                  onClick={() => {
                    pressed(entry.href);
                  }}
                  aria-current={currentEntry(section, entry.href, ROUTES.dashboard)}
                  aria-label={
                    entry.href === ROUTES.notifications && said !== undefined
                      ? `${entry.label}, ${said}`
                      : undefined
                  }
                >
                  {entry.label}
                  {entry.href === ROUTES.notifications ? (
                    <UnreadBadge count={unread.count} />
                  ) : null}
                </Link>
              </li>
            ))}
            {view.phase === 'ready' ? (
              <li className="shell-role" data-testid="shell-role">
                {ROLE_LABEL[view.role]}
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
        </MainMenu>
      </header>
      <main id="main" ref={main} tabIndex={-1}>
        <UnreadContext value={unread}>{children}</UnreadContext>
      </main>
    </div>
  );
}
