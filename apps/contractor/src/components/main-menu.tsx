'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';

import { unreadBadge } from '../lib/notifications';

/** The number beside a name; the name read out (`aria-label`) says it in words. Nothing at zero. */
export function UnreadBadge({ count }: { readonly count: number | undefined }) {
  const badge = unreadBadge(count);
  return badge === undefined ? null : (
    <span className="badge" aria-hidden="true">
      {/* the space: what is seen must be part of the name read out */} {badge.shown}
    </span>
  );
}

/**
 * The Main navigation: always open on a wide window; on a narrow one it opens from a "Menu" button
 * (`workspace.css`), so every entry is inside the window. Escape closes it and gives the focus back;
 * opening a page closes it, also the one that is open already.
 */
export function MainMenu({
  opened,
  unread,
  children,
}: {
  /** Which opening of which page this is: another one closes the menu. */
  readonly opened: string;
  /** The unread notices, which the closed menu would hide. */
  readonly unread: number | undefined;
  readonly children: ReactNode;
}) {
  const [menu, setMenu] = useState({ opened, open: false });
  // another page: closed, and still closed when the person comes back to this one
  if (menu.opened !== opened) setMenu({ opened, open: false });
  const open = menu.open && menu.opened === opened;
  const said = unreadBadge(unread)?.words;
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
        className="menu-button secondary"
        aria-label={
          said === undefined ? undefined : `Menu, ${said} notification${unread === 1 ? '' : 's'}`
        }
        aria-expanded={open}
        aria-controls="main-menu"
        onClick={() => {
          setMenu({ opened, open: !open });
        }}
      >
        Menu
        <UnreadBadge count={unread} />
      </button>
      <nav aria-label="Main" id="main-menu" data-open={open}>
        {children}
      </nav>
    </>
  );
}
