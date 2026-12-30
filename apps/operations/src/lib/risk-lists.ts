import type { ReasonOption } from './reason-codes';
import { readableCode } from './words';

/**
 * The complaint categories and the incident reasons in words. The owner approved both lists for
 * Development and Staging on 2026-12-02 (`docs/runbooks/risk-working-lists.md`); the lists for Production
 * wait for counsel. The server holds the list in force and refuses a code that is not on it, so this copy
 * decides nothing. No read gives the list to the screen.
 */
const option = (code: string, label: string): ReasonOption => Object.freeze({ code, label });

export const COMPLAINT_CATEGORIES: readonly ReasonOption[] = Object.freeze([
  option('LATE_OR_NO_SHOW', 'Arrived late or did not come'),
  option('WORK_QUALITY', 'The work was done poorly'),
  option('INCOMPLETE_WORK', 'The job was left unfinished'),
  option('UNPROFESSIONAL_CONDUCT', 'Rude or unprofessional behavior'),
  option('SITE_LEFT_UNCLEAN', 'Mess or debris left behind'),
  option('PRICE_OR_SCOPE_DISPUTE', 'Disagreement about the price or what was agreed'),
  option('POOR_COMMUNICATION', 'No updates, or could not be reached'),
  option('OTHER', 'None of these'),
]);

export const INCIDENT_REASONS: readonly ReasonOption[] = Object.freeze([
  option('PROPERTY_DAMAGE', 'Damage to the home or belongings'),
  option('PERSONAL_INJURY', 'Somebody was hurt'),
  option('WATER_DAMAGE', 'A leak or flooding during the service'),
  option('FIRE_OR_ELECTRICAL_EVENT', 'Fire, shock or an electrical fault'),
  option('GAS_LEAK', 'A gas smell or leak'),
  option('SAFETY_HAZARD_FOUND', 'A dangerous condition found on site'),
  option('THEFT_OR_LOSS_REPORTED', 'Something was reported missing'),
  option('THREAT_OR_HARASSMENT', 'Threats or harassment'),
]);

/** A code of an older or another list is still shown, read as words. */
const wordsOf =
  (list: readonly ReasonOption[]) =>
  (code: string): string =>
    list.find((one) => one.code === code)?.label ?? readableCode(code);

export const complaintCategory = wordsOf(COMPLAINT_CATEGORIES);
export const incidentReason = wordsOf(INCIDENT_REASONS);
