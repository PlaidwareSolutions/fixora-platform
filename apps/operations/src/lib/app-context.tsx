'use client';

import {
  AppContext,
  type AppServices as SharedAppServices,
  StaffServicesProvider,
  type StaffShellProfile,
  buildStaffServices,
  useNotice,
  useServices as useSharedServices,
  useSessionState,
} from '@fixora/staff-shell';
import { type ReactNode, useEffect, useState } from 'react';

import { SessionNotice } from '../components/session-notice';
import { ShellFrame } from '../components/shell-frame';
import { loadAccess } from './load-access';
import { otherTabs } from './other-tabs';
import { releaseKeys } from './payments/release-keys';
import type { ClientSettings } from './settings';
import { createSignInProvider } from './sign-in-provider';

/**
 * The client services of the operations app (FIX-OPSW-001): the shared services of `@fixora/staff-shell` (FIX-SEC-005 Part 2b) composed with this
 * app's profile and its own sign-in provider. Built once per page load from the settings the server
 * passed; the session is restored in an effect, so the server render never shows the shell.
 */
export type AppServices = SharedAppServices<ClientSettings>;
export { AppContext, useNotice, useSessionState };

/** This application as the shared shell sees it (section 13.2): presentation and composition only. */
export const PROFILE: StaffShellProfile = Object.freeze({
  brand: 'Fixora operations',
  homePath: '/ops',
  idPrefix: 'ops',
  copy: Object.freeze({
    sign_in_required: {
      body: 'Fixora operations is for Fixora staff. Sign in with your work email.',
    },
    not_registered: { title: 'Your account is not set up for operations' },
    second_factor_required: {
      body: 'Staff accounts need a second factor: a six-digit code from an authenticator app. The server asked for it before showing any case.',
    },
  }),
  loadAccess,
  ShellFrame,
  SessionNotice,
});

/** The services with this app's settings type. */
export function useServices(): AppServices {
  return useSharedServices() as AppServices;
}

function tabStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

/** The composition root, exported so a test can prove its wiring (sign-out and person guard). */
export function build(settings: ClientSettings): AppServices {
  // the tab's storage is handed to the provider only for the development fixture, which keeps its
  // test token there; Fixora code itself never reads or writes it
  const services = buildStaffServices({
    settings,
    profile: PROFILE,
    createProvider: (extras) => createSignInProvider(settings, tabStorage(), extras),
  });
  // FIX-OPSW-007 D-10 (FIX-MGMT-001 D10): the "sign in again to confirm it is you" notice belongs to
  // one step-up only
  services.session.subscribe((state) => {
    if (state.status === 'signed_in' || state.status === 'signed_out') {
      services.notices.dismiss('recent_sign_in_required');
    }
  });
  // FIX-OPSW-008 D-15: a kept refund or payout request ends with the person: at sign-out, here or in
  // another tab, when someone else signs in, and when the page finds nobody signed in
  const tabs = otherTabs(() => {
    releaseKeys.clear();
    services.drafts.clear();
    // not `markExpired`: a request waiting to be sent again by itself is dropped as well
    services.session.endedElsewhere();
  });
  services.session.onSignOut(() => {
    releaseKeys.clear();
    tabs.tell();
  });
  services.session.subscribe((state) => {
    if (state.status === 'signed_out') releaseKeys.clear();
  });
  return services;
}

export function AppProviders({
  settings,
  children,
}: {
  readonly settings: ClientSettings;
  readonly children: ReactNode;
}) {
  const [services] = useState(() => build(settings));
  useEffect(() => {
    void services.session.restore();
  }, [services]);
  return <StaffServicesProvider services={services}>{children}</StaffServicesProvider>;
}
