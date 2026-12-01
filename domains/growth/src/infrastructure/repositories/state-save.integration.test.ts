import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { Campaign, CampaignRun } from '../../domain/aggregates/model.js';
import {
  approveCampaign,
  pauseCampaign,
  startCampaignRun,
  validateCampaign,
} from '../../domain/state-machines/campaign-operations.js';
import {
  at,
  evaluationFacts,
  sendFacts,
} from '../../domain/state-machines/fixtures.test-support.js';
import {
  evaluateRecipient,
  requestSend,
} from '../../domain/state-machines/recipient-operations.js';
import { audienceRepository } from './audience-repository.js';
import { campaignRepository as campaigns } from './campaign-repository.js';
import { campaignRunRepository as runs } from './campaign-run-repository.js';
import {
  appRejection,
  createVersionedCampaign,
  deferred,
  rejection,
  useTestDatabase,
} from './growth.test-support.js';
import { recipientRepository as recipients } from './recipient-repository.js';

/**
 * FIX-GROW-003 decisions D-2 and D-7 against a real PostgreSQL: a state is saved only from a change
 * an operation minted, under the version (campaign) or the state (recipient) the operation read; a
 * hand-built or copied change is refused before any statement. A send request is saved only while
 * the campaign is RUNNING, and once a pause commits no send request commits after it.
 */
