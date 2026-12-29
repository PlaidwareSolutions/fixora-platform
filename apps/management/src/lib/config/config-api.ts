import type {
  BusinessSettingChangeResponse,
  BusinessSettingListResponse,
} from '@fixora/api-client';
import { refusedWith } from '@fixora/staff-shell';

import {
  type CommandDeps,
  type CommandResult,
  keyed,
  readWith,
  submit,
  submitRepeatable,
} from '../commands/command-api';
import type { Contact, OpenChange } from './contact';
import { type ConfigRefusal, configRefusalOf } from './refusals';

/** Every call of `/manage/config` (FIX-MGMT-008 Part 2), through the shared command layer. */
export type ConfigResult<T> = CommandResult<T, ConfigRefusal>;

export const SUPPORT_CONTACT = 'SUPPORT_CONTACT';

export const readSettings = (
  deps: CommandDeps,
): Promise<ConfigResult<BusinessSettingListResponse>> =>
  readWith(deps, configRefusalOf, (correlationId) =>
    deps.api.call('listBusinessSettings', { correlationId }),
  );

/** A new contact, or (without one) the contact of the version before; `version` is the one in use. */
export function draftChange(
  deps: CommandDeps,
  version: number,
  contact: Contact | undefined,
  reason: string,
): Promise<ConfigResult<BusinessSettingChangeResponse>> {
  const expected = version === 0 ? {} : { expected_version: version };
  const body =
    contact === undefined
      ? ({ kind: 'rollback', ...expected, reason } as const)
      : ({ kind: 'change', ...expected, value: contact, reason } as const);
  return submitRepeatable(
    deps,
    configRefusalOf,
    refusedWith('BUSINESS_SETTING_CHANGE_ALREADY_OPEN'),
    'config:draft',
    contact ?? { back: version },
    body,
    (intent) =>
      deps.api.call('draftBusinessSettingChange', {
        params: { settingKey: SUPPORT_CONTACT },
        body,
        ...keyed(intent),
      }),
  );
}

export type ChangeStep = 'validate' | 'approve' | 'activate' | 'decline';

export function takeStep(
  deps: CommandDeps,
  step: ChangeStep,
  change: OpenChange,
  reason: string,
): Promise<ConfigResult<BusinessSettingChangeResponse>> {
  const id = change.business_setting_change_id;
  const params = { settingKey: change.setting_key, changeId: id };
  const body = { expected_version: change.version, reason };
  return submit(deps, configRefusalOf, `config:${step}:${id}`, body, (intent) => {
    const input = { params, body, ...keyed(intent) };
    switch (step) {
      case 'validate':
        return deps.api.call('validateBusinessSettingChange', input);
      case 'approve':
        return deps.api.call('approveBusinessSettingChange', input);
      case 'activate':
        return deps.api.call('activateBusinessSettingChange', input);
      case 'decline':
        return deps.api.call('declineBusinessSettingChange', input);
    }
  });
}
