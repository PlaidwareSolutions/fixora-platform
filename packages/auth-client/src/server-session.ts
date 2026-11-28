/**
 * @fixora/auth-client/server-session: the browser half of a staff application's backend-for-frontend
 * (FIX-SEC-005; ADR-0013 option C). Vendor-free; it talks only to the application's own origin.
 */
export { createServerSessionSignInProvider } from './adapters/server-session.js';
export type { ServerSessionSignInOptions } from './adapters/server-session.js';
