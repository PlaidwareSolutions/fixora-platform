import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Principal,
  activeUser,
  sessionAs,
  startIdentityApi,
} from './test-support/identity-api.js';

/**
 * FIX-MGMT-008 Part 2 over the real pipeline, PostgreSQL and the real authoriser: who may do what,
 * two people taking a contact from draft to the public read and back, and Production.
 */
const LIST = '/api/v1/manage/business-settings';
const CHANGES = `${LIST}/SUPPORT_CONTACT/changes`;
const FIRST = {
  phone: '+15125550142',
  email: 'support@fixora.example',
  hours: 'Monday to Friday, 8 am to 6 pm',
  placeholder: true,
};
/** Not marked as an example: no part of it is one, and none is anybody's. */
const UNMARKED = {
  phone: '+19992345678',
  email: 'help@fixora.zz',
  hours: 'Every day',
  placeholder: false,
};
const SECOND = { ...FIRST, phone: '+17135550110', hours: 'Every day, 7 am to 9 pm' };
type Step = 'validate' | 'approve' | 'activate' | 'decline';
const STEP_OPERATION = {
  validate: 'validateBusinessSettingChange',
  approve: 'approveBusinessSettingChange',
  activate: 'activateBusinessSettingChange',
  decline: 'declineBusinessSettingChange',
} as const;

async function start(environment: 'development' | 'production') {
  const longAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  const api = await startIdentityApi({
    environment,
    sessions: {
      'one-factor': {
        authenticatedAt: now,
        factors: ['email_code'],
        emailVerified: false,
        sessionStartedAt: now,
      },
      'old-sign-in': {
        authenticatedAt: longAgo,
        factors: ['email_code', 'totp'],
        emailVerified: false,
        sessionStartedAt: longAgo,
      },
    },
  });
  const person = async (role?: string) => {
    const { principal, userId } = await activeUser(api);
    if (role !== undefined) {
      await api.admin.rows(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL) RETURNING id",
        [userId, role],
      );
    }
    return { principal, userId };
  };
  const as = (principal: Principal | undefined) => (principal === undefined ? {} : { principal });
  return {
    api,
    author: await person('platform_admin'),
    second: await person('platform_admin'),
    person,
    list: (principal?: Principal) =>
      api.call({
        operationId: 'listBusinessSettings',
        method: 'GET',
        path: LIST,
        ...as(principal),
      }),
    contact: () =>
      api.call({
        operationId: 'getSupportContact',
        method: 'GET',
        path: '/api/v1/support-contact',
      }),
    draft: (principal: Principal | undefined, body: unknown) =>
      api.call({
        operationId: 'draftBusinessSettingChange',
        method: 'POST',
        path: CHANGES,
        body,
        ...as(principal),
      }),
    step: (name: Step, principal: Principal | undefined, id: string, version: number) =>
      api.call({
        operationId: STEP_OPERATION[name],
        method: 'POST',
        path: `${CHANGES}/${id}/${name}`,
        body: { expected_version: version, reason: `${name} it` },
        ...as(principal),
      }),
  };
}
type Harness = Awaited<ReturnType<typeof start>>;

