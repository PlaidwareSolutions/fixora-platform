'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';

/**
 * The Main navigation: always open on a wide window; on a narrow one it opens from a "Menu" button
 * (`workspace.css`), so every entry is inside the window. Escape closes it and gives the focus back;
 * opening another page closes it.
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
        aria-expanded={open}
        aria-controls="main-menu"
        onClick={() => {
          setMenu({ path, open: !open });
        }}
      >
        Menu
      </button>
      <nav aria-label="Main" id="main-menu" data-open={open}>
        {children}
      </nav>
    </>
  );
}
