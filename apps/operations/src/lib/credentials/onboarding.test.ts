import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FORWARDED_OPERATION_IDS } from '../server/forwarded-operations';
import { companyNameValid } from './bodies';
import {
  NEW_COMPANY_SCOPE,
  cancelInvitation,
  createCompany,
  inviteAdministrator,
  overrideAvailability,
  placeBlock,
  readCompanyTechnicians,
  reviseSkills,
} from './credential-api';
import { CONTRACTOR_ID, TECHNICIAN_ID, block, technician } from './fixtures';
import {
  type InvitationView,
  NO_INVITATION,
  invitationReducer,
  linkToShow,
  splitInvitation,
} from './invitation';
import { SKILLS_REVISABLE } from './offer';
import * as KEYS from './permissions';
import { MAX_SKILLS, planSkills, readChanges, skillChoices, switchSkill } from './skills';
import { ok, problem, recordedDeps, replay } from './test-recorded';
import { readTechnicianPages } from './use-credential-data';

/** The onboarding legs around the review (FIX-OPSW-007 Part 2): what is sent, and the pure rules. */
const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..');
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), 'utf8');

const INVITATION = '00001101-0000-4000-8000-000000000000';
const TOKEN = 'A'.repeat(43);
const PATH = `/organization-invitations/accept#token=${TOKEN}`;
const invitation = {
  organization_invitation_id: INVITATION,
  organization_id: CONTRACTOR_ID,
  role_keys: ['contractor_admin'],
  status: 'PENDING',
  expires_at: '2027-01-08T10:00:00.000Z',
};
const SKILL = (n: number): string => `0000120${String(n)}-0000-4000-8000-000000000000`;

describe('AC-1: every onboarding leg of the staff script has its operation on the screen (P2-1)', () => {
  const runbook = read('docs', 'runbooks', 'staff-script.md');
  /** The operations of the table that follows `heading`. */
  const operations = (heading: string): string[] => {
    const start = runbook.indexOf(heading);
    expect(start, heading).toBeGreaterThan(0);
    const lines = runbook.slice(start).split('\n');
    const first = lines.findIndex((line) => line.startsWith('| Step |'));
    const rows = lines.slice(first + 2);
    return rows
      .slice(
        0,
        rows.findIndex((line) => !line.startsWith('|')),
      )
      .flatMap((row) =>
        [...(row.split('|')[2] ?? '').matchAll(/`([a-zA-Z]+)`/g)].map((m) => m[1] ?? ''),
      );
  };
  const forwarded: readonly string[] = FORWARDED_OPERATION_IDS;

  it('the onboarding table, whole', () => {
    const legs = operations('**Onboarding (FIX-VS-003');
    expect(legs).toContain('createContractor');
    expect(legs).toContain('overrideEligibilityBlock');
    expect(legs.length).toBeGreaterThanOrEqual(12);
    expect(legs.filter((leg) => !forwarded.includes(leg))).toEqual([]);
  });

  it('the staff block, and the skills table but for creating the trades and skills themselves', () => {
    expect(runbook).toContain('the staff route `createEligibilityBlock`');
    expect(forwarded).toContain('createEligibilityBlock');
    const legs = operations('**Trades, skills and a reviewed technician');
    // those two are the Management app's trades screen (FIX-MGMT-003), the plan's P2-1
    expect(legs.filter((leg) => !forwarded.includes(leg))).toEqual(['createTrade', 'createSkill']);
  });

  it('the staff side of a technician’s availability; the technician’s own calls are never sent', () => {
    const paragraph = runbook
      .split('\n')
      .find((line) => line.startsWith('Per-trade licence, credential and insurance'));
    const legs = [...(paragraph ?? '').matchAll(/`([a-z]+(?:[A-Z][a-z]*)+)`/g)]
      .map((m) => m[1] ?? '')
      .filter((name) => name !== 'technicianId');
    expect(new Set(legs)).toEqual(
      new Set([
        'getMyAvailability',
        'setMyAvailability',
        'getTechnicianAvailability',
        'overrideTechnicianAvailability',
      ]),
    );
    expect(legs.filter((leg) => !leg.includes('My') && !forwarded.includes(leg))).toEqual([]);
    expect(forwarded.filter((leg) => leg.includes('MyAvail'))).toEqual([]);
  });
});

