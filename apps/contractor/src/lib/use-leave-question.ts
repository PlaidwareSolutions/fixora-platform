'use client';

import { useEffect } from 'react';

/** The address a click leads to in this app, or undefined when it leaves this page as it is. */
export function leavesTo(
  event: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'target'>,
  here: { readonly origin: string; readonly pathname: string },
): string | undefined {
  // a new tab or window leaves this page open
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return undefined;
  const target = event.target as {
    closest?: (selector: string) => HTMLAnchorElement | null;
  } | null;
  const link = target?.closest?.('a[href]') ?? null;
  if (link === null || (link.target !== '' && link.target !== '_self')) return undefined;
  const to = new URL(link.href);
  // the skip link and other places on this page
  if (to.origin !== here.origin || to.pathname === here.pathname) return undefined;
  return `${to.pathname}${to.search}${to.hash}`;
}

/**
 * While `unsaved`, a link to another page of the app is held and `ask` gets its address; closing or
 * reloading the page gets the browser's own question.
 */
export function useLeaveQuestion(unsaved: boolean, ask: (href: string) => void): void {
  useEffect(() => {
    if (!unsaved) return;
    const onClick = (event: MouseEvent): void => {
      const href = leavesTo(event, window.location);
      if (href === undefined) return;
      event.preventDefault();
      event.stopPropagation(); // before the router's own handler
      ask(href);
    };
    const onUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [unsaved, ask]);
}
