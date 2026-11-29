/**
 * One-off notices that outlive a screen (FIX-OPSW-001): "the provider session may still be live",
 * raised when sign-out could not reach the provider, and (FIX-SEC-004) "your 8-hour staff session
 * ended", raised when the server refused the session for its age, and (FIX-MGMT-001 D10) "sign in
 * again to confirm it is you", raised when the server's recent sign-in check refused. In memory only (no storage),
 * so it survives the client-side navigation to the entry screen and nothing else; never personal data.
 */
export type NoticeName =
  | 'provider_session_may_be_live'
  /** FIX-SEC-004: the server refused the session as past the staff limit; the app signed out. */
  | 'staff_session_limit'
  /** FIX-MGMT-001 D10: a power action needs a sign-in from the last 15 minutes; the person signs in again. */
  | 'recent_sign_in_required';

export interface NoticeStore {
  raise(name: NoticeName): void;
  has(name: NoticeName): boolean;
  dismiss(name: NoticeName): void;
  subscribe(listener: () => void): () => void;
}

export function createNoticeStore(): NoticeStore {
  const raised = new Set<NoticeName>();
  const listeners = new Set<() => void>();
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  return Object.freeze({
    raise(name: NoticeName) {
      if (!raised.has(name)) {
        raised.add(name);
        changed();
      }
    },
    has: (name: NoticeName) => raised.has(name),
    dismiss(name: NoticeName) {
      if (raised.delete(name)) changed();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
