import { type UnresolvedValue, unresolved } from '@fixora/platform-policy';

/**
 * The governed placeholders of the Fulfillment values no founder has decided (FIX-FUL-004 decisions
 * D-13, D-15). Each names the register row it waits for; none carries a number. A job that would read
 * one logs `deferred` and acts on nothing, in every environment, until a deciding requirement replaces
 * the placeholder with the founder's value (`docs/execution/wave-4/founder-decisions-needed.md`).
 */

/** When a request is declared unfulfilled, and what follows: OD-W4-10 (open). */
export const UNFULFILLED_AFTER: UnresolvedValue = unresolved('OD-W4-10');

/** Where an ETA comes from: OD-W4-06 (open). `RecalculateETA` is not built until it is decided. */
export const ETA_SOURCE: UnresolvedValue = unresolved('OD-W4-06');

/**
 * How a technician or a homeowner is reminded of an appointment: Engagement is Wave 7 and OD-W4-07 is
 * open. `AppointmentReminderProjection` is not built until it is decided.
 */
export const REMINDER_LEAD: UnresolvedValue = unresolved('OD-W4-07');