describe('FIX-MGMT-008 the business setting routes', () => {
  let running: Harness | undefined;
  const h = (): Harness => {
    if (running === undefined) throw new Error('api not started');
    return running;
  };
  const written = async () =>
    (
      await h().api.admin.rows<{ changes: number; versions: number; audits: number }>(
        "SELECT (SELECT count(*)::int FROM platform.business_setting_changes) AS changes, (SELECT count(*)::int FROM platform.business_settings) AS versions, (SELECT count(*)::int FROM platform.audit_events WHERE action LIKE 'platform.business_setting.%') AS audits",
      )
    )[0];

  beforeAll(async () => {
    running = await start('development');
    running.api.authorizer.useReal();
  });
  afterAll(async () => {
    await running?.api.close();
  });

  test('only a platform administrator reaches the staff routes; everybody reads the contact', async () => {
    const before = await written();
    const id = randomUUID();
    const nobody = (await h().person()).principal;
    const homeowner = (await h().person('homeowner')).principal;
    const agent = (await h().person('ops_agent')).principal;
    for (const [principal, status] of [
      [undefined, 401],
      [nobody, 403],
      [homeowner, 403],
      [agent, 403],
    ] as const) {
      const answers = [
        await h().list(principal),
        await h().draft(principal, { kind: 'change', value: FIRST, reason: 'x' }),
        await h().step('validate', principal, id, 1),
        await h().step('approve', principal, id, 1),
        await h().step('activate', principal, id, 1),
        await h().step('decline', principal, id, 1),
      ];
      expect(answers.map((answer) => answer.status)).toEqual(Array(6).fill(status));
    }
    expect(await written()).toEqual(before);
    const read = await h().contact();
    expect([read.status, read.data]).toEqual([200, { support_contact: null }]);
  });

  test('one factor is refused; an old sign-in can draft and neither approve nor activate', async () => {
    const oneFactor = sessionAs(h().author.principal, 'one-factor');
    expect((await h().list(oneFactor)).code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    const old = sessionAs(h().author.principal, 'old-sign-in');
    const id = randomUUID();
    expect((await h().list(old)).status).toBe(200);
    expect((await h().step('approve', old, id, 1)).code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect((await h().step('activate', old, id, 1)).code).toBe('AUTH_RECENT_SIGN_IN_REQUIRED');
    expect((await h().step('validate', old, id, 1)).code).toBe('BUSINESS_SETTING_CHANGE_NOT_FOUND');
  });

  test('a bad phone number, a bad address and a real-looking example are refused, naming the part', async () => {
    const before = await written();
    for (const [change, field] of [
      [{ phone: '911' }, 'phone'],
      [{ phone: '+19992345678' }, 'phone'],
      [{ email: 'support@fixora.example?subject=x' }, 'email'],
      [{ hours: 'See https://fixora.example' }, 'hours'],
      [
        {
          phone: '+19992345678',
          email: 'help@fixora.zz',
          hours: '9 am to 5 pm (Placeholder)',
          placeholder: false,
        },
        'hours',
      ],
    ] as const) {
      const refused = await h().draft(h().author.principal, {
        kind: 'change',
        value: { ...FIRST, ...change },
        reason: 'x',
      });
      expect([refused.status, refused.code]).toEqual([422, 'BUSINESS_SETTING_VALUE_INVALID']);
      expect(JSON.stringify(refused.body)).toContain(`"fields":["${field}"]`);
    }
    expect(await written()).toEqual(before);
  });

  test('the hours of a contact that is not marked as an example may not call it one', async () => {
    const before = await written();
    const refused = await h().draft(h().author.principal, {
      kind: 'change',
      value: { ...UNMARKED, hours: 'Every day (Placeholder)' },
      reason: 'x',
    });
    expect([refused.status, refused.code]).toEqual([422, 'BUSINESS_SETTING_VALUE_INVALID']);
    expect(JSON.stringify(refused.body)).toContain('"fields":["hours"]');
    expect(await written()).toEqual(before);
  });

  /** Drafted and validated by the author, approved by the second person, activated by the author. */
  async function putInUse(body: object) {
    const drafted = await h().draft(h().author.principal, { reason: 'a new contact', ...body });
    expect(drafted.status, JSON.stringify(drafted.body)).toBe(201);
    const id = String(drafted.data.business_setting_change_id);
    expect((await h().step('validate', h().author.principal, id, 1)).status).toBe(200);
    const own = await h().step('approve', h().author.principal, id, 2);
    expect([own.status, own.code]).toEqual([409, 'BUSINESS_SETTING_SECOND_PERSON_REQUIRED']);
    expect((await h().step('approve', h().second.principal, id, 2)).status).toBe(200);
    const activated = await h().step('activate', h().author.principal, id, 3);
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
  }

  test('two people take a contact from draft to the public read and back', async () => {
    await putInUse({ kind: 'change', value: FIRST });
    const read = await h().contact();
    // the four parts and nothing about the people
    expect(read.data).toEqual({ support_contact: FIRST });
    expect(JSON.stringify(read.body)).not.toContain(h().author.userId);
    expect(JSON.stringify(read.body)).not.toContain(h().second.userId);

    await putInUse({ kind: 'change', expected_version: 1, value: SECOND });
    expect((await h().contact()).data).toEqual({ support_contact: SECOND });
    await putInUse({ kind: 'rollback', expected_version: 2 });
    expect((await h().contact()).data).toEqual({ support_contact: FIRST });
    expect((await h().list(h().second.principal)).data).toMatchObject({
      business_settings: [
        {
          setting_key: 'SUPPORT_CONTACT',
          current: { version: 3, value: FIRST },
          previous: { version: 2, value: SECOND },
          open_changes: [],
          placeholders_permitted: true,
        },
      ],
    });
    expect(await written()).toEqual({ changes: 3, versions: 3, audits: 12 });
  });

  test('an author whose role ended has their draft approved by nobody', async () => {
    const leaver = await h().person('platform_admin');
    const drafted = await h().draft(leaver.principal, {
      kind: 'change',
      expected_version: 3,
      value: SECOND,
      reason: 'x',
    });
    const id = String(drafted.data.business_setting_change_id);
    await h().step('validate', leaver.principal, id, 1);
    await h().api.admin.rows(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id',
      [leaver.userId],
    );
    expect((await h().step('approve', h().second.principal, id, 2)).code).toBe(
      'BUSINESS_SETTING_DRAFTER_INELIGIBLE',
    );
    expect((await h().step('decline', h().second.principal, id, 2)).status).toBe(200);
  });

  test('a contact in use that the rules no longer accept is an error, not "no contact", until another is in use', async () => {
    // the one rule the database does not repeat, so a release without it could have stored this
    const stored = { ...UNMARKED, hours: 'Every day (Placeholder)' };
    const admin = h().api.admin;
    await admin.rows('ALTER TABLE platform.business_settings DISABLE TRIGGER ALL');
    await admin.rows(
      'UPDATE platform.business_settings SET value = $1::jsonb WHERE version = 3 RETURNING version',
      [JSON.stringify(stored)],
    );
    await admin.rows('ALTER TABLE platform.business_settings ENABLE TRIGGER ALL');
    const read = await h().contact();
    expect(read.status).toBe(500);
    // the general error and nothing about the contact
    expect(read.body).toEqual({
      error: {
        code: 'INTERNAL_UNEXPECTED',
        message: 'An unexpected error occurred.',
        retryable: false,
      },
      meta: expect.anything() as unknown,
    });
    // staff still see what is stored, and end it with another contact
    expect((await h().list(h().second.principal)).data).toMatchObject({
      business_settings: [{ current: { version: 3, value: stored } }],
    });
    await putInUse({ kind: 'change', expected_version: 3, value: SECOND });
    expect((await h().contact()).data).toEqual({ support_contact: SECOND });
  });
});

describe('FIX-MGMT-008 the business setting routes in Production', () => {
  let running: Harness | undefined;
  beforeAll(async () => {
    running = await start('production');
    running.api.authorizer.useReal();
  });
  afterAll(async () => {
    await running?.api.close();
  });

  test('an example is neither approved, activated nor shown', async () => {
    const h = running;
    if (h === undefined) throw new Error('api not started');
    const drafted = await h.draft(h.author.principal, {
      kind: 'change',
      value: FIRST,
      reason: 'x',
    });
    const id = String(drafted.data.business_setting_change_id);
    await h.step('validate', h.author.principal, id, 1);
    const refused = await h.step('approve', h.second.principal, id, 2);
    expect([refused.status, refused.code]).toEqual([
      409,
      'BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED',
    ]);
    // one that is in use all the same, written around the command, is not shown
    await h.api.admin.rows(
      "UPDATE platform.business_setting_changes SET status = 'APPROVED', approved_by = $2, approved_at = now(), version = 3 WHERE id = $1 RETURNING id",
      [id, h.second.userId],
    );
    expect((await h.step('activate', h.second.principal, id, 3)).code).toBe(
      'BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED',
    );
    await h.api.admin.rows(
      "UPDATE platform.business_setting_changes SET status = 'ACTIVATED', closed_by = $2, closed_at = now(), applied_version = 1, version = 4 WHERE id = $1 RETURNING id",
      [id, h.second.userId],
    );
    await h.api.admin.rows(
      'INSERT INTO platform.business_settings (setting, version, value, change_id) SELECT setting, 1, value, id FROM platform.business_setting_changes WHERE id = $1 RETURNING version',
      [id],
    );
    expect((await h.contact()).data).toEqual({ support_contact: null });
  });

  test('a stored contact the rules no longer accept is an error, not "no contact"', async () => {
    const h = running;
    if (h === undefined) throw new Error('api not started');
    await h.api.admin.rows(
      'ALTER TABLE platform.business_settings DISABLE TRIGGER ALL, DROP CONSTRAINT business_settings_value_check',
    );
    await h.api.admin.rows(
      "UPDATE platform.business_settings SET value = jsonb_set(value, '{phone}', '\"911\"') RETURNING version",
    );
    const read = await h.contact();
    expect(read.status).toBe(500);
    // the error alone: the ids beside it are random, and one can hold these digits by chance
    const { error } = read.body as { error: unknown };
    expect(error).toMatchObject({ code: 'INTERNAL_UNEXPECTED' });
    expect(JSON.stringify(error)).not.toMatch(/support_contact|911|not valid/);
  });
});
