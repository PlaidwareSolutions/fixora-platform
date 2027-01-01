import { recordAuditEvent } from '@fixora/platform-audit';
import { MAX_VERSION, type Transaction, VERSION_CONFLICT } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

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
} from './errors.js';
import {
  type ChangeStatus,
  type NextStatus,
  type SettingChange,
  settingStore,
} from './repository.js';
import {
  type SettingDeclaration,
  type SettingValue,
  isSettingKeyText,
  settingOf,
} from './settings.js';

/**
 * The write path of the business settings (FIX-MGMT-008 Part 2, ADR-0024). One person drafts a value
 * and sends it for approval, another approves it, and it is then activated as the next version.
 * Going back drafts the value of the version before the one in use, and takes the same steps.
 *
 * Every step names the version its caller read, carries a reason and writes one audit row in the
 * caller's transaction. The value is checked again at every step, so one the rules no longer accept
 * goes no further. Authorisation happened before, in the route pipeline. No event is published.
 */

export const SETTING_AUDIT_RESOURCE = 'business_setting_change';
export const SETTING_AUDIT_ACTIONS = Object.freeze({
  draft: 'platform.business_setting.draft',
  validate: 'platform.business_setting.validate',
  approve: 'platform.business_setting.approve',
  activate: 'platform.business_setting.activate',
  decline: 'platform.business_setting.decline',
} as const);

const MAX_REASON_LENGTH = 1000;
const CONTROL_CHARACTER = /\p{Cc}/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface SettingActor {
  readonly type: 'user';
  readonly userId: string;
}

export interface DraftSettingChangeInput {
  readonly actor: SettingActor;
  readonly settingKey: string;
  /** `{ kind: 'change', expected_version?, value, reason }` or `{ kind: 'rollback', expected_version, reason }`. */
  readonly body: unknown;
}

export interface SettingStepInput {
  readonly actor: SettingActor;
  readonly settingKey: string;
  readonly changeId: string;
  /** `{ expected_version, reason }`: the version of the change its caller read. */
  readonly body: unknown;
}

export interface SettingChangeDto {
  readonly business_setting_change_id: string;
  readonly setting_key: string;
  readonly kind: 'change' | 'rollback';
  /** The version of the setting the draft was made from (0: none was ever in use). */
  readonly base_version: number;
  readonly value: SettingValue;
  readonly restores_version: number | null;
  readonly status: ChangeStatus;
  readonly drafted_by: string;
  readonly drafted_at: string;
  readonly approved_by: string | null;
  readonly approved_at: string | null;
  readonly applied_version: number | null;
  /** The version of this change: what the next step names. */
  readonly version: number;
}

export interface SettingCommandResult {
  readonly outcome: 'created' | 'changed';
  readonly data: SettingChangeDto;
}

export function changeDto(change: SettingChange): SettingChangeDto {
  return Object.freeze({
    business_setting_change_id: change.id,
    setting_key: change.setting,
    kind: change.kind === 'CHANGE' ? 'change' : 'rollback',
    base_version: change.baseVersion,
    value: change.value,
    restores_version: change.restoresVersion,
    status: change.status,
    drafted_by: change.draftedBy,
    drafted_at: change.draftedAt.toISOString(),
    approved_by: change.approvedBy,
    approved_at: change.approvedAt === null ? null : change.approvedAt.toISOString(),
    applied_version: change.appliedVersion,
    version: change.version,
  });
}

function requestInvalid(
  fields: readonly string[],
  unknownFields: readonly string[] = [],
): AppError {
  return new AppError(BUSINESS_SETTING_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
    unknownFields,
  });
}

function readBody(value: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw requestInvalid(['body']);
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) throw requestInvalid(unknown, unknown);
  return value;
}

function readReason(body: Readonly<Record<string, unknown>>): string {
  const { reason } = body;
  if (
    typeof reason !== 'string' ||
    reason.trim() === '' ||
    reason.length > MAX_REASON_LENGTH ||
    CONTROL_CHARACTER.test(reason)
  ) {
    throw new AppError(BUSINESS_SETTING_REASON_REQUIRED);
  }
  return reason;
}

function readVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value >= MAX_VERSION) {
    throw requestInvalid(['expected_version']);
  }
  return value;
}

