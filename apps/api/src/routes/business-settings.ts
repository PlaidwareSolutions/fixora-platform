import { definePermission } from '@fixora/platform-auth';
import {
  BUSINESS_SETTING_CHANGE_ALREADY_OPEN,
  BUSINESS_SETTING_CHANGE_NOT_FOUND,
  BUSINESS_SETTING_DECIDER_INELIGIBLE,
  BUSINESS_SETTING_DRAFTER_INELIGIBLE,
  BUSINESS_SETTING_NOT_DECLARED,
  BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED,
  BUSINESS_SETTING_REASON_REQUIRED,
  BUSINESS_SETTING_REQUEST_INVALID,
  BUSINESS_SETTING_SECOND_PERSON_REQUIRED,
  BUSINESS_SETTING_TRANSITION_NOT_ALLOWED,
  BUSINESS_SETTING_VALUE_INVALID,
  type BusinessSettingListDto,
  type SettingCommandResult,
  type SettingCommands,
  type SupportContact,
  isSettingKeyText,
} from '@fixora/platform-business-settings';
import {
  DATABASE_COMMIT_UNKNOWN,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_STATEMENT_FAILED,
  DATABASE_UNAVAILABLE,
  type Transaction,
  VERSION_CONFLICT,
} from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  API_PREFIX,
  type ApiRequest,
  type ApiResponse,
  type RouteDefinition,
  defineRoute,
} from '../http/router.js';
import { staffAccess } from '../http/staff-access.js';

/**
 * The business setting routes (FIX-MGMT-008 Part 2, ADR-0024). Six staff routes under
 * `/api/v1/manage/business-settings`, for `platform_admin` only (migration
 * `identity-business-setting-permissions`), and one read for everybody: the support contact in use.
 * Approving and activating are staff power actions, as for a policy version. Every step is idempotent
 * and runs its one command in the request transaction, which writes only `platform` rows.
 */

const OWNER = 'FIX-MGMT-008';

export const BUSINESS_SETTING_READ = definePermission({
  key: 'business-setting.read',
  owner: OWNER,
  description:
    'List the business settings with the value in use and the open change (GET /manage/business-settings).',
});

export const BUSINESS_SETTING_DRAFT = definePermission({
  key: 'business-setting.draft',
  owner: OWNER,
  description: 'Draft a change of a business setting and send it for approval, with a reason.',
});

export const BUSINESS_SETTING_DECIDE = definePermission({
  key: 'business-setting.decide',
  owner: OWNER,
  description:
    "Approve, activate or decline a change of a business setting, with a reason; never approve one's own draft (privileged).",
});

/** The permissions this module declares, in the shape the authorization matrix reads. */
export const BUSINESS_SETTING_PERMISSIONS = Object.freeze([
  Object.freeze({ permission: BUSINESS_SETTING_READ, resourceType: null }),
  Object.freeze({ permission: BUSINESS_SETTING_DRAFT, resourceType: null }),
  Object.freeze({ permission: BUSINESS_SETTING_DECIDE, resourceType: null }),
]);

