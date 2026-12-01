/**
 * Every sentence of the service-history screen (FIX-HO-015 plan D-10 to D-14). One list, so the
 * source scan (AC-3) reads one place and a later wording change is one diff. No price, estimate,
 * payment or photo word exists here (W7-C10; OD-W7-09 placeholder: no evidence).
 */
export const HISTORY_WORDS = Object.freeze({
  navLabel: 'History',
  pageHeading: 'Service history',
  pageIntro:
    "The completed work you booked through Fixora for this home, newest first. Each visit shows your technician's record, which is separate from any preliminary result of a diagnosis.",
  empty:
    'No completed work is recorded for this home yet. Completed work you booked through Fixora appears here.',
  completed: 'Completed',
  trade: 'Trade',
  tradeUnknown: 'Trade not available',
  findingsHeading: 'Findings',
  partsHeading: 'Installed parts',
  outcomeHeading: 'Outcome',
  noFindings: 'No findings are recorded for this visit.',
  noParts: 'No installed parts are recorded for this visit.',
  noOutcome: 'No outcome is recorded yet.',
  outcomeWithoutSummary: 'An outcome is recorded.',
  textUnavailable: 'Fixora holds this record but cannot show its text here.',
  quantity: 'Quantity',
  observed: 'Observed',
  installed: 'Installed',
  recorded: 'Recorded',
  confirmedByTechnician: 'Confirmed by your technician',
  otherSource: 'Other source',
  correctedOne: 'One earlier record of this visit was corrected by your technician.',
  correctedMany: (count: number) =>
    `${String(count)} earlier records of this visit were corrected by your technician.`,
  seeWork: 'See the completed work',
  showOlder: 'Show older work',
  unreadable: 'Fixora answered in a form this app could not read, so the history is not shown.',
  tryAgain: 'Try again',
  stale: 'This may be out of date: Fixora could not be reached just now.',
  chooseHome: 'Choose a home to see its service history.',
  noHomes: 'You have no homes in Fixora yet.',
  addHome: 'Add your home',
  backToHome: 'Back to your home',
  linkFromDashboard: 'Service history for this home',
});