function assertActor(value: unknown): SettingActor {
  if (isRecord(value) && value.type === 'user' && typeof value.userId === 'string') {
    if (UUID.test(value.userId)) return Object.freeze({ type: 'user', userId: value.userId });
  }
  throw new TypeError('a business setting command needs an actor { type: user, userId }');
}

function declared(key: unknown): SettingDeclaration {
  if (!isSettingKeyText(key)) throw requestInvalid(['setting_key']);
  const setting = settingOf(key);
  if (setting === undefined) throw new AppError(BUSINESS_SETTING_NOT_DECLARED);
  return setting;
}

function valueOf(setting: SettingDeclaration, value: unknown): SettingValue {
  const reading = setting.read(value);
  if (reading.ok) return reading.value;
  throw new AppError(BUSINESS_SETTING_VALUE_INVALID, { details: { fields: reading.fields } });
}

function conflict(current: number): AppError {
  return new AppError(VERSION_CONFLICT, { details: { current_version: current } });
}

/** What an audit row says of a change: the public contact it proposes included. */
function summary(
  change: SettingChange,
): Readonly<Record<string, string | number | boolean | null>> {
  return {
    setting: change.setting,
    kind: change.kind,
    status: change.status,
    base_version: change.baseVersion,
    restores_version: change.restoresVersion,
    applied_version: change.appliedVersion,
    version: change.version,
    phone: change.value.phone,
    email: change.value.email,
    hours: change.value.hours,
    placeholder: change.value.placeholder,
  };
}

/**
 * The staff-grant check of Customer & Identity, bound by the composition root to the two keys: this
 * package reads no identity table (ADR-0012 R11). Each call share-locks the grant in the caller's
 * transaction, so a withdrawal of the same grant waits or is seen.
 */
export interface SettingStaffGrants {
  readonly lockDeciderGrant: (tx: Transaction, userId: string) => Promise<boolean>;
  readonly drafterStillEligible: (tx: Transaction, userId: string) => Promise<boolean>;
}

type Step = (tx: Transaction, input: SettingStepInput) => Promise<SettingCommandResult>;

export interface SettingCommands {
  readonly draft: (
    tx: Transaction,
    input: DraftSettingChangeInput,
  ) => Promise<SettingCommandResult>;
  readonly validate: Step;
  readonly approve: Step;
  readonly activate: Step;
  readonly decline: Step;
}

