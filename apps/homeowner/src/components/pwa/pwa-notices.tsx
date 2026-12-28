'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { useServices } from '../../lib/app-context';
import { isCriticalPath } from '../../lib/pwa/critical';
import { installOfferFor } from '../../lib/pwa/install-controller';
import { updateNoticeFor } from '../../lib/pwa/update-controller';
import { AppInfoView, InstallOfferView, UpdateNoticeView } from './pwa-views';

/**
 * The update and install notices of the app frame (FIX-HO-018 D5, D6, D8). The route decides
 * whether the page is in a critical workflow; nothing is offered there (a required update still is).
 * At most one notice at a time: an update before an install offer.
 */
export function PwaNotices() {
  const { pwa } = useServices();
  const pathname = usePathname();
  const held = isCriticalPath(pathname);
  // in the same step that shows the page: with an ordinary effect a reload that was due could still
  // run in the moment after a critical page appeared (G-HO-018-FLAKE-4)
  useLayoutEffect(() => {
    pwa.updates.setHeld(held);
    pwa.install.setHeld(held);
  }, [pwa, held]);
  const update = useSyncExternalStore(
    (listener) => pwa.updates.subscribe(listener),
    () => pwa.updates.getSnapshot(),
    () => pwa.updates.getSnapshot(),
  );
  const install = useSyncExternalStore(
    (listener) => pwa.install.subscribe(listener),
    () => pwa.install.getSnapshot(),
    () => pwa.install.getSnapshot(),
  );
  // the held flag of the render, not the effect's: a notice never flashes on a critical page
  const notice = updateNoticeFor({ ...update, held: update.held || held });
  const offer =
    notice === 'none' ? installOfferFor({ ...install, held: install.held || held }) : 'none';
  useEffect(() => {
    pwa.install.shown(offer);
  }, [pwa, offer]);
  const status = useRef<HTMLDivElement>(null);
  const applying = notice === 'applying' || notice === 'applying_held';
  useEffect(() => {
    // the button that had focus is gone: focus the status text, never the page body (review m10)
    if (applying) status.current?.focus();
  }, [applying]);
  return (
    <>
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
      <InstallOfferView
        offer={offer}
        onInstall={() => {
          void pwa.install.accept();
        }}
        onDismiss={() => {
          pwa.install.dismiss();
        }}
      />
    </>
  );
}

/** The support page's "About this app" (section 11's build identity). */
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
