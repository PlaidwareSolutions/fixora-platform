import { randomUUID } from 'node:crypto';

import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase, databaseSection } from '@fixora/platform-database';
import {
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  migrationSql,
} from '@fixora/platform-database/testing';
import { createLogger, createMemorySink, runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { type SettingActor, createSettingCommands } from './commands.js';
import { createSettingReads, createSupportContactSource } from './reads.js';
import { SUPPORT_CONTACT } from './settings.js';
import type { SupportContact } from './support-contact.js';

/**
 * FIX-MGMT-008 Part 2 over a real PostgreSQL: the steps of a setting change, the second person, the
 * expected versions, going back, the placeholder rule of Production, the audit rows, the cached
 * public read, and the same rules held by the database when something else writes.
 */
function testDatabaseUrl(): string {
  const outcome = databaseSection.fields.DATABASE_URL.spec.parse(process.env.DATABASE_URL ?? '');
  if (!outcome.ok) throw new Error(`DATABASE_URL ${outcome.reason}`);
  return outcome.value;
}

const ALICE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const alice: SettingActor = { type: 'user', userId: ALICE };
const bob: SettingActor = { type: 'user', userId: BOB };

const FIRST: SupportContact = {
  phone: '+15125550142',
  email: 'support@fixora.example',
  hours: 'Monday to Friday, 8 am to 6 pm',
  placeholder: true,
};
const SECOND: SupportContact = {
  ...FIRST,
  phone: '+17135550110',
  hours: 'Every day, 7 am to 9 pm',
};
const REAL: SupportContact = {
  phone: '+19992345678',
  email: 'help@fixora.zz',
  hours: 'Every day',
  placeholder: false,
};

const noLongerDrafter = new Set<string>();
const noLongerDecider = new Set<string>();
const staffGrants = {
  lockDeciderGrant: (_tx: unknown, userId: string) => Promise.resolve(!noLongerDecider.has(userId)),
  drafterStillEligible: (_tx: unknown, userId: string) =>
    Promise.resolve(!noLongerDrafter.has(userId)),
};
const staging = createSettingCommands({ staffGrants, placeholdersPermitted: true });
const production = createSettingCommands({ staffGrants, placeholdersPermitted: false });
type Commands = typeof staging;
type StepName = Exclude<keyof Commands, 'draft'>;

describe('FIX-MGMT-008 the business settings over PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not open');
    return database;
  };
  const adm = (): DatabaseTestAdmin => {
    if (admin === undefined) throw new Error('admin not ready');
    return admin;
  };
  const inRequest = <T>(fn: () => Promise<T>) =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, fn);
  const draft = (actor: SettingActor, body: unknown, settingKey: string = SUPPORT_CONTACT) =>
    inRequest(() => db().transaction((tx) => staging.draft(tx, { actor, settingKey, body })));
  const step = (
    name: StepName,
    actor: SettingActor,
    change: { readonly business_setting_change_id: string; readonly version: number },
    options: { readonly by?: Commands; readonly body?: unknown } = {},
  ) =>
    inRequest(() =>
      db().transaction((tx) =>
        (options.by ?? staging)[name](tx, {
          actor,
          settingKey: SUPPORT_CONTACT,
          changeId: change.business_setting_change_id,
          body: options.body ?? { expected_version: change.version, reason: `${name} it` },
        }),
      ),
    );
  /** Drafted and validated by Alice, approved by Bob, activated by Alice. */
  const putInUse = async (body: object) => {
    const drafted = await draft(alice, { reason: 'a new contact', ...body });
    const validated = await step('validate', alice, drafted.data);
    const approved = await step('approve', bob, validated.data);
    return (await step('activate', alice, approved.data)).data;
  };
  const versions = () =>
    adm().rows<{ version: number; value: unknown }>(
      'SELECT version, value FROM platform.business_settings ORDER BY version',
    );
  const audits = () =>
    adm().rows<{ action: string; actor_id: string; reason: string }>(
      "SELECT action, actor_id, reason FROM platform.audit_events WHERE action LIKE 'platform.business_setting.%' ORDER BY occurred_at, audit_id",
    );
  const contact = (placeholdersPermitted = true) =>
    createSupportContactSource({ database: db(), placeholdersPermitted }).read();
  const list = async () => {
    const all = await createSettingReads({ database: db(), placeholdersPermitted: true }).list();
    return all.business_settings[0];
  };
  const refusal = async (attempt: Promise<unknown>) => {
    try {
      await attempt;
    } catch (error) {
      return (error as { code?: string }).code;
    }
    return 'accepted';
  };
  const constraintOf = async (sql: string, params: readonly (string | number)[] = []) => {
    try {
      await adm().rows(sql, params);
    } catch (error) {
      let current: unknown = error;
      for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
        const constraint = (current as { constraint?: unknown }).constraint;
        if (typeof constraint === 'string') return constraint;
        current = current.cause;
      }
      return 'refused without a constraint name';
    }
    return 'accepted';
  };

  beforeAll(async () => {
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(testDatabaseUrl()) },
      logger: createLogger({
        identity: {
          service_name: 'fixora-api',
          service_version: 'test',
          environment: 'development',
        },
        sink: createMemorySink(),
      }),
    });
    admin = createDatabaseTestAdmin(database, {
      migrations: [
        migrationSql('0002_audit-events.sql'),
        migrationSql('0177_platform-business-settings.sql'),
      ],
      tables: [
        'platform.audit_events',
        'platform.business_settings',
        'platform.business_setting_changes',
      ],
      functions: [
        'platform.audit_events_append_only()',
        'platform.business_setting_changes_guard()',
        'platform.business_setting_value_valid(text, jsonb)',
        'platform.business_settings_guard()',
      ],
    });
    await admin.assertDedicated();
  });

  beforeEach(async () => {
    // both tables refuse to be emptied, even for their owner: a fresh schema for each test
    noLongerDrafter.clear();
    noLongerDecider.clear();
    await adm().tearDown();
    await adm().setUp();
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('two people take a contact from draft to use; nothing is public before; each step has its audit row', async () => {
    expect(await contact()).toBeNull();
    const drafted = await draft(alice, { kind: 'change', value: FIRST, reason: 'first contact' });
    expect(drafted.data).toMatchObject({ status: 'DRAFT', base_version: 0, version: 1 });
    const validated = await step('validate', alice, drafted.data);
    const approved = await step('approve', bob, validated.data);
    expect(approved.data).toMatchObject({ status: 'APPROVED', approved_by: BOB, version: 3 });
    expect(await contact()).toBeNull();
    expect(await versions()).toEqual([]);
    const activated = await step('activate', alice, approved.data);
    expect(activated.data).toMatchObject({ status: 'ACTIVATED', applied_version: 1 });
    expect(await versions()).toEqual([{ version: 1, value: FIRST }]);
    expect(await contact()).toEqual(FIRST);
    expect(await audits()).toEqual([
      { action: 'platform.business_setting.draft', actor_id: ALICE, reason: 'first contact' },
      { action: 'platform.business_setting.validate', actor_id: ALICE, reason: 'validate it' },
      { action: 'platform.business_setting.approve', actor_id: BOB, reason: 'approve it' },
      { action: 'platform.business_setting.activate', actor_id: ALICE, reason: 'activate it' },
    ]);
  });

  test('going back is a new version through the same steps', async () => {
    expect(await refusal(draft(alice, { kind: 'rollback', reason: 'x' }))).toBe(
      'BUSINESS_SETTING_TRANSITION_NOT_ALLOWED',
    );
    await putInUse({ kind: 'change', value: FIRST });
    await putInUse({ kind: 'change', expected_version: 1, value: SECOND });
    expect(await list()).toMatchObject({
      current: { version: 2, value: SECOND },
      previous: { version: 1, value: FIRST },
    });
    const back = await putInUse({ kind: 'rollback', expected_version: 2 });
    expect(back).toMatchObject({ kind: 'rollback', restores_version: 1, applied_version: 3 });
    expect((await versions()).map((row) => row.value)).toEqual([FIRST, SECOND, FIRST]);
    expect(await contact()).toEqual(FIRST);
  });

  test('the author cannot approve their own change, in the command or around it', async () => {
    const drafted = await draft(alice, { kind: 'change', value: FIRST, reason: 'x' });
    const validated = await step('validate', bob, drafted.data);
    expect(await refusal(step('approve', alice, validated.data))).toBe(
      'BUSINESS_SETTING_SECOND_PERSON_REQUIRED',
    );
    expect(
      await constraintOf(
        "UPDATE platform.business_setting_changes SET status = 'APPROVED', approved_by = drafted_by, approved_at = now(), version = version + 1 RETURNING id",
      ),
    ).toBe('business_setting_changes_second_person_check');
    expect((await list())?.open_changes[0]?.status).toBe('VALIDATED');
  });

  test('Production approves and activates no placeholder, and never shows one', async () => {
    const drafted = await draft(alice, { kind: 'change', value: FIRST, reason: 'x' });
    const validated = await step('validate', alice, drafted.data);
    expect(await refusal(step('approve', bob, validated.data, { by: production }))).toBe(
      'BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED',
    );
    const approved = await step('approve', bob, validated.data);
    expect(await refusal(step('activate', bob, approved.data, { by: production }))).toBe(
      'BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED',
    );
    await step('activate', bob, approved.data);
    expect(await contact(false)).toBeNull();
    // an unset answer counts as Production
    const unset = createSettingCommands({
      staffGrants,
      placeholdersPermitted: undefined as unknown as boolean,
    });
    const next = await draft(alice, {
      kind: 'change',
      expected_version: 1,
      value: SECOND,
      reason: 'x',
    });
    const ready = await step('validate', alice, next.data);
    expect(await refusal(step('approve', bob, ready.data, { by: unset }))).toBe(
      'BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED',
    );
  });

  test('a value that is not marked takes the same steps in Production', async () => {
    const drafted = await draft(alice, { kind: 'change', value: REAL, reason: 'x' });
    const validated = await step('validate', alice, drafted.data, { by: production });
    const approved = await step('approve', bob, validated.data, { by: production });
    await step('activate', alice, approved.data, { by: production });
    expect(await contact(false)).toEqual(REAL);
  });

  test('a stale version, a skipped step, a second open change and a finished one are refused', async () => {
    const drafted = await draft(alice, { kind: 'change', value: FIRST, reason: 'x' });
    expect(await refusal(draft(bob, { kind: 'change', value: SECOND, reason: 'x' }))).toBe(
      'BUSINESS_SETTING_CHANGE_ALREADY_OPEN',
    );
    expect(await refusal(step('approve', bob, drafted.data))).toBe(
      'BUSINESS_SETTING_TRANSITION_NOT_ALLOWED',
    );
    expect(await refusal(step('activate', bob, drafted.data))).toBe(
      'BUSINESS_SETTING_TRANSITION_NOT_ALLOWED',
    );
    const validated = await step('validate', alice, drafted.data);
    expect(await refusal(step('approve', bob, drafted.data))).toBe('VERSION_CONFLICT');
    const declined = await step('decline', bob, validated.data);
    expect(declined.data.status).toBe('DECLINED');
    expect(await refusal(step('approve', bob, declined.data))).toBe(
      'BUSINESS_SETTING_TRANSITION_NOT_ALLOWED',
    );
    expect(await versions()).toEqual([]);
    await putInUse({ kind: 'change', value: FIRST });
    expect(await refusal(draft(alice, { kind: 'change', value: SECOND, reason: 'x' }))).toBe(
      'VERSION_CONFLICT',
    );
  });

  test('two approvals at once: one counts', async () => {
    const drafted = await draft(alice, { kind: 'change', value: FIRST, reason: 'x' });
    const validated = await step('validate', alice, drafted.data);
    const answers = await Promise.all([
      refusal(step('approve', bob, validated.data)),
      refusal(step('approve', bob, validated.data)),
    ]);
    expect(answers.sort()).toEqual(['VERSION_CONFLICT', 'accepted']);
  });

  test('a person whose permission ended neither approves nor has their draft approved', async () => {
    const drafted = await draft(alice, { kind: 'change', value: FIRST, reason: 'x' });
    const validated = await step('validate', alice, drafted.data);
    noLongerDecider.add(BOB);
    expect(await refusal(step('approve', bob, validated.data))).toBe(
      'BUSINESS_SETTING_DECIDER_INELIGIBLE',
    );
    noLongerDecider.clear();
    const approved = await step('approve', bob, validated.data);
    noLongerDrafter.add(ALICE);
    expect(await refusal(step('activate', bob, approved.data))).toBe(
      'BUSINESS_SETTING_DRAFTER_INELIGIBLE',
    );
    expect((await step('decline', bob, approved.data)).data.status).toBe('DECLINED');
  });

  test('a bad value, a missing reason, an unknown field and an unknown setting write nothing', async () => {
    const body = { kind: 'change', value: FIRST, reason: 'x' };
    for (const [change, code] of [
      [{ value: { ...FIRST, phone: '123' } }, 'BUSINESS_SETTING_VALUE_INVALID'],
      [{ value: { ...FIRST, email: 'a@b' } }, 'BUSINESS_SETTING_VALUE_INVALID'],
      [{ reason: ' ' }, 'BUSINESS_SETTING_REASON_REQUIRED'],
      [{ note: 'x' }, 'BUSINESS_SETTING_REQUEST_INVALID'],
      [{ kind: 'other' }, 'BUSINESS_SETTING_REQUEST_INVALID'],
      [{ expected_version: 0 }, 'BUSINESS_SETTING_REQUEST_INVALID'],
    ] as const) {
      expect(await refusal(draft(alice, { ...body, ...change })), JSON.stringify(change)).toBe(
        code,
      );
    }
    expect(await refusal(draft(alice, body, 'OTHER_SETTING'))).toBe(
      'BUSINESS_SETTING_NOT_DECLARED',
    );
    expect(await refusal(draft(alice, body, 'not a key'))).toBe('BUSINESS_SETTING_REQUEST_INVALID');
    expect(await audits()).toEqual([]);
    expect((await list())?.open_changes).toEqual([]);
  });

  test('a stored value the rules no longer accept goes no further, is not shown, and can be declined', async () => {
    const drafted = await draft(alice, { kind: 'change', value: FIRST, reason: 'x' });
    const validated = await step('validate', alice, drafted.data);
    // written around the checks, as an older release with a looser rule would have left it
    await adm().rows(
      'ALTER TABLE platform.business_setting_changes DISABLE TRIGGER ALL, DROP CONSTRAINT business_setting_changes_value_check',
    );
    await adm().rows(
      "UPDATE platform.business_setting_changes SET value = jsonb_set(value, '{phone}', '\"911\"') RETURNING id",
    );
    await adm().rows('ALTER TABLE platform.business_setting_changes ENABLE TRIGGER ALL');
    expect(await refusal(step('approve', bob, validated.data))).toBe(
      'BUSINESS_SETTING_VALUE_INVALID',
    );
    expect((await step('decline', bob, validated.data)).data.status).toBe('DECLINED');
  });

  test('a contact in use that the rules no longer accept is a failed read, not "no contact"', async () => {
    const read = (placeholdersPermitted: boolean) =>
      createSupportContactSource({ database: db(), placeholdersPermitted }).read();
    expect(await read(true)).toBeNull();
    await putInUse({ kind: 'change', value: FIRST });
    await adm().rows(
      'ALTER TABLE platform.business_settings DISABLE TRIGGER ALL, DROP CONSTRAINT business_settings_value_check',
    );
    await adm().rows(
      "UPDATE platform.business_settings SET value = jsonb_set(value, '{phone}', '\"911\"') RETURNING version",
    );
    await adm().rows('ALTER TABLE platform.business_settings ENABLE TRIGGER ALL');
    for (const permitted of [true, false]) {
      await expect(read(permitted)).rejects.toThrow('support contact is not valid: phone');
    }
  });

  test('the database holds the same rules for anything else that writes', async () => {
    const insert = (value: unknown, more = '', setting: string = SUPPORT_CONTACT) =>
      constraintOf(
        `INSERT INTO platform.business_setting_changes (setting, kind, base_version, value, drafted_by${more === '' ? '' : ', status'}) VALUES ($1, 'CHANGE', 0, $2::jsonb, $3${more}) RETURNING id`,
        [setting, JSON.stringify(value), ALICE],
      );
    const VALUE = 'business_setting_changes_value_check';
    for (const bad of [
      { ...FIRST, phone: '911' },
      { ...FIRST, phone: '+19992345678' },
      { ...FIRST, email: 'support@fixora.example?x=1' },
      { ...FIRST, hours: 'x'.repeat(81) },
      { ...FIRST, placeholder: false },
      { ...FIRST, note: 'x' },
      [],
    ]) {
      expect(await insert(bad), JSON.stringify(bad)).toBe(VALUE);
    }
    expect(await insert(FIRST, '', 'OTHER_SETTING')).toBe(VALUE);
    expect(await insert(FIRST, ", 'VALIDATED'")).toBe('business_setting_changes_starts_as_draft');

    const used = await putInUse({ kind: 'change', value: FIRST });
    expect(
      await constraintOf('UPDATE platform.business_settings SET version = 2 RETURNING version'),
    ).toBe('business_settings_append_only');
    expect(await constraintOf('DELETE FROM platform.business_settings RETURNING version')).toBe(
      'business_settings_append_only',
    );
    expect(await constraintOf('TRUNCATE platform.business_settings')).toBe(
      'business_settings_append_only',
    );
    expect(await constraintOf('DELETE FROM platform.business_setting_changes RETURNING id')).toBe(
      'business_setting_changes_no_delete',
    );
    expect(
      await constraintOf(
        "UPDATE platform.business_setting_changes SET status = 'DRAFT', version = version + 1 RETURNING id",
      ),
    ).toBe('business_setting_changes_step');
    const forged = (version: number, value: unknown) =>
      constraintOf(
        'INSERT INTO platform.business_settings (setting, version, value, change_id) VALUES ($1, $2, $3::jsonb, $4) RETURNING version',
        [SUPPORT_CONTACT, version, JSON.stringify(value), used.business_setting_change_id],
      );
    expect(await forged(3, FIRST)).toBe('business_settings_version_sequence');
    expect(await forged(2, SECOND)).toBe('business_settings_value_of_change');
    expect(await forged(2, FIRST)).toBe('business_settings_change_id_key');
    expect(await versions()).toHaveLength(1);
  });

  test('however many ask, the database is asked once in the time an answer is kept; a failed read is not kept', async () => {
    await putInUse({ kind: 'change', value: FIRST });
    let reads = 0;
    let down = false;
    let time = 0;
    const counted: Database = {
      ...db(),
      transaction: (run, ...rest) => {
        reads += 1;
        return down ? Promise.reject(new Error('down')) : db().transaction(run, ...rest);
      },
    };
    const source = createSupportContactSource({
      database: counted,
      placeholdersPermitted: true,
      ttlMs: 1000,
      now: () => time,
    });
    await Promise.all([source.read(), source.read(), source.read()]);
    expect(reads).toBe(1);
    await putInUse({ kind: 'change', expected_version: 1, value: SECOND });
    time = 999;
    expect(await source.read()).toEqual(FIRST);
    time = 1000;
    down = true;
    await expect(source.read()).rejects.toThrow('down');
    down = false;
    expect(await source.read()).toEqual(SECOND);
    expect(reads).toBe(3);
  });
});
