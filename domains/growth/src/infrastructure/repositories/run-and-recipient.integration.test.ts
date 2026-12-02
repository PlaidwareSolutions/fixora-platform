import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { campaignRepository } from './campaign-repository.js';
import { campaignRunRepository as runs } from './campaign-run-repository.js';
import {
  appRejection,
  at,
  createRunContext,
  createVersionedCampaign,
  later,
  newId,
  refusal,
  useTestDatabase,
} from './growth.test-support.js';
import { testChange } from '../../domain/state-machines/minted.test-support.js';
import { recipientRepository as recipients } from './recipient-repository.js';

/**
 * AC-2 of FIX-GROW-001: the CampaignRun and CampaignRecipient aggregates against a real PostgreSQL
 * (decisions D-1, D-10, D-11, D-26; invariants 1 and 2; FD-14 statement 1). A run is created under
 * the campaign version; a recipient is a person by reference, once per run, saved by
 * compare-and-set on the state, with the suppression evidence and the consent-read instant held in
 * shape by the schema.
 */
describe('FIX-GROW-001: the run and recipient repositories', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });

  test('a run is created under the campaign version, which it bumps; a stale start writes nothing', async () => {
    const { campaign, version } = await inTx((tx) => createVersionedCampaign(tx));
    const created = await inTx((tx) =>
      runs.createRun(tx, campaign.id, campaign.version, {
        campaignVersionId: version.id,
        scheduledFor: at,
      }),
    );
    expect(created.campaignVersion).toBe(campaign.version + 1);
    expect(created.value).toMatchObject({
      campaignVersionId: version.id,
      version: 1,
      startedAt: null,
      endedAt: null,
    });
    const stale = await appRejection(
      inTx((tx) =>
        runs.createRun(tx, campaign.id, campaign.version, {
          campaignVersionId: version.id,
          scheduledFor: at,
        }),
      ),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(await inTx((tx) => runs.listRuns(tx, campaign.id))).toHaveLength(1);
  });

  test('a run start and a version edit read at one campaign version: exactly one commits', async () => {
    const { campaign, version } = await inTx((tx) => createVersionedCampaign(tx));
    const results = await Promise.allSettled([
      db().transaction((tx) =>
        runs.createRun(tx, campaign.id, campaign.version, {
          campaignVersionId: version.id,
          scheduledFor: at,
        }),
      ),
      db().transaction((tx) =>
        campaignRepository.addEligibilityRule(tx, campaign.id, campaign.version, version.id, {
          ruleCode: 'RACE',
        }),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('a start and an end are written once, the end after the start, each by compare-and-set', async () => {
    const { run } = await inTx((tx) => createRunContext(tx));
    const endFirst = await refusal(
      inTx((tx) => runs.recordRunEnded(tx, { id: run.id, version: 1, at: later(5) })),
    );
    expect(endFirst.constraint).toBe('campaign_runs_ended_check');
    const started = await inTx((tx) =>
      runs.recordRunStarted(tx, { id: run.id, version: 1, at: later(1) }),
    );
    expect(started).toMatchObject({ version: 2, startedAt: later(1) });
    const stale = await appRejection(
      inTx((tx) => runs.recordRunStarted(tx, { id: run.id, version: 1, at: later(2) })),
    );
    expect(stale.code).toBe('VERSION_CONFLICT');
    const twice = await refusal(
      inTx((tx) => runs.recordRunStarted(tx, { id: run.id, version: 2, at: later(2) })),
    );
    expect(twice).toEqual({
      code: 'GROWTH_WRITE_CONFLICT',
      constraint: 'campaign_runs_progress_fixed',
    });
    const backwards = await refusal(
      inTx((tx) => runs.recordRunEnded(tx, { id: run.id, version: 2, at: at })),
    );
    expect(backwards.constraint).toBe('campaign_runs_ended_check');
    const ended = await inTx((tx) =>
      runs.recordRunEnded(tx, { id: run.id, version: 2, at: later(30) }),
    );
    expect(ended).toMatchObject({ version: 3, endedAt: later(30) });
    for (const [sql, constraint] of [
      [
        'UPDATE growth.campaign_runs SET campaign_version_id = gen_random_uuid() WHERE id = $1',
        'campaign_runs_identity_fixed',
      ],
      ['DELETE FROM growth.campaign_runs WHERE id = $1', 'campaign_runs_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [run.id])))).constraint, sql).toBe(
        constraint,
      );
    }
    const missing = await appRejection(
      inTx((tx) => runs.recordRunStarted(tx, { id: newId(), version: 1, at })),
    );
    expect(missing.code).toBe('GROWTH_CAMPAIGN_RUN_NOT_FOUND');
  });

  test('a recipient is a person by reference, once per run: a second create returns the first', async () => {
    const { run } = await inTx((tx) => createRunContext(tx));
    const user = newId();
    const property = newId();
    const first = await inTx((tx) =>
      recipients.createRecipient(tx, {
        campaignRunId: run.id,
        recipientUserId: user,
        propertyId: property,
      }),
    );
    expect(first.created).toBe(true);
    expect(first.recipient).toMatchObject({
      state: 'CANDIDATE',
      recipientUserId: user,
      propertyId: property,
      reasonCode: null,
      consentCheckedAt: null,
    });
    const again = await inTx((tx) =>
      recipients.createRecipient(tx, {
        campaignRunId: run.id,
        recipientUserId: user,
        propertyId: null,
      }),
    );
    expect(again).toEqual({ recipient: first.recipient, created: false });
    expect(await inTx((tx) => recipients.findRecipient(tx, run.id, user))).toEqual(first.recipient);
    const raw = await refusal(
      inTx((tx) =>
        tx.query(
          'INSERT INTO growth.campaign_recipients (campaign_run_id, recipient_user_id) VALUES ($1, $2)',
          [run.id, user],
        ),
      ),
    );
    expect(raw.constraint).toBe('campaign_recipients_run_user_key');
  });

  test('a move is saved only from the state the caller read; refusals carry a reason and send requests the consent-read instant', async () => {
    const { run, campaign } = await inTx((tx) => createRunContext(tx));
    // FIX-GROW-003 D-7: a send request is saved only while the campaign is RUNNING
    await inTx((tx) =>
      campaignRepository.saveCampaignState(
        tx,
        testChange({
          id: campaign.id,
          expectedState: 'DRAFT',
          state: 'RUNNING',
          version: campaign.version,
        }),
      ),
    );
    const { recipient } = await inTx((tx) =>
      recipients.createRecipient(tx, {
        campaignRunId: run.id,
        recipientUserId: newId(),
        propertyId: null,
      }),
    );
    const eligible = await inTx((tx) =>
      recipients.saveRecipientState(
        tx,
        testChange({
          id: recipient.id,
          expectedState: 'CANDIDATE',
          state: 'ELIGIBLE',
          reasonCode: null,
          consentCheckedAt: null,
        }),
      ),
    );
    expect(eligible.state).toBe('ELIGIBLE');
    const stale = await appRejection(
      inTx((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: recipient.id,
            expectedState: 'CANDIDATE',
            state: 'SUPPRESSED',
            reasonCode: 'CONSENT_WITHDRAWN',
            consentCheckedAt: null,
          }),
        ),
      ),
    );
    expect(stale.code).toBe('GROWTH_WRITE_CONFLICT');
    // invariant 2 in storage: no send request without the instant of the live read
    const unchecked = await refusal(
      inTx((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: recipient.id,
            expectedState: 'ELIGIBLE',
            state: 'SEND_REQUESTED',
            reasonCode: null,
            consentCheckedAt: null,
          }),
        ),
      ),
    );
    expect(unchecked).toEqual({
      code: 'GROWTH_WRITE_REJECTED',
      constraint: 'campaign_recipients_consent_check',
    });
    const requested = await inTx((tx) =>
      recipients.saveRecipientState(
        tx,
        testChange({
          id: recipient.id,
          expectedState: 'ELIGIBLE',
          state: 'SEND_REQUESTED',
          reasonCode: null,
          consentCheckedAt: later(1),
        }),
      ),
    );
    expect(requested.consentCheckedAt).toEqual(later(1));
    // the instant is kept on later moves, never cleared
    const sent = await inTx((tx) =>
      recipients.saveRecipientState(
        tx,
        testChange({
          id: recipient.id,
          expectedState: 'SEND_REQUESTED',
          state: 'SENT',
          reasonCode: null,
          consentCheckedAt: null,
        }),
      ),
    );
    expect(sent.consentCheckedAt).toEqual(later(1));
    expect(
      await inTx((tx) => recipients.listRecipientsInState(tx, run.id, 'SENT', 10)),
    ).toHaveLength(1);
    // review m-2: once set, the instant is written once; a different instant is refused
    const rewritten = await refusal(
      inTx((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: recipient.id,
            expectedState: 'SENT',
            state: 'CONVERTED',
            reasonCode: null,
            consentCheckedAt: later(9),
          }),
        ),
      ),
    );
    expect(rewritten).toEqual({
      code: 'GROWTH_WRITE_CONFLICT',
      constraint: 'campaign_recipients_consent_fixed',
    });
    for (const sql of [
      'UPDATE growth.campaign_recipients SET consent_checked_at = now() WHERE id = $1',
      'UPDATE growth.campaign_recipients SET consent_checked_at = NULL WHERE id = $1',
    ]) {
      expect((await refusal(inTx((tx) => tx.query(sql, [recipient.id])))).constraint, sql).toBe(
        'campaign_recipients_consent_fixed',
      );
    }
    // the same instant again is no change
    const converted = await inTx((tx) =>
      recipients.saveRecipientState(
        tx,
        testChange({
          id: recipient.id,
          expectedState: 'SENT',
          state: 'CONVERTED',
          reasonCode: null,
          consentCheckedAt: later(1),
        }),
      ),
    );
    expect(converted).toMatchObject({ state: 'CONVERTED', consentCheckedAt: later(1) });
    // review m-3: a move to the state already held is refused before any statement
    await expect(
      inTx((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: recipient.id,
            expectedState: 'CONVERTED',
            state: 'CONVERTED',
            reasonCode: null,
            consentCheckedAt: null,
          }),
        ),
      ),
    ).rejects.toThrow(/^saveRecipientState: state must be a state other than expectedState/);
    // a refusal names its reason; nothing else does (the suppression evidence of D-11)
    for (const [sql, constraint] of [
      [
        "UPDATE growth.campaign_recipients SET state = 'SUPPRESSED' WHERE id = $1",
        'campaign_recipients_reason_check',
      ],
      [
        "UPDATE growth.campaign_recipients SET reason_code = 'NOISE' WHERE id = $1",
        'campaign_recipients_reason_check',
      ],
      [
        "UPDATE growth.campaign_recipients SET state = 'OPENED' WHERE id = $1",
        'campaign_recipients_state_check',
      ],
      [
        'UPDATE growth.campaign_recipients SET recipient_user_id = gen_random_uuid() WHERE id = $1',
        'campaign_recipients_identity_fixed',
      ],
      [
        'UPDATE growth.campaign_recipients SET property_id = gen_random_uuid() WHERE id = $1',
        'campaign_recipients_identity_fixed',
      ],
      ['DELETE FROM growth.campaign_recipients WHERE id = $1', 'campaign_recipients_no_delete'],
    ] as const) {
      expect((await refusal(inTx((tx) => tx.query(sql, [recipient.id])))).constraint, sql).toBe(
        constraint,
      );
    }
    const { recipient: other } = await inTx((tx) =>
      recipients.createRecipient(tx, {
        campaignRunId: run.id,
        recipientUserId: newId(),
        propertyId: null,
      }),
    );
    const suppressed = await inTx((tx) =>
      recipients.saveRecipientState(
        tx,
        testChange({
          id: other.id,
          expectedState: 'CANDIDATE',
          state: 'SUPPRESSED',
          reasonCode: 'CONSENT_UNCERTAIN',
          consentCheckedAt: later(2),
        }),
      ),
    );
    expect(suppressed).toMatchObject({ reasonCode: 'CONSENT_UNCERTAIN' });
    await expect(
      inTx((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: other.id,
            expectedState: 'SUPPRESSED',
            state: 'INELIGIBLE',
            reasonCode: null,
            consentCheckedAt: null,
          }),
        ),
      ),
    ).rejects.toThrow(/^saveRecipientState: reasonCode must be/);
    const missing = await appRejection(
      inTx((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: newId(),
            expectedState: 'CANDIDATE',
            state: 'ELIGIBLE',
            reasonCode: null,
            consentCheckedAt: null,
          }),
        ),
      ),
    );
    expect(missing.code).toBe('GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND');
  });

  test('review finding 4: a state page is read by keyset: every row once, in order, past the cursor; a malformed cursor is refused', async () => {
    // created in one transaction: one state-change instant, so the id orders them
    const { run, ids } = await inTx(async (tx) => {
      const { run: created } = await createRunContext(tx);
      const made: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        const { recipient } = await recipients.createRecipient(tx, {
          campaignRunId: created.id,
          recipientUserId: newId(),
          propertyId: null,
        });
        made.push(recipient.id);
      }
      return { run: created, ids: made };
    });
    const seen: string[] = [];
    let after: { stateChangedAt: Date; id: string } | undefined;
    for (let page = 0; page < 5; page += 1) {
      const cursor = after;
      const rows = await inTx((tx) =>
        recipients.listRecipientsInState(tx, run.id, 'CANDIDATE', 2, cursor),
      );
      seen.push(...rows.map((r) => r.id));
      const last = rows.at(-1);
      if (last === undefined) break;
      after = { stateChangedAt: last.stateChangedAt, id: last.id };
    }
    expect(seen).toEqual([...ids].sort());
    await expect(
      inTx((tx) =>
        recipients.listRecipientsInState(tx, run.id, 'CANDIDATE', 2, {
          stateChangedAt: new Date(Number.NaN),
          id: newId(),
        }),
      ),
    ).rejects.toThrow(TypeError);
    // the campaigns by the same keyset: the cursor's own campaign is not read again
    const first = await inTx((tx) => campaignRepository.listCampaignsInState(tx, 'DRAFT', 1));
    const head = first[0];
    if (head === undefined) throw new Error('no draft campaign');
    const next = await inTx((tx) =>
      campaignRepository.listCampaignsInState(tx, 'DRAFT', 500, {
        stateChangedAt: head.stateChangedAt,
        id: head.id,
      }),
    );
    expect(next.map((c) => c.id)).not.toContain(head.id);
  });

  test('two moves racing from one state: exactly one wins', async () => {
    const { run } = await inTx((tx) => createRunContext(tx));
    const { recipient } = await inTx((tx) =>
      recipients.createRecipient(tx, {
        campaignRunId: run.id,
        recipientUserId: newId(),
        propertyId: null,
      }),
    );
    const results = await Promise.allSettled([
      db().transaction((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: recipient.id,
            expectedState: 'CANDIDATE',
            state: 'ELIGIBLE',
            reasonCode: null,
            consentCheckedAt: null,
          }),
        ),
      ),
      db().transaction((tx) =>
        recipients.saveRecipientState(
          tx,
          testChange({
            id: recipient.id,
            expectedState: 'CANDIDATE',
            state: 'SUPPRESSED',
            reasonCode: 'CONSENT_UNCERTAIN',
            consentCheckedAt: null,
          }),
        ),
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});