describe('FIX-GROW-003: states are saved only through the machines', () => {
  const { inTx, db } = useTestDatabase(testing, { beforeAll, afterAll });

  async function reload(tx: Transaction, id: string): Promise<Campaign> {
    const loaded = await campaigns.loadCampaign(tx, id);
    if (loaded === undefined) throw new Error('campaign missing');
    return loaded;
  }

  /** A campaign driven DRAFT -> VALIDATED -> SCHEDULED -> RUNNING through the operations. */
  async function runningCampaign(
    tx: Transaction,
  ): Promise<{ campaign: Campaign; run: CampaignRun }> {
    const { campaign, version, audience } = await createVersionedCampaign(tx);
    await campaigns.addVersionTrigger(tx, campaign.id, campaign.version, version.id, {
      triggerType: 'STAFF_SCHEDULED',
    });
    const contents = await campaigns.loadVersionContents(tx, version.id);
    if (contents === undefined) throw new Error('version missing');
    const segments = await audienceRepository.listSegments(tx, audience.id);
    let current = await reload(tx, campaign.id);
    current = await campaigns.saveCampaignState(
      tx,
      validateCampaign(current, contents, segments).change,
    );
    current = await campaigns.saveCampaignState(
      tx,
      approveCampaign(current, version, version.id, {
        campaignVersionId: version.id,
        draftedByUserIds: [randomUUID()],
        approvedByUserId: randomUUID(),
      }).change,
    );
    const { value: created } = await runs.createRun(tx, current.id, current.version, {
      campaignVersionId: version.id,
      scheduledFor: at,
    });
    current = await reload(tx, campaign.id);
    current = await campaigns.saveCampaignState(
      tx,
      startCampaignRun(current, created, version.id).change,
    );
    const started = await runs.recordRunStarted(tx, {
      id: created.id,
      version: created.version,
      at,
    });
    return { campaign: current, run: started };
  }

  async function eligibleRecipient(tx: Transaction, run: CampaignRun) {
    const { recipient } = await recipients.createRecipient(tx, {
      campaignRunId: run.id,
      recipientUserId: randomUUID(),
      propertyId: null,
    });
    return recipients.saveRecipientState(
      tx,
      evaluateRecipient(recipient, evaluationFacts()).change,
    );
  }

  test('a campaign moves through its operations and saves; a hand-built or copied change is refused', async () => {
    const { campaign } = await inTx((tx) => runningCampaign(tx));
    expect(campaign.state).toBe('RUNNING');
    const forged = await rejection(
      inTx((tx) =>
        campaigns.saveCampaignState(tx, {
          id: campaign.id,
          expectedState: 'RUNNING',
          state: 'COMPLETED',
          version: campaign.version,
        }),
      ),
    );
    expect(forged).toBeInstanceOf(TypeError);
    const minted = pauseCampaign(campaign, 'STAFF').change;
    expect(
      await rejection(inTx((tx) => campaigns.saveCampaignState(tx, { ...minted }))),
    ).toBeInstanceOf(TypeError);
    expect((await inTx((tx) => reload(tx, campaign.id))).state).toBe('RUNNING');
    expect((await inTx((tx) => campaigns.saveCampaignState(tx, minted))).state).toBe('PAUSED');
  });

  test('review m-2: a campaign save also compares the state read; a state moved around the version is a conflict', async () => {
    const { campaign } = await inTx((tx) => runningCampaign(tx));
    const decided = pauseCampaign(campaign, 'STAFF').change;
    // a writer that bypassed the machine moved the state without bumping the version
    await inTx((tx) =>
      tx.query("UPDATE growth.campaigns SET state = 'COMPLETED' WHERE id = $1", [campaign.id]),
    );
    const refused = await appRejection(inTx((tx) => campaigns.saveCampaignState(tx, decided)));
    expect(refused.code).toBe('GROWTH_WRITE_CONFLICT');
    const after = await inTx((tx) => reload(tx, campaign.id));
    expect(after).toMatchObject({ state: 'COMPLETED', version: campaign.version });
  });

  test('two campaign moves decided from the same read: the second is a VERSION_CONFLICT', async () => {
    const { campaign } = await inTx((tx) => runningCampaign(tx));
    const first = pauseCampaign(campaign, 'STAFF').change;
    const second = pauseCampaign(campaign, 'RUN_FAILED').change;
    await inTx((tx) => campaigns.saveCampaignState(tx, first));
    expect((await appRejection(inTx((tx) => campaigns.saveCampaignState(tx, second)))).code).toBe(
      'VERSION_CONFLICT',
    );
  });

  test('a recipient moves through its operations; a forged SEND_REQUESTED is refused', async () => {
    const { campaign, run } = await inTx((tx) => runningCampaign(tx));
    const eligible = await inTx((tx) => eligibleRecipient(tx, run));
    expect(eligible.state).toBe('ELIGIBLE');
    const forged = await rejection(
      inTx((tx) =>
        recipients.saveRecipientState(tx, {
          id: eligible.id,
          expectedState: 'ELIGIBLE',
          state: 'SEND_REQUESTED',
          reasonCode: null,
          consentCheckedAt: at,
        }),
      ),
    );
    expect(forged).toBeInstanceOf(TypeError);
    const requested = await inTx((tx) =>
      recipients.saveRecipientState(
        tx,
        requestSend(eligible, { campaign, run }, sendFacts(), at).change,
      ),
    );
    expect(requested.state).toBe('SEND_REQUESTED');
    expect(requested.consentCheckedAt).toEqual((sendFacts().contact as { readAt: Date }).readAt);
  });

  test('decision D-7: after a pause commits, a send request decided while RUNNING is refused', async () => {
    const { campaign, run } = await inTx((tx) => runningCampaign(tx));
    const eligible = await inTx((tx) => eligibleRecipient(tx, run));
    // decided from the RUNNING campaign the command read, then the pause commits
    const decided = requestSend(eligible, { campaign, run }, sendFacts(), at).change;
    await inTx((tx) => campaigns.saveCampaignState(tx, pauseCampaign(campaign, 'STAFF').change));
    const refused = await appRejection(inTx((tx) => recipients.saveRecipientState(tx, decided)));
    expect(refused.code).toBe('GROWTH_SEND_NOT_PERMITTED');
    expect(refused.details).toEqual({ reason: 'CAMPAIGN_NOT_RUNNING' });
    expect((await inTx((tx) => recipients.loadRecipient(tx, eligible.id)))?.state).toBe('ELIGIBLE');
  });

  test('decision D-7: a send request racing a pause in flight waits for it and is refused', async () => {
    const { campaign, run } = await inTx((tx) => runningCampaign(tx));
    const eligible = await inTx((tx) => eligibleRecipient(tx, run));
    const decided = requestSend(eligible, { campaign, run }, sendFacts(), at).change;
    const paused = deferred();
    const release = deferred();
    const pausing = db().transaction(async (tx) => {
      await campaigns.saveCampaignState(tx, pauseCampaign(campaign, 'RUN_FAILED').change);
      paused.resolve();
      await release.promise;
    });
    await paused.promise;
    const sending = db().transaction((tx) => recipients.saveRecipientState(tx, decided));
    // the send request is blocked on the campaign row while the pause is uncommitted
    const early = await Promise.race([
      sending.then(
        () => 'settled',
        () => 'settled',
      ),
      new Promise((resolve) =>
        setTimeout(() => {
          resolve('waiting');
        }, 300),
      ),
    ]);
    // released before asserting, so a failed assertion never leaves the first transaction open
    release.resolve();
    expect(early).toBe('waiting');
    await pausing;
    const refused = await appRejection(sending);
    expect(refused.code).toBe('GROWTH_SEND_NOT_PERMITTED');
    expect((await inTx((tx) => recipients.loadRecipient(tx, eligible.id)))?.state).toBe('ELIGIBLE');
  });

  test('decision D-7: a send request that holds the campaign first commits before the pause', async () => {
    const { campaign, run } = await inTx((tx) => runningCampaign(tx));
    const eligible = await inTx((tx) => eligibleRecipient(tx, run));
    const saved = deferred();
    const release = deferred();
    const sending = db().transaction(async (tx) => {
      await recipients.saveRecipientState(
        tx,
        requestSend(eligible, { campaign, run }, sendFacts(), at).change,
      );
      saved.resolve();
      await release.promise;
    });
    await saved.promise;
    const pausing = db().transaction((tx) =>
      campaigns.saveCampaignState(tx, pauseCampaign(campaign, 'STAFF').change),
    );
    const early = await Promise.race([
      pausing.then(
        () => 'settled',
        () => 'settled',
      ),
      new Promise((resolve) =>
        setTimeout(() => {
          resolve('waiting');
        }, 300),
      ),
    ]);
    // released before asserting, so a failed assertion never leaves the first transaction open
    release.resolve();
    expect(early).toBe('waiting');
    await sending;
    expect((await pausing).state).toBe('PAUSED');
    expect((await inTx((tx) => recipients.loadRecipient(tx, eligible.id)))?.state).toBe(
      'SEND_REQUESTED',
    );
  });
});
