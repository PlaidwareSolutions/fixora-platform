/**
 * One-off notices that outlive a screen (FIX-HO-001 review 19): today only "the provider session may
 * still be live", raised when sign-out could not reach the provider. In memory only (no storage),
 * so it survives the client-side navigation to the entry screen and nothing else; never personal data.
 */
export type NoticeName = 'provider_session_may_be_live';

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
