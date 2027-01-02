/**
 * @fixora/auth-client (FIX-HO-001): the sign-in port, the session controller and the deep-link
 * store of the Fixora web clients. Browser-safe and vendor-free: adapters live on their own
 * entries (`@fixora/auth-client/fixture`; the identity provider's adapter on its own entry), so a
 * client bundles only the adapter it composes.
 */
export { NO_ORIGINS, OAUTH_PROVIDERS, SIGN_IN_METHODS } from './port.js';
export type {
  ContentSecurityOrigins,
  OAuthProviderName,
  PasskeyEntry,
  PasskeyListOutcome,
  RegisterPasskeyOutcome,
  RestoreOutcome,
  SecondFactorEnrolment,
  SecondFactorOutcome,
  SecondFactorPort,
  SecondFactorStatus,
  SignInFailureReason,
  SignInMethodName,
  SignInOutcome,
  SignInProvider,
  SignInRequest,
  StartEnrolmentOutcome,
} from './port.js';
export { SessionChangedError, createSessionController } from './session.js';
export type {
  BoundSession,
  ExpiredAnswer,
  SessionController,
  SessionControllerOptions,
  SessionListener,
  SessionState,
  SessionStatus,
} from './session.js';
export { DESTINATION_KEY, createDestinationStore, isSafePath } from './destination.js';
export type { DestinationStore, KeyValueStorage } from './destination.js';
