import type { SessionState } from '@fixora/auth-client';

/**
 * What `Protected` (`components/protected.tsx`) renders for a session state (G-CMD-RETRY-PERSON-1,
 * FIX-TECH-CMD-RETRY-PERSON plan section 0.2): the protected screen only while signed in or
 * expired (the person signs in again in place), always under a key that names the session epoch.
 * A person-changing arrival moves the epoch (a new key: React unmounts the old screen and mounts a
 * new one), and a sign-out renders no screen, so every screen's mount binding is dropped with it.
 */
export type ProtectedView =
  | { readonly screen: false }
  | { readonly screen: true; readonly key: string; readonly expired: boolean };

export function protectedView(state: SessionState, base: string): ProtectedView {
  if (state.status !== 'signed_in' && state.status !== 'session_expired') return { screen: false };
  return {
    screen: true,
    key: `${base}-${String(state.epoch ?? 0)}`,
    expired: state.status === 'session_expired',
  };
}
