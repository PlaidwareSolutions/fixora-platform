import { type SupportContact, readSupportContact } from './support-contact.js';

/**
 * The business settings that exist (ADR-0024). The list is code: a key that is not here is refused by
 * every command and never read, and the database holds a value only for a key it has a rule for. A
 * second setting is a change of this file, of the database rule and of the contract, reviewed as one.
 */
export const SUPPORT_CONTACT = 'SUPPORT_CONTACT';

export type SettingKey = typeof SUPPORT_CONTACT;
export type SettingValue = SupportContact;

export interface SettingDeclaration {
  readonly key: SettingKey;
  readonly description: string;
  readonly read: typeof readSupportContact;
}

export const BUSINESS_SETTINGS: readonly SettingDeclaration[] = Object.freeze([
  Object.freeze({
    key: SUPPORT_CONTACT,
    description: 'The phone number, email address and hours on the support pages.',
    read: readSupportContact,
  }),
]);

export const MAX_SETTING_KEY_LENGTH = 64;
const SETTING_KEY = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

export function isSettingKeyText(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_SETTING_KEY_LENGTH && SETTING_KEY.test(value)
  );
}

export function settingOf(key: string): SettingDeclaration | undefined {
  return BUSINESS_SETTINGS.find((setting) => setting.key === key);
}