export interface BusinessSettingRoutesOptions {
  readonly list: () => Promise<BusinessSettingListDto>;
  /** The contact in use, or null; kept for a short time by the process. */
  readonly supportContact: () => Promise<SupportContact | null>;
  readonly commands: SettingCommands;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function invalid(field: string): AppError {
  return new AppError(BUSINESS_SETTING_REQUEST_INVALID, { details: { fields: [field] } });
}

function settingKey(request: ApiRequest): string {
  const value = request.params.settingKey;
  if (!isSettingKeyText(value)) throw invalid('setting_key');
  return value;
}

function changeId(request: ApiRequest): string {
  const value = request.params.changeId;
  if (value === undefined || !UUID.test(value)) throw invalid('business_setting_change_id');
  return value;
}

function actor(request: ApiRequest): { readonly type: 'user'; readonly userId: string } {
  const resolved = request.actor;
  if (resolved?.kind !== 'user') {
    throw new Error('a business setting route was reached without a registered actor');
  }
  return Object.freeze({ type: 'user', userId: resolved.id });
}

function transactionOf(request: ApiRequest): Transaction {
  if (request.transaction === undefined) {
    throw new Error('a business setting command was reached without its request transaction');
  }
  return request.transaction;
}

function answer(result: SettingCommandResult): ApiResponse {
  return {
    status: result.outcome === 'created' ? 201 : 200,
    data: result.data as unknown as JsonValue,
  };
}

/** What an anonymous read of the database can answer. */
const READ_ERRORS = [
  DATABASE_UNAVAILABLE,
  DATABASE_STATEMENT_FAILED,
  DATABASE_SERIALIZATION_FAILURE,
  DATABASE_COMMIT_UNKNOWN,
];
/** What every step of an existing change can answer. */
const STEP_ERRORS = [
  BUSINESS_SETTING_REQUEST_INVALID,
  BUSINESS_SETTING_REASON_REQUIRED,
  BUSINESS_SETTING_NOT_DECLARED,
  BUSINESS_SETTING_CHANGE_NOT_FOUND,
  BUSINESS_SETTING_TRANSITION_NOT_ALLOWED,
  VERSION_CONFLICT,
];
/** What an approval and an activation can answer beside them. */
const EFFECT_ERRORS = [
  BUSINESS_SETTING_VALUE_INVALID,
  BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED,
  BUSINESS_SETTING_DRAFTER_INELIGIBLE,
  BUSINESS_SETTING_DECIDER_INELIGIBLE,
];

export function businessSettingRoutes(options: BusinessSettingRoutesOptions): RouteDefinition[] {
  const { list, supportContact, commands } = options;
  // the path is checked before authorisation, so a malformed key or id is a 400 for every caller
  const onSetting = (request: ApiRequest) => {
    settingKey(request);
    return undefined;
  };
  const onChange = (request: ApiRequest) => {
    settingKey(request);
    changeId(request);
    return undefined;
  };
  const step = (
    name: 'validate' | 'approve' | 'activate' | 'decline',
    route: {
      readonly operationId: string;
      readonly access: ReturnType<typeof staffAccess>;
      readonly errors: RouteDefinition['errors'];
    },
  ) =>
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/business-settings/:settingKey/changes/:changeId/${name}`,
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      concurrency: 'expected-version',
      ...route,
      handle: async (request) =>
        answer(
          await commands[name](transactionOf(request), {
            actor: actor(request),
            settingKey: settingKey(request),
            changeId: changeId(request),
            body: request.body,
          }),
        ),
    });
  return [
    defineRoute({
      method: 'GET',
      path: `${API_PREFIX}/support-contact`,
      operationId: 'getSupportContact',
      auth: 'anonymous',
      errors: READ_ERRORS,
      handle: async () => {
        const contact = await supportContact();
        return {
          status: 200,
          // the four parts by name: nothing else a stored value may hold is ever answered
          data: {
            support_contact:
              contact === null
                ? null
                : {
                    phone: contact.phone,
                    email: contact.email,
                    hours: contact.hours,
                    placeholder: contact.placeholder,
                  },
          },
        };
      },
    }),
    defineRoute({
      method: 'GET',
      path: `${API_PREFIX}/manage/business-settings`,
      operationId: 'listBusinessSettings',
      auth: 'authenticated',
      access: staffAccess({ permission: BUSINESS_SETTING_READ }),
      errors: [],
      handle: async () => ({ status: 200, data: (await list()) as unknown as JsonValue }),
    }),
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/manage/business-settings/:settingKey/changes`,
      operationId: 'draftBusinessSettingChange',
      auth: 'authenticated',
      body: 'json',
      idempotency: 'required',
      access: staffAccess({ permission: BUSINESS_SETTING_DRAFT, resource: onSetting }),
      errors: [
        BUSINESS_SETTING_REQUEST_INVALID,
        BUSINESS_SETTING_VALUE_INVALID,
        BUSINESS_SETTING_REASON_REQUIRED,
        BUSINESS_SETTING_NOT_DECLARED,
        BUSINESS_SETTING_CHANGE_ALREADY_OPEN,
        BUSINESS_SETTING_TRANSITION_NOT_ALLOWED,
        VERSION_CONFLICT,
      ],
      handle: async (request) =>
        answer(
          await commands.draft(transactionOf(request), {
            actor: actor(request),
            settingKey: settingKey(request),
            body: request.body,
          }),
        ),
    }),
    step('validate', {
      operationId: 'validateBusinessSettingChange',
      access: staffAccess({ permission: BUSINESS_SETTING_DRAFT, resource: onChange }),
      errors: [...STEP_ERRORS, BUSINESS_SETTING_VALUE_INVALID],
    }),
    step('approve', {
      operationId: 'approveBusinessSettingChange',
      access: staffAccess(
        { permission: BUSINESS_SETTING_DECIDE, resource: onChange },
        { powerAction: true },
      ),
      errors: [...STEP_ERRORS, ...EFFECT_ERRORS, BUSINESS_SETTING_SECOND_PERSON_REQUIRED],
    }),
    step('activate', {
      operationId: 'activateBusinessSettingChange',
      access: staffAccess(
        { permission: BUSINESS_SETTING_DECIDE, resource: onChange },
        { powerAction: true },
      ),
      errors: [...STEP_ERRORS, ...EFFECT_ERRORS],
    }),
    step('decline', {
      operationId: 'declineBusinessSettingChange',
      access: staffAccess({ permission: BUSINESS_SETTING_DECIDE, resource: onChange }),
      errors: STEP_ERRORS,
    }),
  ];
}
