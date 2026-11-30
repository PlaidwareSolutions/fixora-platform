/**
 * The email switch-on record (FIX-ENG-006 plan D-4, D-12). Email reaches real people only after
 * counsel answers OD-W7-12 (consent) and OD-W7-13 (wording) and the founder says go (ADR-0020,
 * "What stays unchanged"). That moment is recorded HERE, by a reviewed change, never by
 * configuration: `null` until then.
 *
 * While it is `null`:
 * - no deployable may compose the email channel or its delivery webhook (`EMAIL_PROVIDER=resend`
 *   refuses the start: `@fixora/platform-notifications/resend`, `emailSenderSelectionFrom`);
 * - every `EMAIL` preference is ignored by the send's recheck (G-HO-017-2), whatever Customer &
 *   Identity stores.
 *
 * Once set, `switchedOnAt` is also the instant before which a stored `EMAIL` preference is ignored
 * (G-HO-017-2 option B): only a preference the person changed at or after it counts.
 */
export interface EmailSwitchOn {
  /** ISO-8601 instant from which email may reach real people. */
  readonly switchedOnAt: string;
  /** Where counsel's answers and the founder's go are recorded. */
  readonly decisionRecord: string;
}

export const EMAIL_SWITCH_ON: EmailSwitchOn | null = null;

/** The instant of a switch-on record, or `null` for none or an unreadable one (fail closed). */
export function switchedOnInstant(record: EmailSwitchOn | null | undefined): Date | null {
  if (record === null || record === undefined) return null;
  const at = new Date(record.switchedOnAt);
  return Number.isFinite(at.getTime()) ? at : null;
}