describe('the keys (P2-2)', () => {
  it.each(Object.values(KEYS))(
    '%s is declared by the seed and held by the administrators',
    (key) => {
      const migrations = join(ROOT, 'platform', 'database', 'migrations');
      const statements = readdirSync(migrations)
        .filter((name) => name.endsWith('.sql'))
        .flatMap((name) => readFileSync(join(migrations, name), 'utf8').split(/;\s*\n/))
        .filter((statement) => statement.includes(`'${key}'`));
      const into = (table: string) => statements.filter((s) => s.includes(`INSERT INTO ${table}`));
      expect(into('identity.permissions')).toHaveLength(1);
      expect(into('identity.role_permissions').some((s) => s.includes("'platform_admin'"))).toBe(
        true,
      );
    },
  );
});

describe('what is sent', () => {
  it('a company: the trimmed legal name, and the same key for the same name', async () => {
    const lost = () => problem(503, 'DATABASE_UNAVAILABLE');
    const { deps, seen } = await recordedDeps([
      lost(),
      lost(),
      lost(),
      ok({ id: CONTRACTOR_ID, legal_name: 'Fixture Co', version: 1 }, 201),
      ok({ id: CONTRACTOR_ID, legal_name: 'Fixture Co', version: 1 }, 201),
    ]);
    let answer = await createCompany(deps, ' Fixture Co ');
    while (!answer.ok) answer = await createCompany(deps, 'Fixture Co');
    expect(seen[0]).toMatchObject({
      method: 'POST',
      path: '/api/v1/manage/contractors',
      body: { legal_name: 'Fixture Co' },
    });
    expect(new Set(seen.map((s) => s.headers['idempotency-key'])).size).toBe(1);
    const before = seen.length;
    await createCompany(deps, 'Fixture Co');
    // answered for good: creating another one of that name is another request
    expect(seen[before]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
    expect(deps.drafts.get(`${NEW_COMPANY_SCOPE}:create`)).toBeUndefined();
  });

  it('a company name is checked as the server checks it', () => {
    for (const bad of ['', '   ', 'a'.repeat(201), 'a\u0007b']) {
      expect(companyNameValid(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(companyNameValid(` ${'a'.repeat(200)} `)).toBe(true);
  });

  it('an invitation: the administrator role only, and the link only in the first answer', async () => {
    const { deps, seen } = await recordedDeps([
      ok({ ...invitation, acceptance_link: PATH }, 201),
      replay(invitation),
    ]);
    const first = await inviteAdministrator(deps, 's', CONTRACTOR_ID);
    expect(first.ok && first.data.path).toBe(PATH);
    expect(first.ok && 'acceptance_link' in first.data).toBe(false);
    expect(seen[0]).toMatchObject({
      method: 'POST',
      path: `/api/v1/organizations/${CONTRACTOR_ID}/invitations`,
      body: { role_keys: ['contractor_admin'] },
    });
    const replayed = await inviteAdministrator(deps, 's', CONTRACTOR_ID);
    expect(replayed.ok && replayed.data.path).toBe(undefined);
  });

  it('cancelling an invitation sends no body', async () => {
    const { deps, seen } = await recordedDeps([ok({ ...invitation, status: 'REVOKED' })]);
    expect((await cancelInvitation(deps, 's', CONTRACTOR_ID, INVITATION)).ok).toBe(true);
    expect(seen[0]).toMatchObject({
      method: 'POST',
      path: `/api/v1/organizations/${CONTRACTOR_ID}/invitations/${INVITATION}/revoke`,
      body: undefined,
    });
  });

  it('an invitation, a block and a skill revision are power actions: a refusal for a fresh sign-in keeps the key', async () => {
    const stale = () => problem(401, 'AUTH_RECENT_SIGN_IN_REQUIRED');
    const invite = await recordedDeps([stale(), ok({ ...invitation, acceptance_link: PATH }, 201)]);
    const old = await inviteAdministrator(invite.deps, 's', CONTRACTOR_ID);
    expect(old.ok ? 'ok' : old.refusal.effect).toBe('step_up');
    const fresh = await inviteAdministrator(invite.deps, 's', CONTRACTOR_ID);
    expect(fresh.ok && fresh.data.path).toBe(PATH);
    expect(invite.seen[1]?.headers['idempotency-key']).toBe(
      invite.seen[0]?.headers['idempotency-key'],
    );
    const { deps, seen } = await recordedDeps([
      stale(),
      ok(block(), 201),
      stale(),
      ok(technician({ version: 5 })),
    ]);
    const place = () => placeBlock(deps, 's', 'contractor', CONTRACTOR_ID, 'why');
    const revise = () => reviseSkills(deps, 's', TECHNICIAN_ID, 4, [SKILL(1)], 'FIXTURE_REASON');
    const refused = await place();
    expect(refused.ok ? 'ok' : refused.refusal.effect).toBe('step_up');
    expect((await place()).ok).toBe(true);
    const refusedSkills = await revise();
    expect(refusedSkills.ok ? 'ok' : refusedSkills.refusal.effect).toBe('step_up');
    expect((await revise()).ok).toBe(true);
    expect(seen).toHaveLength(4);
    expect(seen[1]?.headers['idempotency-key']).toBe(seen[0]?.headers['idempotency-key']);
    expect(seen[3]?.headers['idempotency-key']).toBe(seen[2]?.headers['idempotency-key']);
    expect(seen[0]?.body).toEqual({
      subject_type: 'contractor',
      subject_id: CONTRACTOR_ID,
      reason: 'why',
    });
    expect(seen[2]).toMatchObject({
      path: `/api/v1/manage/technicians/${TECHNICIAN_ID}/skills`,
      body: { expected_version: 4, skill_ids: [SKILL(1)], reason_code: 'FIXTURE_REASON' },
    });
  });

  it('availability: the complete list at the version read, and a version conflict is never resent', async () => {
    const windows = [
      { starts_at: '2026-12-28T15:00:30.000Z', ends_at: '2026-12-28T23:00:00.000Z' },
      { starts_at: '2026-12-29T15:00:00.000Z', ends_at: '2026-12-29T23:00:00.000Z' },
    ];
    const reason = 'TECHNICIAN_REQUEST';
    const { deps, seen } = await recordedDeps([
      problem(409, 'VERSION_CONFLICT'),
      ok(technician({ version: 6 })),
    ]);
    const refused = await overrideAvailability(deps, 's', TECHNICIAN_ID, 4, windows, reason);
    expect(refused.ok ? 'ok' : refused.refusal.effect).toBe('refetch');
    expect(seen).toHaveLength(1);
    const sent = await overrideAvailability(deps, 's', TECHNICIAN_ID, 5, windows, reason);
    expect(sent.ok).toBe(true);
    expect(seen[0]).toMatchObject({
      method: 'POST',
      path: `/api/v1/manage/technicians/${TECHNICIAN_ID}/availability`,
      body: { expected_version: 4, windows, reason_code: reason },
    });
    expect(seen[1]?.body).toEqual({ expected_version: 5, windows, reason_code: reason });
    expect(seen[1]?.headers['idempotency-key']).not.toBe(seen[0]?.headers['idempotency-key']);
  });

  it('the technicians are paged with the server’s own cursor, and the pages are read together', async () => {
    const page = (n: number, next: string | null) =>
      ok({
        contractor_id: CONTRACTOR_ID,
        technicians: [technician({ id: SKILL(n) })],
        next_after: next,
      });
    const { deps, seen } = await recordedDeps([
      page(1, SKILL(1)),
      page(1, SKILL(1)),
      page(2, null),
      problem(404, 'SUPPLY_CONTRACTOR_NOT_FOUND'),
    ]);
    const one = await readTechnicianPages(deps, CONTRACTOR_ID, 1);
    expect(one.ok && [one.data.technicians.length, one.data.more]).toEqual([1, true]);
    const two = await readTechnicianPages(deps, CONTRACTOR_ID, 5);
    expect(two.ok && [two.data.technicians.length, two.data.more]).toEqual([2, false]);
    expect(seen.at(-1)?.path).toBe(
      `/api/v1/contractors/${CONTRACTOR_ID}/technicians?after=${SKILL(1)}`,
    );
    expect((await readCompanyTechnicians(deps, CONTRACTOR_ID)).ok).toBe(false);
  });
});

describe('the one-time link (P2-4)', () => {
  const answer = (link: string | undefined, replayed = false) =>
    splitInvitation({
      ok: true,
      status: 201,
      correlationId: 'corr-1',
      data: { ...invitation, ...(link === undefined ? {} : { acceptance_link: link }) },
      replayed,
    });

  it('leaves the answer, and only the exact path the server issues is ever shown', () => {
    const split = answer(PATH);
    expect(JSON.stringify(split.answer)).not.toContain(TOKEN);
    expect(split.path).toBe(PATH);
    for (const odd of [
      `https://evil.example.test${PATH}`,
      `//evil.example.test${PATH}`,
      `${PATH}x`,
      '/somewhere#token=short',
      undefined,
    ]) {
      expect(answer(odd).path, String(odd)).toBeUndefined();
    }
    expect(answer(PATH, true).path, 'a replay').toBeUndefined();
  });

  it('is whole only with the configured origin; without one it is the path, never a guess', () => {
    expect(linkToShow(PATH, 'https://contractor.example.test')).toBe(
      `https://contractor.example.test${PATH}`,
    );
    expect(linkToShow(PATH, undefined)).toBe(PATH);
  });

  it('exists in one view only and is gone from every other', () => {
    const invited = { type: 'invited', invitationId: INVITATION, expiresAt: 'later' } as const;
    const shown = invitationReducer(NO_INVITATION, { ...invited, path: PATH });
    expect(shown).toEqual({
      kind: 'shown',
      path: PATH,
      invitationId: INVITATION,
      expiresAt: 'later',
    });
    const after: InvitationView[] = [
      invitationReducer(shown, { type: 'put_away' }),
      invitationReducer(shown, { type: 'cancelled' }),
      invitationReducer(shown, { type: 'another' }),
      invitationReducer(shown, { ...invited, path: undefined }),
    ];
    expect(after.map((view) => view.kind)).toEqual(['done', 'idle', 'idle', 'lost']);
    for (const view of after) expect(JSON.stringify(view)).not.toContain(TOKEN);
    // nothing to put away: a lost link stays lost, so it can still be cancelled
    expect(invitationReducer(after[3] ?? NO_INVITATION, { type: 'put_away' }).kind).toBe('lost');
  });
});

describe('the skills (P2-6)', () => {
  const trades = [
    {
      id: SKILL(9),
      trade_code: 'FIXTURE_TRADE',
      retired_at: null,
      skills: [
        { id: SKILL(1), skill_code: 'ONE', retired_at: null },
        { id: SKILL(2), skill_code: 'TWO', retired_at: null },
        { id: SKILL(3), skill_code: 'OLD', retired_at: '2026-11-01T00:00:00.000Z' },
      ],
    },
  ];
  const plan = (held: readonly string[], text: string) =>
    planSkills(skillChoices(trades, held), held, readChanges(text));

  it('offers a retired skill only to someone who holds it, and keeps an unlisted one', () => {
    expect(skillChoices(trades, []).map((c) => c.id)).toEqual([SKILL(1), SKILL(2)]);
    expect(skillChoices(trades, [SKILL(3), SKILL(7)]).map((c) => c.id)).toEqual([
      SKILL(1),
      SKILL(2),
      SKILL(3),
      SKILL(7),
    ]);
  });

  it('names a skill in words and keeps its code', () => {
    expect(skillChoices(trades, [SKILL(7)]).map((c) => [c.name, c.code])).toEqual([
      ['Fixture trade: ONE', 'FIXTURE_TRADE: ONE'],
      ['Fixture trade: TWO', 'FIXTURE_TRADE: TWO'],
      [`Skill ${SKILL(7).slice(0, 8)}, not in the list`, null],
    ]);
  });

  it('sends the complete set, not the change', () => {
    const text = switchSkill(readChanges(''), [SKILL(1)], SKILL(2), true);
    expect(plan([SKILL(1)], text).next).toEqual([SKILL(1), SKILL(2)]);
    const without = switchSkill(readChanges(text), [SKILL(1)], SKILL(1), false);
    expect(plan([SKILL(1)], without).next).toEqual([SKILL(2)]);
    // switched back: nothing is changed
    const back = switchSkill(readChanges(text), [SKILL(1)], SKILL(2), false);
    expect(plan([SKILL(1)], back)).toMatchObject({ added: [], removed: [] });
  });

  it('lays the same change over a set another person changed meanwhile, and takes nothing of theirs', () => {
    const text = switchSkill(readChanges(''), [SKILL(1)], SKILL(2), true);
    expect(plan([SKILL(1), SKILL(3)], text).next).toEqual([SKILL(1), SKILL(3), SKILL(2)]);
    // they gave the same skill: there is no change left to send
    expect(plan([SKILL(1), SKILL(2)], text).added).toEqual([]);
  });

  it('holds the server’s statuses and its bound', () => {
    const command = read(
      'domains/marketplace-supply/src/application/commands/technician-commands.ts',
    );
    const list = /SKILLS_REVISABLE[^=]*= \[([^\]]*)\]/.exec(command)?.[1] ?? '';
    expect([...list.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1])).toEqual([...SKILLS_REVISABLE]);
    const runtime = read('domains/marketplace-supply/src/application/commands/runtime.ts');
    expect(runtime).toContain(`MAX_LIST_ITEMS = ${String(MAX_SKILLS)};`);
  });
});
