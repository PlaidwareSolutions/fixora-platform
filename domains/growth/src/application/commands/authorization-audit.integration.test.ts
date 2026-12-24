import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import type { GrowthApplication } from '../../contracts/application.js';
import { recipientRepository } from '../../infrastructure/repositories/recipient-repository.js';
import {
  REGION_ID,
  appRejection,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  type Harness,
  PERMIT,
  REASON,
  SCHEDULED_FOR,
  type Staff,
  TEST_FRESHNESS,
  TEST_REGISTRY,
  composeFor,
  draft,
  job,
  newStaff,
  running,
  scheduled,
  staff,
  validated,
  withContext,
} from './application.test-support.js';
import { growthFingerprint, growthTableCount } from './battery.test-support.js';

/**
 * FIX-GROW-005 plan D-2, D-3, D-4, D-9 and D-10 (requirement steps 1, 5 and 7) on a real
 * PostgreSQL:
 *
 * - the command-level actor matrix: every key of `application.commands` has a row, and every row
 *   names a key (a new command without a row fails). A staff command refuses a system actor, an
 *   actor of no known shape and a missing actor; a system command refuses an unregistered system
 *   actor at the audit writer. No refusal writes anything (the D-4 fingerprint);
 * - the second-person rule (OD-W9-06, founder round 27): whoever drafted or proposed any part of the
 *   version can never approve it, whatever grant they hold;
 * - the audit of every staff action (creation, version, segment, validation, approval, schedule,
 *   start, pause, completion) with the actor, the reason and the version, and no message content,
 *   no contact data and no person's id in any summary; the actions observed equal the action
 *   literals a source scan of `src/` finds.
 */
