/**
 * Tells this application's other tabs that the person signed out, or was replaced, in this one
 * (FIX-OPSW-008 D-15). The session is shared by the tabs of a browser, and a tab opened from another
 * holds a copy of its session storage, so each tab must drop what it kept. The message says nothing but
 * that it happened. Without `BroadcastChannel` the other tabs find out at their next request.
 */
const CHANNEL = 'fixora.ops.signed-out';

export function otherTabs(onSignedOut: () => void): { readonly tell: () => void } {
  // read from `window`: nothing is opened during the server render
  if (typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') {
    return { tell: () => undefined };
  }
  const channel = new window.BroadcastChannel(CHANNEL);
  channel.onmessage = onSignedOut;
  return {
    tell: () => {
      channel.postMessage(null);
    },
  };
}