export function createSettingCommands(options: {
  readonly staffGrants: SettingStaffGrants;
  /** Whether a value marked as a placeholder may be approved and activated here: never in Production. */
  readonly placeholdersPermitted: boolean;
}): SettingCommands {
  const { staffGrants } = options;
  // anything but `true` keeps the Production rule
  const placeholdersPermitted: boolean = (options.placeholdersPermitted as unknown) === true;

  async function draft(
    tx: Transaction,
    input: DraftSettingChangeInput,
  ): Promise<SettingCommandResult> {
    const actor = assertActor(input.actor);
    const raw: unknown = input.body;
    const kind = isRecord(raw) ? raw.kind : undefined;
    const body = readBody(
      raw,
      kind === 'rollback'
        ? ['kind', 'expected_version', 'reason']
        : ['kind', 'expected_version', 'value', 'reason'],
    );
    if (kind !== 'change' && kind !== 'rollback') throw requestInvalid(['kind']);
    // absent only when no value was ever in use
    const expected = body.expected_version === undefined ? 0 : readVersion(body.expected_version);
    const reason = readReason(body);
    const setting = declared(input.settingKey);
    const typed = kind === 'change' ? valueOf(setting, body.value) : undefined;

    await settingStore.lock(tx, setting.key);
    if ((await settingStore.open(tx, setting.key)) !== undefined) {
      throw new AppError(BUSINESS_SETTING_CHANGE_ALREADY_OPEN);
    }
    const [current, previous] = await settingStore.latest(tx, setting.key);
    const currentVersion = current?.version ?? 0;
    if (expected !== currentVersion) throw conflict(currentVersion);
    if (typed === undefined && previous === undefined) {
      throw new AppError(BUSINESS_SETTING_TRANSITION_NOT_ALLOWED);
    }
    const change = await settingStore.insertChange(tx, {
      setting: setting.key,
      kind: kind === 'change' ? 'CHANGE' : 'ROLLBACK',
      baseVersion: currentVersion,
      value: typed ?? valueOf(setting, previous?.value),
      restoresVersion: typed === undefined ? (previous?.version ?? null) : null,
      draftedBy: actor.userId,
    });
    await recordAuditEvent(tx, {
      actor: { type: 'user', id: actor.userId },
      action: SETTING_AUDIT_ACTIONS.draft,
      resource: { type: SETTING_AUDIT_RESOURCE, id: change.id },
      reason,
      before: { setting: setting.key, version: currentVersion },
      after: summary(change),
    });
    return Object.freeze({ outcome: 'created', data: changeDto(change) });
  }

  /** One step of an existing change: locked, at the expected version and at a status it may leave. */
  const step =
    (
      name: Exclude<keyof typeof SETTING_AUDIT_ACTIONS, 'draft'>,
      from: readonly ChangeStatus[],
      next: NextStatus,
      check?: (tx: Transaction, change: SettingChange, actor: SettingActor) => Promise<void>,
    ): Step =>
    async (tx, input) => {
      const actor = assertActor(input.actor);
      const body = readBody(input.body, ['expected_version', 'reason']);
      const expected = readVersion(body.expected_version);
      const reason = readReason(body);
      const setting = declared(input.settingKey);
      if (!UUID.test(input.changeId)) throw requestInvalid(['business_setting_change_id']);

      await settingStore.lock(tx, setting.key);
      const change = await settingStore.lockChange(tx, input.changeId);
      if (change?.setting !== setting.key) throw new AppError(BUSINESS_SETTING_CHANGE_NOT_FOUND);
      if (expected !== change.version) throw conflict(change.version);
      if (!from.includes(change.status)) {
        throw new AppError(BUSINESS_SETTING_TRANSITION_NOT_ALLOWED);
      }
      // a value the rules no longer accept goes no further; it can still be declined
      if (next !== 'DECLINED') valueOf(setting, change.value);
      await check?.(tx, change, actor);
      const moved = await settingStore.step(tx, change, next, actor.userId);
      if (next === 'ACTIVATED') await settingStore.insertVersion(tx, moved);
      await recordAuditEvent(tx, {
        actor: { type: 'user', id: actor.userId },
        action: SETTING_AUDIT_ACTIONS[name],
        resource: { type: SETTING_AUDIT_RESOURCE, id: moved.id },
        reason,
        before: { status: change.status, version: change.version },
        after: summary(moved),
      });
      return Object.freeze({ outcome: 'changed', data: changeDto(moved) });
    };

  /** What an approval and an activation both need. */
  async function mayTakeEffect(
    tx: Transaction,
    change: SettingChange,
    actor: SettingActor,
  ): Promise<void> {
    if (change.value.placeholder && !placeholdersPermitted) {
      throw new AppError(BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED);
    }
    if (!(await staffGrants.lockDeciderGrant(tx, actor.userId))) {
      throw new AppError(BUSINESS_SETTING_DECIDER_INELIGIBLE);
    }
    if (!(await staffGrants.drafterStillEligible(tx, change.draftedBy))) {
      throw new AppError(BUSINESS_SETTING_DRAFTER_INELIGIBLE);
    }
    const [current] = await settingStore.latest(tx, change.setting);
    const currentVersion = current?.version ?? 0;
    if (currentVersion !== change.baseVersion) throw conflict(currentVersion);
  }

  return Object.freeze({
    draft,
    validate: step('validate', ['DRAFT'], 'VALIDATED'),
    approve: step('approve', ['VALIDATED'], 'APPROVED', async (tx, change, actor) => {
      if (actor.userId === change.draftedBy) {
        throw new AppError(BUSINESS_SETTING_SECOND_PERSON_REQUIRED);
      }
      await mayTakeEffect(tx, change, actor);
    }),
    activate: step('activate', ['APPROVED'], 'ACTIVATED', mayTakeEffect),
    decline: step('decline', ['DRAFT', 'VALIDATED', 'APPROVED'], 'DECLINED'),
  });
}