describe('FIX-GROW-005: the command-level authorization matrix and the audit', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let h: Harness;
  let people: Staff;
  beforeEach(() => {
    h = composeFor(handle.db(), { consentFreshness: TEST_FRESHNESS });
    people = newStaff(h.scripted);
    h.scripted.frequency = PERMIT;
  });

  type Commands = GrowthApplication['commands'];
  type Key = keyof Commands;

  /** A fixture every row runs against: a running campaign with an ELIGIBLE recipient. */
  interface Fixture {
    readonly validatedId: string;
    readonly validatedVersion: number;
    readonly validatedVersionId: string;
    readonly scheduledId: string;
    readonly scheduledVersion: number;
    readonly runningId: string;
    readonly runningVersion: number;
    readonly recipientId: string;
    /** An ELIGIBLE recipient: the send row reaches its write (and the audit writer). */
    readonly eligibleId: string;
  }

  async function fixture(): Promise<Fixture> {
    const v = await validated(h.app, inTx, people);
    const s = await scheduled(h.app, inTx, people);
    const r = await running(h.app, inTx, people);
    const userId = randomUUID();
    const propertyId = randomUUID();
    h.scripted.reachable(userId, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: r.runId,
        recipientUserId: userId,
        propertyId,
      }),
    );
    const eligibleUser = randomUUID();
    const eligibleProperty = randomUUID();
    h.scripted.reachable(eligibleUser, eligibleProperty);
    const { recipient: eligible } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: r.runId,
        recipientUserId: eligibleUser,
        propertyId: eligibleProperty,
      }),
    );
    await inTx((tx) =>
      h.app.commands.evaluateRecipient(tx, {
        actor: job,
        recipientId: eligible.id,
        operationId: randomUUID(),
      }),
    );
    return {
      eligibleId: eligible.id,
      validatedId: v.campaignId,
      validatedVersion: v.version,
      validatedVersionId: v.versionId,
      scheduledId: s.campaignId,
      scheduledVersion: s.version,
      runningId: r.campaignId,
      runningVersion: r.version,
      recipientId: recipient.id,
    };
  }

  /** Each command's well-formed input for an actor (D-3: one row per key). */
  const inputs: Record<Key, (f: Fixture, actor: unknown) => unknown> = {
    createCampaign: (_f, actor) => ({
      actor,
      campaignId: randomUUID(),
      campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
      displayName: 'Autumn furnace check',
      reason: REASON,
    }),
    createCampaignVersion: (f, actor) => ({
      actor,
      campaignId: f.validatedId,
      expectedVersion: f.validatedVersion,
      reason: REASON,
      campaignVersionId: randomUUID(),
      triggerId: randomUUID(),
      audienceDefinitionId: undefined,
    }),
    validateCampaign: (f, actor) => ({
      actor,
      campaignId: f.validatedId,
      expectedVersion: f.validatedVersion,
      reason: REASON,
      campaignVersionId: f.validatedVersionId,
    }),
    scheduleCampaign: (f, actor) => ({
      actor,
      campaignId: f.validatedId,
      expectedVersion: f.validatedVersion,
      reason: REASON,
      campaignVersionId: f.validatedVersionId,
      scheduledFor: SCHEDULED_FOR,
      campaignRunId: randomUUID(),
    }),
    startCampaignRun: (f, actor) => ({
      actor,
      campaignId: f.scheduledId,
      expectedVersion: f.scheduledVersion,
      reason: REASON,
    }),
    pauseCampaign: (f, actor) => ({
      actor,
      campaignId: f.runningId,
      expectedVersion: f.runningVersion,
      reason: REASON,
    }),
    completeCampaign: (f, actor) => ({
      actor,
      campaignId: f.runningId,
      expectedVersion: f.runningVersion,
      reason: REASON,
    }),
    createSegment: (_f, actor) => ({
      actor,
      segmentId: randomUUID(),
      newAudienceDefinitionId: randomUUID(),
      audienceDefinitionId: undefined,
      audienceDisplayName: 'In-app homeowners',
      attribute: 'COMMUNICATION_PREFERENCE',
      attributeValue: 'IN_APP',
      reason: REASON,
    }),
    evaluateRecipient: (f, actor) => ({
      actor,
      recipientId: f.recipientId,
      operationId: randomUUID(),
    }),
    requestCampaignSend: (f, actor) => ({
      actor,
      recipientId: f.eligibleId,
      operationId: randomUUID(),
    }),
    recordCampaignConversion: (f, actor) => ({
      actor,
      recipientId: f.recipientId,
      operationId: randomUUID(),
      sourceEventId: randomUUID(),
      sourceEventType: 'WORK_COMPLETED',
      occurredAt: new Date(),
    }),
    updateLifecycleState: (_f, actor) => ({ actor, userId: randomUUID(), state: 'REGISTERED' }),
  };

  /** The staff commands: a user actor only (`userActor`); the others take a system actor too. */
  const STAFF_ONLY: readonly Key[] = [
    'createCampaign',
    'createCampaignVersion',
    'validateCampaign',
    'scheduleCampaign',
    'startCampaignRun',
    'pauseCampaign',
    'completeCampaign',
    'createSegment',
  ];
  const SYSTEM_OR_STAFF: readonly Key[] = [
    'evaluateRecipient',
    'requestCampaignSend',
    'recordCampaignConversion',
    'updateLifecycleState',
  ];

  test('D-3: the matrix rows equal the keys of application.commands', () => {
    expect([...STAFF_ONLY, ...SYSTEM_OR_STAFF].sort()).toEqual(Object.keys(h.app.commands).sort());
    expect(Object.keys(inputs).sort()).toEqual(Object.keys(h.app.commands).sort());
  });

  test('D-4: the fingerprint reads every growth table', async () => {
    expect(await growthTableCount(handle.db())).toBeGreaterThanOrEqual(13);
  });

  /** The actors whose audit rows the fingerprint reads: the staff and every Growth system actor. */
  const known = () => [
    people.drafter,
    people.approver,
    people.other,
    ...TEST_REGISTRY.entries
      .filter((entry) => entry.key.startsWith('growth'))
      .map((entry) => entry.actor_id),
  ];

  const readAudit = (actorId: string) => readAuditEvents(handle.db(), { actorId });

  const call = (key: Key, input: unknown) =>
    inTx((tx) =>
      (h.app.commands[key] as (tx: Transaction, input: unknown) => Promise<unknown>)(tx, input),
    );

  for (const key of STAFF_ONLY) {
    test(`step 1, ${key}: a system actor, a shapeless actor and no actor are refused; nothing is written`, async () => {
      const f = await fixture();
      const stranger = randomUUID();
      const watched = [...known(), stranger];
      const before = await growthFingerprint(handle.db(), watched, readAudit);
      for (const actor of [
        job,
        { type: 'system', actorId: stranger },
        { type: 'user' },
        { type: 'user', userId: 'not-a-uuid' },
        { type: 'staff', userId: people.drafter },
        undefined,
      ]) {
        const error = await rejection(call(key, inputs[key](f, actor)));
        expect(error, `${key} accepted ${JSON.stringify(actor)}`).toBeInstanceOf(TypeError);
      }
      expect(await growthFingerprint(handle.db(), watched, readAudit)).toBe(before);
    });
  }

  for (const key of ['evaluateRecipient', 'requestCampaignSend'] as const) {
    test(`step 1, ${key}: an unregistered system actor and a shapeless actor are refused, nothing is written; the registered job actor then succeeds`, async () => {
      const f = await fixture();
      const stranger = randomUUID();
      const watched = [...known(), stranger];
      const before = await growthFingerprint(handle.db(), watched, readAudit);
      for (const actor of [
        { type: 'system', actorId: stranger },
        { type: 'system', actorId: 'growth.process-campaign-recipients' },
        { type: 'user' },
        undefined,
      ]) {
        const error = await rejection(call(key, inputs[key](f, actor)));
        expect(error, `${key} accepted ${JSON.stringify(actor)}`).toBeInstanceOf(Error);
        // not a domain decision: the refusal is the actor's (a TypeError or the audit writer's)
        const code = (error as { code?: unknown }).code;
        expect(typeof code === 'string' && code.startsWith('GROWTH_')).toBe(false);
      }
      expect(await growthFingerprint(handle.db(), watched, readAudit)).toBe(before);
      // the same input with the registered actor is decided: the refusals above were the actor's
      const decided = (await call(key, inputs[key](f, job))) as { outcome: string };
      expect(decided.outcome).toBe('changed');
    });
  }

  test('step 1, recordCampaignConversion and updateLifecycleState refuse every actor, the registered job included (OD-W9-10, OD-W9-26 placeholders); the actor cell is moot', async () => {
    const f = await fixture();
    const before = await growthFingerprint(handle.db(), known(), readAudit);
    expect(
      (
        (await rejection(
          call('recordCampaignConversion', inputs.recordCampaignConversion(f, job)),
        )) as {
          code: string;
        }
      ).code,
    ).toMatch(/^GROWTH_(ATTRIBUTION_RULE_UNDECIDED|INVALID_STATE_TRANSITION)$/);
    expect(
      (
        (await rejection(call('updateLifecycleState', inputs.updateLifecycleState(f, job)))) as {
          code: string;
        }
      ).code,
    ).toBe('GROWTH_LIFECYCLE_RULE_UNDECIDED');
    expect(await growthFingerprint(handle.db(), known(), readAudit)).toBe(before);
  });

  // Step 7: the second-person rule -----------------------------------------------------------------

  const schedule = (v: { campaignId: string; version: number; versionId: string }, by: string) =>
    inTx((tx) =>
      h.app.commands.scheduleCampaign(tx, {
        actor: staff(by),
        campaignId: v.campaignId,
        expectedVersion: v.version,
        reason: REASON,
        campaignVersionId: v.versionId,
        scheduledFor: SCHEDULED_FOR,
        campaignRunId: randomUUID(),
      }),
    );

  test("step 7: a proposer who did not draft (validated another drafter's version) cannot approve it", async () => {
    const proposer = randomUUID();
    h.scripted.proposers.add(proposer);
    h.scripted.approvers.add(proposer);
    const d = await draft(h.app, inTx, people.drafter);
    const v = await inTx((tx) =>
      h.app.commands.validateCampaign(tx, {
        actor: staff(proposer),
        campaignId: d.campaignId,
        expectedVersion: d.version,
        reason: REASON,
        campaignVersionId: d.versionId,
      }),
    );
    const before = await growthFingerprint(handle.db(), known(), readAudit);
    const error = await appRejection(
      schedule(
        { campaignId: d.campaignId, version: v.data.version, versionId: d.versionId },
        proposer,
      ),
    );
    expect(error.code).toBe('GROWTH_APPROVER_IS_DRAFTER');
    // and the drafter cannot approve it either, holding the grant
    h.scripted.approvers.add(people.drafter);
    const drafterError = await appRejection(
      schedule(
        { campaignId: d.campaignId, version: v.data.version, versionId: d.versionId },
        people.drafter,
      ),
    );
    expect(drafterError.code).toBe('GROWTH_APPROVER_IS_DRAFTER');
    expect(await growthFingerprint(handle.db(), known(), readAudit)).toBe(before);
    // a third person approves
    expect(
      (
        await schedule(
          { campaignId: d.campaignId, version: v.data.version, versionId: d.versionId },
          people.approver,
        )
      ).data.state,
    ).toBe('SCHEDULED');
  });

  // Step 5: the audit --------------------------------------------------------------------------------

  const DISPLAY_NEEDLE = 'Autumn furnace check NEEDLE-5c7e';
  const AUDIENCE_NEEDLE = 'Audience NEEDLE-a1d2';

  test('step 5: every staff action is audited with its actor, reason and version; no content, contact or person in any row', async () => {
    const reasonOf = (step: string) => `${REASON} (${step})`;
    const at = (step: string) => reasonOf(step);
    const audienceId = randomUUID();
    await inTx((tx) =>
      h.app.commands.createSegment(tx, {
        actor: staff(people.drafter),
        segmentId: randomUUID(),
        newAudienceDefinitionId: audienceId,
        audienceDefinitionId: undefined,
        audienceDisplayName: AUDIENCE_NEEDLE,
        attribute: 'COMMUNICATION_PREFERENCE',
        attributeValue: 'IN_APP',
        reason: at('segment'),
      }),
    );
    await inTx((tx) =>
      h.app.commands.createSegment(tx, {
        actor: staff(people.drafter),
        segmentId: randomUUID(),
        newAudienceDefinitionId: undefined,
        audienceDefinitionId: audienceId,
        audienceDisplayName: undefined,
        attribute: 'OPEN_SERVICE_REGION',
        attributeValue: REGION_ID,
        reason: at('segment'),
      }),
    );
    const campaignId = randomUUID();
    const created = await inTx((tx) =>
      h.app.commands.createCampaign(tx, {
        actor: staff(people.drafter),
        campaignId,
        campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
        displayName: DISPLAY_NEEDLE,
        reason: at('create'),
      }),
    );
    const versionId = randomUUID();
    const versioned = await inTx((tx) =>
      h.app.commands.createCampaignVersion(tx, {
        actor: staff(people.drafter),
        campaignId,
        expectedVersion: created.data.version,
        reason: at('version'),
        campaignVersionId: versionId,
        triggerId: randomUUID(),
        audienceDefinitionId: audienceId,
      }),
    );
    const valid = await inTx((tx) =>
      h.app.commands.validateCampaign(tx, {
        actor: staff(people.drafter),
        campaignId,
        expectedVersion: versioned.data.version,
        reason: at('validate'),
        campaignVersionId: versionId,
      }),
    );
    const approved = await inTx((tx) =>
      h.app.commands.scheduleCampaign(tx, {
        actor: staff(people.approver),
        campaignId,
        expectedVersion: valid.data.version,
        reason: at('approve'),
        campaignVersionId: versionId,
        scheduledFor: SCHEDULED_FOR,
        campaignRunId: randomUUID(),
      }),
    );
    const started = await inTx((tx) =>
      h.app.commands.startCampaignRun(tx, {
        actor: staff(people.approver),
        campaignId,
        expectedVersion: approved.data.version,
        reason: at('start'),
      }),
    );
    // a recipient decided and sent to, so the system rows are in the scan as well
    const userId = randomUUID();
    const propertyId = randomUUID();
    h.scripted.reachable(userId, propertyId);
    const { recipient } = await inTx((tx) =>
      recipientRepository.createRecipient(tx, {
        campaignRunId: approved.data.runs[0]?.id ?? '',
        recipientUserId: userId,
        propertyId,
      }),
    );
    await inTx((tx) =>
      h.app.commands.evaluateRecipient(tx, {
        actor: job,
        recipientId: recipient.id,
        operationId: randomUUID(),
      }),
    );
    await inTx((tx) =>
      h.app.commands.requestCampaignSend(tx, {
        actor: job,
        recipientId: recipient.id,
        operationId: randomUUID(),
      }),
    );
    const paused = await inTx((tx) =>
      h.app.commands.pauseCampaign(tx, {
        actor: staff(people.approver),
        campaignId,
        expectedVersion: started.data.version,
        reason: at('pause'),
      }),
    );
    expect(paused.data.state).toBe('PAUSED');
    // completion on a second running campaign
    const other = await running(h.app, inTx, people);
    await inTx((tx) =>
      h.app.commands.completeCampaign(tx, {
        actor: staff(people.approver),
        campaignId: other.campaignId,
        expectedVersion: other.version,
        reason: at('complete'),
      }),
    );

    const staffRows = [
      ...(await readAuditEvents(handle.db(), { actorId: people.drafter })),
      ...(await readAuditEvents(handle.db(), { actorId: people.approver })),
    ].filter((row) => row.resource_id === campaignId || row.reason?.endsWith('(segment)') === true);
    const summary = staffRows
      .map((row) => [row.action, row.actor_id, row.reason])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(summary).toEqual(
      [
        ['growth.campaign.approved', people.approver, at('approve')],
        ['growth.campaign.created', people.drafter, at('create')],
        ['growth.campaign.paused', people.approver, at('pause')],
        ['growth.campaign.run_started', people.approver, at('start')],
        ['growth.campaign.validated', people.drafter, at('validate')],
        ['growth.campaign.version_created', people.drafter, at('version')],
        ['growth.segment.created', people.drafter, at('segment')],
        ['growth.segment.created', people.drafter, at('segment')],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    // every campaign row names the version before and after (FIX-API-004)
    const campaignRows = staffRows
      .filter((r) => r.resource_type === 'campaign')
      .sort(
        (x, y) =>
          (x.after_summary as { version: number }).version -
          (y.after_summary as { version: number }).version,
      );
    const versions = campaignRows.map((r) => [
      (r.before_summary as { version?: number } | null)?.version ?? null,
      (r.after_summary as { version: number }).version,
    ]);
    // each row starts at the version the one before it ended at, and moves it on; the last is the pause's
    for (const [index, [before, after]] of versions.entries()) {
      if (index > 0) expect(before, campaignRows[index]?.action).toBe(versions[index - 1]?.[1]);
      expect(after, campaignRows[index]?.action).toBeGreaterThan(before ?? 0);
    }
    expect(versions.at(-1)?.[1]).toBe(paused.data.version);
    const completion = (await readAuditEvents(handle.db(), { actorId: people.approver })).find(
      (row) => row.action === 'growth.campaign.completed' && row.resource_id === other.campaignId,
    );
    expect(completion?.reason).toBe(at('complete'));

    // no content, contact data or person's id in any Growth row (D-9)
    const all = [];
    for (const actorId of known()) all.push(...(await readAuditEvents(handle.db(), { actorId })));
    expect(all.length).toBeGreaterThanOrEqual(12);
    const text = all
      .map((row) =>
        JSON.stringify([
          row.action,
          row.resource_type,
          row.resource_id,
          row.before_summary,
          row.after_summary,
          row.reason,
        ]),
      )
      .join('\n');
    for (const needle of [
      DISPLAY_NEEDLE,
      AUDIENCE_NEEDLE,
      userId,
      propertyId,
      'in_app',
      'IN_APP',
    ]) {
      expect(text.includes(needle), `audit holds ${needle}`).toBe(false);
    }
  });

  test('step 5: the actions observed equal the action literals of src/ (a new action without a test fails)', () => {
    const root = join(__dirname, '..', '..');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith('.ts') && !/\.test(-support)?\.ts$/.test(entry.name)) {
          files.push(path);
        }
      }
    };
    walk(root);
    const literals = new Set<string>();
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(
        /['"`](growth\.[a-z_]+\.[a-z_]+)['"`]/g,
      )) {
        literals.add(match[1] ?? '');
      }
    }
    // the staff actions this suite observes, the run failure of the jobs suite, the erasure
    // participant's rows (erasure suite) and the recipient moves (`growth.recipient.<operation>`,
    // built from the FIX-GROW-003 operation name, so they are not literals)
    expect([...literals].sort()).toEqual(
      [
        'growth.campaign.approved',
        'growth.campaign.completed',
        'growth.campaign.created',
        'growth.campaign.paused',
        'growth.campaign.run_failed',
        'growth.campaign.run_started',
        'growth.campaign.validated',
        'growth.campaign.version_created',
        'growth.segment.created',
        ...EXPECTED_SYSTEM_LITERALS,
      ].sort(),
    );
  });
});

/**
 * The system rows written under a literal action (D-9): the erasure participant's (FIX-GROW-004
 * D-7, proved by `erasure.integration.test.ts`) and the consumers' recipient suppression.
 */
const EXPECTED_SYSTEM_LITERALS: readonly string[] = [
  'growth.erasure.cleared',
  'growth.erasure.deleted',
  'growth.erasure.linked',
  'growth.erasure.reopened',
  'growth.erasure.requested',
  'growth.erasure.vetoed',
  // FIX-VS-011 (OD-W9-10 A), proved by `reminder-facts.integration.test.ts`
  'growth.recipient.record_later_event',
];
