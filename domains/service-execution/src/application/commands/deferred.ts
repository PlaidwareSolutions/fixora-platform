import { type UnresolvedValue, unresolved } from '@fixora/platform-policy';

/**
 * The governed placeholders of the Service Execution values no founder has decided (FIX-SVC-004
 * decision D-11). Each names the register row it waits for; none carries a number. The job that
 * would read one is not built until a deciding requirement replaces the placeholder with the
 * founder's value (`docs/execution/wave-5/founder-decisions-needed.md`).
 */

/**
 * When a pending scope change counts as stale and who is reminded: OD-W5-06 option A sets no expiry
 * and no reminder (a pending change stays pending and surfaces to a person); the window of option B
 * is the founder's. `StaleScopeChangeReminder` is not built.
 */
export const STALE_SCOPE_CHANGE_AFTER: UnresolvedValue = unresolved('OD-W5-06');

/**
 * When the homeowner is reminded to sign off: OD-W5-09 option C, "the reminder job does not run" (no
 * review window, no auto-close). `CustomerSignoffReminder` is not built.
 */
export const SIGNOFF_REMINDER_AFTER: UnresolvedValue = unresolved('OD-W5-09');

/**
 * The four jobs of specification section 16 and why none runs in Wave 5 (plan D-11). The worker
 * schedules no Service Execution job; a test holds this list to the manifest's `jobs`.
 */
export const SERVICE_JOBS_NOT_BUILT = Object.freeze({
  CompletionEvidenceValidation:
    'attach verifies the stored object before UPLOADED; no source lets a job reject a verified object or abandon a pending upload',
  StaleScopeChangeReminder: 'OD-W5-06 option A: no expiry and no reminder',
  CustomerSignoffReminder: 'OD-W5-09 option C: the reminder job does not run',
  HomeIntelligenceProjection:
    'Home Intelligence consumes PART_INSTALLED and SERVICE_OUTCOME_RECORDED itself (FIX-VS-008, Wave 7)',
} as const);
