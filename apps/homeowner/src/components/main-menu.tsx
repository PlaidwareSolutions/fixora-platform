'use client';

import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { unreadCount } from '../lib/notifications/unread-count';
import { openCount } from '../lib/services/open-count';

const some = (count: number | undefined): number =>
  count !== undefined && Number.isSafeInteger(count) && count > 0 ? count : 0;
const nothing = () => undefined;

/** What the closed menu hides: the numbers of its Notifications and Services entries. */
export function MenuLabel({
  unread,
  open,
}: {
  readonly unread: number | undefined;
  readonly open: number | undefined;
}) {
  const [notices, services] = [some(unread), some(open)];
  const parts = [
    ...(notices === 0 ? [] : [`${String(notices)} unread notification${notices === 1 ? '' : 's'}`]),
    ...(services === 0 ? [] : [`${String(services)} open service${services === 1 ? '' : 's'}`]),
  ];
  if (parts.length === 0) return <>Menu</>;
  return (
    <>
      Menu{' '}
      <span className="badge" aria-hidden="true">
        {notices + services > 99 ? '99+' : notices + services}
      </span>
      <span className="unseen">, {parts.join(', ')}</span>
    </>
  );
}

/**
 * The Main navigation: the bottom bar on a phone and the side menu on a wide window. Between the two
 * it opens from a "Menu" button (`screens.css`), so every entry is inside the window. Escape closes it
 * and gives the focus back; opening another page closes it.
 */
export function MainMenu({
  path,
  children,
}: {
  readonly path: string | null;
  readonly children: ReactNode;
}) {
  const [menu, setMenu] = useState({ path, open: false });
  // another page: closed, and still closed when the person comes back to this one
  if (menu.path !== path) setMenu({ path, open: false });
  const open = menu.open && menu.path === path;
  const unread = useSyncExternalStore(unreadCount.subscribe, unreadCount.get, nothing);
  const services = useSyncExternalStore(openCount.subscribe, openCount.get, nothing);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenu((now) => ({ ...now, open: false }));
      button.current?.focus();
    };
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="tablet-menu secondary"
        aria-expanded={open}
        aria-controls="main-menu"
        onClick={() => {
          setMenu({ path, open: !open });
        }}
      >
        <MenuLabel unread={unread} open={services} />
      </button>
      <nav aria-label="Main" id="main-menu" data-open={open}>
        {children}
      </nav>
    </>
  );
}
