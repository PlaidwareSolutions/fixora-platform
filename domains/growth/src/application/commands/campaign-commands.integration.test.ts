import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import type { Transaction } from '@fixora/platform-database';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  appRejection,
  constraintOf,
  rejection,
  useTestDatabase,
} from '../../infrastructure/repositories/growth.test-support.js';
import {
  type Harness,
  REASON,
  SCHEDULED_FOR,
  type Staff,
  composeFor,
  draft,
  newStaff,
  running,
  scheduled,
  staff,
  validated,
  withContext,
} from './application.test-support.js';

/**
 * FIX-GROW-002 on a real PostgreSQL: the staff campaign and segment commands in the section 7
 * order, the expected version (FIX-API-004), the audit row with its reason (section 15), the
 * second-person approval (OD-W9-06), the grant re-check in the approval's transaction (D-8) and the
 * frozen validated version (G-GROW-003-3).
 */
describe('FIX-GROW-002: the campaign and segment commands', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let h: Harness;
  let people: Staff;

  beforeEach(() => {
    h = composeFor(handle.db());
    people = newStaff(h.scripted);
  });

  const rows = <R>(sql: string, params: readonly unknown[] = []): Promise<R[]> =>
    inTx(async (tx) => (await tx.query(sql, params as never)).rows as R[]);
  const countOf = async (table: string, column: string, id: string): Promise<number> => {
    const [row] = await rows<{ n: number }>(
      `SELECT count(*)::integer AS n FROM growth.${table} WHERE ${column} = $1`,
      [id],
    );
    return row?.n ?? 0;
  };

  describe('CreateCampaign and CreateCampaignVersion', () => {
    test('a draft of the one decided type, its drafter recorded and audited with the reason', async () => {
      const d = await draft(h.app, inTx, people.drafter);
      const view = await h.app.queries.getCampaign(d.campaignId);
      expect(view).toMatchObject({
        id: d.campaignId,
        campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
        state: 'DRAFT',
        created_by_user_id: people.drafter,
        validated_version_id: null,
        approved_version_id: null,
      });
      expect(view.versions).toEqual([
        expect.objectContaining({
          id: d.versionId,
          audience_definition_id: d.audienceId,
          trigger_type: 'STAFF_SCHEDULED',
        }),
      ]);
      const audit = await readAuditEvents(handle.db(), { actorId: people.drafter });
      expect(audit.map((a) => a.action)).toEqual([
        'growth.segment.created',
        'growth.segment.created',
        'growth.campaign.created',
        'growth.campaign.version_created',
      ]);
      for (const row of audit) expect(row.reason).toBe(REASON);
      // the segment value (a region reference) is not copied into the audit row
      expect(JSON.stringify(audit)).not.toContain('IN_APP');
    });

    test('OD-W9-04: another campaign type is refused and nothing is written', async () => {
      const campaignId = randomUUID();
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.createCampaign(tx, {
            actor: staff(people.drafter),
            campaignId,
            campaignType: 'CAPACITY_FILL',
            displayName: 'Fill the slow week',
            reason: REASON,
          }),
        ),
      );
      expect(error.code).toBe('GROWTH_CAMPAIGN_TYPE_UNDECIDED');
      expect(await countOf('campaigns', 'id', campaignId)).toBe(0);
    });

    test('a malformed request names its fields and reads nothing', async () => {
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.createCampaign(tx, {
            actor: staff(people.drafter),
            campaignId: 'not-a-uuid',
            campaignType: 'seasonal',
            displayName: '',
            reason: '   ',
          }),
        ),
      );
      expect(error.code).toBe('GROWTH_REQUEST_INVALID');
      expect(error.details).toEqual({
        fields: ['campaign_id', 'campaign_type', 'display_name', 'reason'],
      });
    });

    test('a stale expected version is VERSION_CONFLICT with the current version', async () => {
      const d = await draft(h.app, inTx, people.drafter);
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.createCampaignVersion(tx, {
            actor: staff(people.drafter),
            campaignId: d.campaignId,
            expectedVersion: d.version - 1,
            reason: REASON,
            campaignVersionId: randomUUID(),
            triggerId: randomUUID(),
            audienceDefinitionId: d.audienceId,
          }),
        ),
      );
      expect(error.code).toBe('VERSION_CONFLICT');
      expect(error.details).toEqual({ current_version: d.version });
    });

    test('a validated campaign takes no new version (D-6)', async () => {
      const v = await validated(h.app, inTx, people);
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.createCampaignVersion(tx, {
            actor: staff(people.drafter),
            campaignId: v.campaignId,
            expectedVersion: v.version,
            reason: REASON,
            campaignVersionId: randomUUID(),
            triggerId: randomUUID(),
            audienceDefinitionId: v.audienceId,
          }),
        ),
      );
      expect(error.code).toBe('GROWTH_CAMPAIGN_NOT_DRAFT');
    });
  });

  describe('CreateSegment (OD-W9-07)', () => {
    const segment = (attribute: string, attributeValue: unknown) =>
      inTx((tx) =>
        h.app.commands.createSegment(tx, {
          actor: staff(people.drafter),
          segmentId: randomUUID(),
          newAudienceDefinitionId: randomUUID(),
          audienceDefinitionId: undefined,
          audienceDisplayName: 'Probe audience',
          attribute,
          attributeValue,
          reason: REASON,
        }),
      );

    test('equipment type and past service are gated until counsel answers (OD-W9-22)', async () => {
      for (const attribute of ['EQUIPMENT_TYPE', 'PAST_SERVICE']) {
        expect((await appRejection(segment(attribute, 'FURNACE'))).code).toBe(
          'GROWTH_SEGMENT_ATTRIBUTE_GATED',
        );
      }
    });

    test('an attribute off the allowlist is refused (a diagnosis outcome is not on it)', async () => {
      expect((await appRejection(segment('DIAGNOSIS_OUTCOME', 'LEAK'))).code).toBe(
        'GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED',
      );
    });

    test('the marketing consent segment takes no value; the others need one', async () => {
      expect((await appRejection(segment('MARKETING_CONSENT', 'YES'))).details).toEqual({
        fields: ['attribute_value'],
      });
      expect((await appRejection(segment('OPEN_SERVICE_REGION', undefined))).details).toEqual({
        fields: ['attribute_value'],
      });
      const made = await segment('MARKETING_CONSENT', undefined);
      expect(made.data).toMatchObject({ attribute: 'MARKETING_CONSENT', attribute_value: null });
      expect(await h.app.queries.getSegment(made.data.id)).toEqual(made.data);
    });

    test('exactly one of an existing definition or a new one', async () => {
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.createSegment(tx, {
            actor: staff(people.drafter),
            segmentId: randomUUID(),
            newAudienceDefinitionId: randomUUID(),
            audienceDefinitionId: randomUUID(),
            audienceDisplayName: 'Both',
            attribute: 'MARKETING_CONSENT',
            attributeValue: undefined,
            reason: REASON,
          }),
        ),
      );
      expect(error.details).toEqual({
        fields: ['audience_definition_id', 'audience_display_name'],
      });
    });
  });

  describe('ValidateCampaign and the frozen version (G-GROW-003-3)', () => {
    test('records the version and the validator; the version then takes no trigger or rule', async () => {
      const v = await validated(h.app, inTx, people);
      const view = await h.app.queries.getCampaign(v.campaignId);
      expect(view).toMatchObject({
        state: 'VALIDATED',
        validated_version_id: v.versionId,
        validated_by_user_id: people.drafter,
      });
      // a writer that bypasses the command: a rule added after validation is refused by the schema
      const error = await rejection(
        inTx((tx) =>
          tx.query(
            `INSERT INTO growth.suppression_rules (campaign_version_id, rule_code) VALUES ($1, 'PROBE')`,
            [v.versionId],
          ),
        ),
      );
      expect(constraintOf(error)).toBe('suppression_rules_validated');
      expect(await countOf('suppression_rules', 'campaign_version_id', v.versionId)).toBe(0);
    });

    test('a version of another campaign is not found', async () => {
      const a = await draft(h.app, inTx, people.drafter);
      const b = await draft(h.app, inTx, people.drafter);
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.validateCampaign(tx, {
            actor: staff(people.drafter),
            campaignId: a.campaignId,
            expectedVersion: a.version,
            reason: REASON,
            campaignVersionId: b.versionId,
          }),
        ),
      );
      expect(error.code).toBe('GROWTH_CAMPAIGN_VERSION_NOT_FOUND');
    });
  });

  describe('ScheduleCampaign, the approval (OD-W9-06, D-8)', () => {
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

    test('a second staff member approves: the run is created with the picked date', async () => {
      const s = await scheduled(h.app, inTx, people);
      const view = await h.app.queries.getCampaign(s.campaignId);
      expect(view).toMatchObject({
        state: 'SCHEDULED',
        approved_version_id: s.versionId,
        approved_by_user_id: people.approver,
      });
      expect(view.runs).toEqual([
        expect.objectContaining({
          id: s.runId,
          campaign_version_id: s.versionId,
          scheduled_for: SCHEDULED_FOR,
          started_at: null,
        }),
      ]);
      const [approval] = await readAuditEvents(handle.db(), { actorId: people.approver });
      expect(approval).toMatchObject({
        action: 'growth.campaign.approved',
        resource_id: s.campaignId,
        reason: REASON,
      });
      expect(h.scripted.calls).toContain('approver-grant');
      expect(h.scripted.calls).toContain('proposer-grant');
    });

    test('the drafter (the proposer) cannot approve: GROWTH_APPROVER_IS_DRAFTER, nothing written', async () => {
      h.scripted.approvers.add(people.drafter);
      const v = await validated(h.app, inTx, people);
      const error = await appRejection(schedule(v, people.drafter));
      expect(error.code).toBe('GROWTH_APPROVER_IS_DRAFTER');
      expect((await h.app.queries.getCampaign(v.campaignId)).state).toBe('VALIDATED');
      expect(await countOf('campaign_runs', 'campaign_id', v.campaignId)).toBe(0);
    });

    test('a person who drafted only a segment of the audience cannot approve', async () => {
      h.scripted.approvers.add(people.other);
      const d = await draft(h.app, inTx, people.drafter);
      // "other" adds a segment to the audience before any version names it: build a fresh one
      const audienceId = randomUUID();
      await inTx((tx) =>
        h.app.commands.createSegment(tx, {
          actor: staff(people.drafter),
          segmentId: randomUUID(),
          newAudienceDefinitionId: audienceId,
          audienceDefinitionId: undefined,
          audienceDisplayName: 'Shared audience',
          attribute: 'COMMUNICATION_PREFERENCE',
          attributeValue: 'IN_APP',
          reason: REASON,
        }),
      );
      await inTx((tx) =>
        h.app.commands.createSegment(tx, {
          actor: staff(people.other),
          segmentId: randomUUID(),
          newAudienceDefinitionId: undefined,
          audienceDefinitionId: audienceId,
          audienceDisplayName: undefined,
          attribute: 'MARKETING_CONSENT',
          attributeValue: undefined,
          reason: REASON,
        }),
      );
      const versionId = randomUUID();
      const versioned = await inTx((tx) =>
        h.app.commands.createCampaignVersion(tx, {
          actor: staff(people.drafter),
          campaignId: d.campaignId,
          expectedVersion: d.version,
          reason: REASON,
          campaignVersionId: versionId,
          triggerId: randomUUID(),
          audienceDefinitionId: audienceId,
        }),
      );
      const v = await inTx((tx) =>
        h.app.commands.validateCampaign(tx, {
          actor: staff(people.drafter),
          campaignId: d.campaignId,
          expectedVersion: versioned.data.version,
          reason: REASON,
          campaignVersionId: versionId,
        }),
      );
      const error = await appRejection(
        schedule({ campaignId: d.campaignId, version: v.data.version, versionId }, people.other),
      );
      expect(error.code).toBe('GROWTH_APPROVER_IS_DRAFTER');
      // the grants are read only after the second-person check
      expect(h.scripted.calls).toEqual([]);
    });

    test('an approver who no longer holds campaign.approve is refused in the same transaction', async () => {
      h.scripted.approvers.delete(people.approver);
      const v = await validated(h.app, inTx, people);
      expect((await appRejection(schedule(v, people.approver))).code).toBe(
        'GROWTH_APPROVER_INELIGIBLE',
      );
      expect((await h.app.queries.getCampaign(v.campaignId)).state).toBe('VALIDATED');
    });

    test('a proposer who no longer holds campaign.draft blocks the approval', async () => {
      const v = await validated(h.app, inTx, people);
      h.scripted.proposers.delete(people.drafter);
      expect((await appRejection(schedule(v, people.approver))).code).toBe(
        'GROWTH_PROPOSER_INELIGIBLE',
      );
    });

    test('a part with no recorded drafter refuses the approval (GROWTH_DRAFTER_UNKNOWN)', async () => {
      const v = await validated(h.app, inTx, people);
      // a row written before the drafter was recorded: the definition's drafter is unknown
      await inTx(async (tx) => {
        await tx.query('ALTER TABLE growth.audience_definitions DISABLE TRIGGER USER');
        await tx.query(
          'UPDATE growth.audience_definitions SET created_by_user_id = NULL WHERE id = $1',
          [v.audienceId],
        );
        await tx.query('ALTER TABLE growth.audience_definitions ENABLE TRIGGER USER');
      });
      expect((await appRejection(schedule(v, people.approver))).code).toBe(
        'GROWTH_DRAFTER_UNKNOWN',
      );
    });

    test('a malformed date is refused before anything is read', async () => {
      const v = await validated(h.app, inTx, people);
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.scheduleCampaign(tx, {
            actor: staff(people.approver),
            campaignId: v.campaignId,
            expectedVersion: v.version,
            reason: REASON,
            campaignVersionId: v.versionId,
            scheduledFor: '10 December',
            campaignRunId: randomUUID(),
          }),
        ),
      );
      expect(error.details).toEqual({ fields: ['scheduled_for'] });
      expect(h.scripted.calls).toEqual([]);
    });

    test('a date already past is refused before anything is read (review nit)', async () => {
      const v = await validated(h.app, inTx, people);
      h.scripted.calls.length = 0;
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.scheduleCampaign(tx, {
            actor: staff(people.approver),
            campaignId: v.campaignId,
            expectedVersion: v.version,
            reason: REASON,
            campaignVersionId: v.versionId,
            scheduledFor: new Date(Date.now() - 60_000).toISOString(),
            campaignRunId: randomUUID(),
          }),
        ),
      );
      expect(error.code).toBe('GROWTH_REQUEST_INVALID');
      expect(error.details).toEqual({ fields: ['scheduled_for'] });
      expect(h.scripted.calls).toEqual([]);
      expect((await h.app.queries.getCampaign(v.campaignId)).state).toBe('VALIDATED');
    });
  });

  describe('StartCampaignRun, PauseCampaign and CompleteCampaign', () => {
    test('start writes the run start; pause is final; complete ends the run', async () => {
      const r = await running(h.app, inTx, people);
      let view = await h.app.queries.getCampaign(r.campaignId);
      expect(view.state).toBe('RUNNING');
      expect(view.runs[0]?.started_at).not.toBeNull();
      const paused = await inTx((tx) =>
        h.app.commands.pauseCampaign(tx, {
          actor: staff(people.approver),
          campaignId: r.campaignId,
          expectedVersion: r.version,
          reason: REASON,
        }),
      );
      expect(paused.data.state).toBe('PAUSED');
      const completed = await inTx((tx) =>
        h.app.commands.completeCampaign(tx, {
          actor: staff(people.approver),
          campaignId: r.campaignId,
          expectedVersion: paused.data.version,
          reason: REASON,
        }),
      );
      expect(completed.data.state).toBe('COMPLETED');
      view = await h.app.queries.getCampaign(r.campaignId);
      expect(view.runs[0]?.ended_at).not.toBeNull();
      const actions = (await readAuditEvents(handle.db(), { actorId: people.approver })).map(
        (a) => a.action,
      );
      expect(actions).toEqual([
        'growth.campaign.approved',
        'growth.campaign.run_started',
        'growth.campaign.paused',
        'growth.campaign.completed',
      ]);
    });

    test('a draft cannot start: the transition is refused and nothing is written', async () => {
      const d = await draft(h.app, inTx, people.drafter);
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.startCampaignRun(tx, {
            actor: staff(people.approver),
            campaignId: d.campaignId,
            expectedVersion: d.version,
            reason: REASON,
          }),
        ),
      );
      expect(['GROWTH_PRECONDITION_NOT_MET', 'GROWTH_INVALID_STATE_TRANSITION']).toContain(
        error.code,
      );
      expect((await h.app.queries.getCampaign(d.campaignId)).state).toBe('DRAFT');
    });

    test('a reason is required of every staff mutation', async () => {
      const s = await scheduled(h.app, inTx, people);
      const error = await appRejection(
        inTx((tx) =>
          h.app.commands.startCampaignRun(tx, {
            actor: staff(people.approver),
            campaignId: s.campaignId,
            expectedVersion: s.version,
            reason: 'line one\nline two',
          }),
        ),
      );
      expect(error.details).toEqual({ fields: ['reason'] });
    });
  });

  test('UpdateLifecycleState is refused under the OD-W9-26 placeholder and writes nothing', async () => {
    const userId = randomUUID();
    const error = await appRejection(
      inTx((tx) =>
        h.app.commands.updateLifecycleState(tx, {
          actor: staff(people.drafter),
          userId,
          state: 'FIRST_COMPLETED_JOB',
        }),
      ),
    );
    expect(error.code).toBe('GROWTH_LIFECYCLE_RULE_UNDECIDED');
    expect(await countOf('lifecycle_states', 'user_id', userId)).toBe(0);
  });
});
