/**
 * The screen says it is disconnected (specification section 11). `children` names what waits for the
 * connection; the screen itself switches its actions off and reads again when back online.
 */
export function OfflineNotice({ children }: { readonly children: string }) {
  return (
    <p className="notice" role="status" data-testid="offline">
      You are offline. {children}
    </p>
  );
}
