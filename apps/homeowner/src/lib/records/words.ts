/**
 * The approved wording list of the maintenance and warranty screens (FIX-HO-016 plan D-3). Every
 * sentence those screens show is here and nowhere else: the wording scan
 * (`wording-scan.test-support.ts`) refuses the word "warranty" in any other module it scans, and
 * refuses every coverage, claim, insurance, expiry, due, reminder and guarantee word everywhere,
 * this list included (FD-13 statements 2 and 3; OD-W7-05, OD-W7-10).
 *
 * The wording is INTERIM (FD-13 statement 4; OD-W7-13 option A): shown in test environments only,
 * labelled on every screen with the founder's own label (round 16), and refused by a production build (`release.ts`). Counsel's wording
 * replaces this file (hand-off H-1). Nothing here states or implies that anything is covered, not
 * covered or claimable; dates are labelled as entered (D-5); the source is the household's, never
 * "you" (FIX-HOME-009 H-1, D-4).
 */

export const INTERIM_LABEL = 'INTERIM — pending counsel review';

export const RECORD_WORDS = Object.freeze({
  interimNote: 'The final wording of this page is being prepared.',
  notAvailable: 'This page is not available yet.',
  pageHeading: 'Maintenance and warranty records',
  pageIntro:
    'What your household recorded about this home. Fixora shows each entry as it was entered and does not check it.',
  linkToCenter: 'Maintenance and warranty records',
  navLabel: 'Maintenance',
  chooseHome: 'Choose a home to see its records.',
  noHomes: 'No home is added yet.',
  addHome: 'Add your home',
  backToHome: 'Back to your home',

  maintenanceHeading: 'Maintenance your household recorded',
  maintenanceEmpty: 'No maintenance is recorded for this home yet.',
  warrantyHeading: 'Warranty entries your household recorded',
  warrantyEmpty: 'No warranty entry is recorded for this home yet.',
  itemWarrantyHeading: 'Warranty entries for this item',
  itemWarrantyEmpty: 'No warranty entry is recorded for this item yet.',

  sourceTerm: 'Source',
  statusTerm: 'Status',
  sourceHousehold: 'Entered by your household',
  sourceOther: 'Other source',
  statusReported: 'Reported, not confirmed by Fixora',
  statusSuperseded: 'Corrected by a later entry',
  statusOther: 'Status not known to this app',

  subjectLabel: 'About',
  subjectHome: 'This home',
  subjectUnlisted: 'An item not listed for this home',
  providerLabel: 'Warranty provider, as entered',
  startLabel: 'Start date, as entered',
  endLabel: 'End date, as entered',
  performedLabel: 'Date done, as entered',
  descriptionLabel: 'What was done, as entered',
  recordedLabel: 'Recorded',
  notEntered: 'Not entered',

  showEarlier: 'Show earlier versions',
  hideEarlier: 'Hide earlier versions',
  earlierHeading: 'Earlier versions',
  showOlder: 'Show older entries',
  unreadable: 'Fixora sent these records in a form this app could not read, so none are shown.',
  stale: 'Fixora could not be reached just now, so these records may be out of date.',
  tryAgain: 'Try again',

  addMaintenance: 'Add maintenance',
  addWarranty: 'Add a warranty entry',
  correct: 'Correct this entry',
  formSubject: 'What it is about',
  formProvider: 'Warranty provider',
  formProviderHint: 'Up to 200 characters, on one line.',
  formStart: 'Start date (optional)',
  formEnd: 'End date (optional)',
  formPerformed: 'Date done',
  formDescription: 'What was done',
  formDescriptionHint: 'Up to 4000 characters. Line breaks are kept.',
  review: 'Review and confirm',
  cancel: 'Cancel',

  confirmAddHeading: 'You are about to record this entry',
  confirmCorrectHeading: 'You are about to correct this entry',
  confirmCorrectNote:
    'The entry you correct is kept as an earlier version. A correction cannot be removed in this app.',
  confirm: 'Confirm',
  back: 'Go back',
  sending: 'Sending',

  errorRequired: 'Enter this.',
  errorBlank: 'Enter something other than spaces.',
  errorProviderTooLong: 'Use 200 characters or fewer.',
  errorDescriptionTooLong: 'Use 4000 characters or fewer.',
  errorProviderLine: 'Use one line, without tabs or other control characters.',
  errorDescriptionControl: 'Remove tabs and other control characters. Line breaks are fine.',
  errorMalformed: 'This holds a character Fixora cannot store. Retype it.',
  errorDate: 'Enter a date that exists, as year-month-day.',
  errorEndBeforeStart: 'The end date is before the start date.',

  recorded: 'Fixora recorded the entry.',
  recordedCorrection: 'Fixora recorded the correction.',
  unreadableAnswer:
    'Fixora answered in a form this app could not read. The page now shows what Fixora has on record.',
  alreadyCorrected:
    'This entry was already corrected. Nothing was recorded from your correction. The page now shows what Fixora has on record.',
  archived:
    'This home is archived in Fixora, so entries cannot be added or corrected. Nothing was recorded.',
  subjectGone:
    'Fixora could not find what this entry is about. Nothing was recorded. The page now shows what Fixora has on record.',
  refused: 'Your account cannot add or correct entries for this home. Nothing was recorded.',
  invalid: 'Fixora did not accept this entry. Nothing was recorded. Check the entry and try again.',
  confirmClosed: 'The entry on this page changed before you confirmed, so nothing was sent.',
  gone: 'Nothing was recorded.',
  // a send without a clear answer may have arrived: "nothing was recorded" is not known
  notConfirmed:
    'Fixora has not confirmed this entry. You can confirm it again: the same entry is never recorded twice.',
});

export type RecordWordKey = keyof typeof RECORD_WORDS;

/** The same three, while the entries could not be read again: the page then shows nothing newer. */
export const RECORD_WORDS_NOT_READ = Object.freeze({
  unreadableAnswer:
    'Fixora answered in a form this app could not read, and the newest details could not be read just now. Wait a moment, then check your entries.',
  alreadyCorrected:
    'This entry was already corrected. Nothing was recorded from your correction. The newest details could not be read just now.',
  subjectGone:
    'Fixora could not find what this entry is about. Nothing was recorded. The newest details could not be read just now.',
});
