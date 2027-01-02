/**
 * @fixora/staff-shell (FIX-SEC-005 Part 2b; OD-W8-28 A): the shared client shell of the two staff
 * web applications. Browser-safe; names no vendor; holds no configuration. Each application passes
 * its profile (`StaffShellProfile`) and its own sign-in provider composition.
 */
export {
  KEPT_DENIALS,
  MULTI_FACTOR_CODE,
  RECENT_SIGN_IN_CODE,
  SESSION_TOO_OLD_CODE,
  accessFromResult,
  decideContext,
  holdsAny,
  navigationFor,
  nextAccess,
} from './access.js';
export type { AccessState, DenialState, EntryPermission, KeptDenial, NavEntry } from './access.js';
export { gate } from './gate.js';
export type { GateOutcome, RetryKind, ScreenState } from './gate.js';
export { createDraftStore } from './drafts.js';
export type { DraftStore } from './drafts.js';
export {
  CARRIED_OUT_BEFORE,
  type EarlierUnknown,
  refusedWith,
  repeatable,
  withEarlier,
  type ReadSince,
  withReadAgain,
} from './repeatable.js';
export { type ScreenReads, useReadSince } from './read-since.js';
export { createNoticeStore } from './notices.js';
export type { NoticeName, NoticeStore } from './notices.js';
export { consoleSink, createReporter, silentSink } from './reporting.js';
export type { ClientReport, ClientReporter, ReportKind, ReportSink } from './reporting.js';
export { guardDrafts } from './person-guard.js';
export { guardSessionLimit } from './session-limit.js';
export { contentSecurityPolicy, securityHeaders } from './security-headers.js';
export type { SecurityHeaderOptions } from './security-headers.js';
export type { StaffShellProfile } from './profile.js';
export {
  AppContext,
  StaffServicesProvider,
  buildStaffServices,
  useNotice,
  useServices,
  useSessionState,
} from './services.js';
export type { AppServices, BuildStaffServicesInput, StaffClientSettings } from './services.js';
export { afterAccessAnswer, nextStored, useAccess } from './use-access.js';
export type { StoredAccess } from './use-access.js';
export { AccessGate, GateView } from './access-gate.js';
export { SecondFactor } from './second-factor.js';
export { SignInForm } from './sign-in-form.js';
export { SignOutButton } from './sign-out-button.js';
export { PageTitle } from './page-title.js';
export { AboutThisApp } from './about-app.js';
export { CopyButton } from './copy-button.js';
export {
  SKIPPED_TIME,
  TwiceNote,
  When,
  clockText,
  dayText,
  instantOfLocal,
  localTimeProblem,
  ownZone,
  twiceText,
  type WhenOptions,
  utcText,
  whenText,
} from './when.js';
export { StateView } from './state-view.js';
export {
  MoreButton,
  ReadButton,
  RefreshButton,
  Told,
  oncePerPress,
  useAskedRead,
} from './read-buttons.js';
export { usePageRead } from './page-reads.js';
export { hasJustArrived } from './arrival.js';
export { useAnnounced, useGiven } from './use-announced.js';
export {
  focusIsOwed,
  nothingFocused,
  personInField,
  takeFocus,
  useConfirmFocus,
  useFieldInPlace,
  useFocusIsOwed,
} from './use-confirm-focus.js';
export { plainAction, plainName } from './plain.js';
