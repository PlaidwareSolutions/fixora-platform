'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { useServices } from '../../lib/app-context';
import { isCriticalPath } from '../../lib/pwa/critical';
import { NOTHING_REJECTED } from '../../lib/pwa/local-state';
import { updateNoticeFor } from '../../lib/pwa/update-controller';
import { AppInfoView, LocalStateNoticeView, UpdateNoticeView } from './pwa-views';

/**
 * The update and local-state notices of the app frame (FIX-TECH-015 D5, D6, D8). The route decides
 * whether the page is in a critical workflow; nothing is offered there. The local-state notice is
 * shown on any page until acknowledged.
 */
export function PwaNotices() {
  const { pwa } = useServices();
  const pathname = usePathname();
  const held = isCriticalPath(pathname);
  // with the page, not a moment after it: a reload that is due must not fall in between
  useLayoutEffect(() => {
    pwa.updates.setHeld(held);
  }, [pwa, held]);
  const update = useSyncExternalStore(
    (listener) => pwa.updates.subscribe(listener),
    () => pwa.updates.getSnapshot(),
    () => pwa.updates.getSnapshot(),
  );
  const rejected = useSyncExternalStore(
    (listener) => pwa.localState.subscribe(listener),
    () => pwa.localState.getSnapshot(),
    () => NOTHING_REJECTED,
  );
  // the held flag of the render, not the effect's: a notice never flashes on a critical page
  const notice = updateNoticeFor({ ...update, held: update.held || held });
  const status = useRef<HTMLDivElement>(null);
  const applying =
    notice === 'applying' || notice === 'applying_held' || notice === 'applying_words';
  useEffect(() => {
    // the button that had focus is gone: focus the status text, never the page body
    if (applying) status.current?.focus();
  }, [applying]);
  return (
    <>
      <LocalStateNoticeView
        outcome={rejected}
        onAcknowledge={() => {
          pwa.localState.acknowledge();
        }}
      />
      <UpdateNoticeView
        notice={notice}
        statusRef={status}
        onUpdate={() => {
          pwa.updates.apply();
        }}
        onDismiss={() => {
          pwa.updates.dismiss();
        }}
      />
    </>
  );
}

/** "About this app" (section 11's build identity), in the footer of every page. */
export function AppInfo() {
  const { settings } = useServices();
  return (
    <AppInfoView
      version={settings.client.version}
      buildId={settings.client.buildId}
      deployedAt={settings.release.deployedAt}
      apiContractRange={settings.release.apiContractRange}
    />
  );
}
