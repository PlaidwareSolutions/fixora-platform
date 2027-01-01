/**
 * @fixora/platform-business-settings (FIX-MGMT-008 Part 2, ADR-0024): values staff change that are
 * neither a policy, a feature flag nor process configuration. Server-only; it authorises nothing (the
 * route pipeline does) and publishes no event.
 */
export * from './errors.js';
export {
  SETTING_AUDIT_ACTIONS,
  SETTING_AUDIT_RESOURCE,
  createSettingCommands,
} from './commands.js';
export type {
  DraftSettingChangeInput,
  SettingActor,
  SettingChangeDto,
  SettingCommandResult,
  SettingCommands,
  SettingStaffGrants,
  SettingStepInput,
} from './commands.js';
export { SUPPORT_CONTACT_TTL_MS, createSettingReads, createSupportContactSource } from './reads.js';
export type { BusinessSettingDto, BusinessSettingListDto, SettingVersionDto } from './reads.js';
export { BUSINESS_SETTINGS, SUPPORT_CONTACT, isSettingKeyText } from './settings.js';
export { readSupportContact } from './support-contact.js';
export type { SupportContact } from './support-contact.js';
