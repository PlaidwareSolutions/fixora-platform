import { randomUUID } from 'node:crypto';

import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  approveCampaign,
  cancelCampaign,
  completeCampaign,
  pauseCampaign,
  startCampaignRun,
  validateCampaign,
} from './campaign-operations.js';
import { isMintedChange } from './changes.js';
import { CAMPAIGN_TRANSITIONS } from './transitions.js';
import {
  APPROVER,
  AUDIENCE,
  DRAFTER,
  SECOND_DRAFTER,
  SEGMENTS,
  VERSION,
  approval,
  campaign,
  campaignVersion,
  contents,
  run,
  segment,
} from './fixtures.test-support.js';

/**
 * The evidence of every campaign edge (FIX-GROW-003 plan section 3, decisions D-3 to D-6, D-11 to
 * D-13). The table refusals are in `machines.test.ts`; these are the refusals of a legal pair whose
 * evidence is missing or forbidden, each with its stable code.
 */

function refusal(run: () => unknown): { code: string; details: unknown } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return { code: (error as AppError).code, details: (error as AppError).details };
  }
  throw new Error('expected a refusal');
}

describe('validateCampaign: DRAFT -> VALIDATED', () => {
  test('a seasonal reminder with an audience, a staff trigger and allowed segments validates', () => {
    const moved = validateCampaign(campaign('DRAFT'), contents(), SEGMENTS);
    expect(moved.change).toEqual({
      id: campaign('DRAFT').id,
      expectedState: 'DRAFT',
      state: 'VALIDATED',
      version: 3,
    });
    expect(isMintedChange(moved.change)).toBe(true);
    expect(Object.isFrozen(moved.change)).toBe(true);
    expect(moved.transition).toMatchObject({
      aggregate: 'Campaign',
      operation: 'validateCampaign',
      versionRead: 3,
      from: 'DRAFT',
      to: 'VALIDATED',
      campaignVersionId: VERSION,
    });
  });

  test('OD-W9-04 (i): any other campaign type is GROWTH_CAMPAIGN_TYPE_UNDECIDED', () => {
    for (const campaignType of ['CAPACITY_OPPORTUNITY', 'WINBACK', 'POST_JOB', '']) {
      const c = campaign('DRAFT', {
        campaignType: campaignType as 'SEASONAL_MAINTENANCE_REMINDER',
      });
      expect(refusal(() => validateCampaign(c, contents(), SEGMENTS)).code).toBe(
        'GROWTH_CAMPAIGN_TYPE_UNDECIDED',
      );
    }
  });

  test('a version without an audience, a trigger or a segment is a precondition refusal', () => {
    expect(
      refusal(() =>
        validateCampaign(campaign('DRAFT'), contents({ audienceDefinitionId: null }), SEGMENTS),
      ),
    ).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'AUDIENCE_MISSING' },
    });
    expect(
      refusal(() => validateCampaign(campaign('DRAFT'), contents({ trigger: null }), SEGMENTS)),
    ).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'TRIGGER_MISSING' },
    });
    expect(refusal(() => validateCampaign(campaign('DRAFT'), contents(), []))).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'SEGMENTS_MISSING' },
    });
  });

  test('OD-W9-07: an attribute outside the allowlist is GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED', () => {
    for (const attribute of [
      'DIAGNOSIS_OUTCOME',
      'HOUSEHOLD_ROLE',
      'ZIP_CODE',
      'open_service_region',
    ]) {
      expect(
        refusal(() =>
          validateCampaign(campaign('DRAFT'), contents(), [...SEGMENTS, segment(attribute)]),
        ).code,
      ).toBe('GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED');
    }
  });

  test('OD-W9-07 and OD-W9-22: equipment type and past service are GROWTH_SEGMENT_ATTRIBUTE_GATED until counsel answers', () => {
    for (const attribute of ['EQUIPMENT_TYPE', 'PAST_SERVICE']) {
      expect(
        refusal(() =>
          validateCampaign(campaign('DRAFT'), contents(), [...SEGMENTS, segment(attribute)]),
        ),
      ).toEqual({
        code: 'GROWTH_SEGMENT_ATTRIBUTE_GATED',
        details: { reason: 'AWAITING_COUNSEL' },
      });
    }
    for (const attribute of [
      'OPEN_SERVICE_REGION',
      'MARKETING_CONSENT',
      'COMMUNICATION_PREFERENCE',
    ]) {
      expect(
        validateCampaign(campaign('DRAFT'), contents(), [segment(attribute)]).change.state,
      ).toBe('VALIDATED');
    }
  });

  test('invariant 6: a capacity-driven trigger is refused while economics rules are undecided', () => {
    const trigger = {
      id: randomUUID(),
      campaignVersionId: VERSION,
      triggerType: 'CAPACITY_DEMAND_SCAN' as 'STAFF_SCHEDULED',
      createdAt: new Date(),
    };
    expect(
      refusal(() => validateCampaign(campaign('DRAFT'), contents({ trigger }), SEGMENTS)),
    ).toEqual({
      code: 'GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED',
      details: { reason: 'ECONOMICS_RULES_UNDECIDED' },
    });
  });

  test('the version and the segments must be the campaign’s own (caller errors)', () => {
    const other = { ...contents(), version: { ...contents().version, campaignId: randomUUID() } };
    expect(() => validateCampaign(campaign('DRAFT'), other, SEGMENTS)).toThrow(TypeError);
    const foreign = { ...segment('OPEN_SERVICE_REGION'), audienceDefinitionId: randomUUID() };
    expect(() => validateCampaign(campaign('DRAFT'), contents(), [foreign])).toThrow(TypeError);
    expect(AUDIENCE).not.toBe(foreign.audienceDefinitionId);
  });
});

describe('approveCampaign: the approval step, VALIDATED -> SCHEDULED (OD-W9-06)', () => {
  test('a second person approves; the record carries the approver and the version', () => {
    const moved = approveCampaign(campaign('VALIDATED'), campaignVersion(), VERSION, approval());
    expect(moved.change.state).toBe('SCHEDULED');
    expect(moved.transition).toMatchObject({
      operation: 'approveCampaign',
      campaignVersionId: VERSION,
      approvedByUserId: APPROVER,
    });
  });

  test('an approver who drafted any part of the version is GROWTH_APPROVER_IS_DRAFTER', () => {
    for (const approvedByUserId of [DRAFTER, SECOND_DRAFTER]) {
      expect(
        refusal(() =>
          approveCampaign(
            campaign('VALIDATED'),
            campaignVersion(),
            VERSION,
            approval({ approvedByUserId }),
          ),
        ).code,
      ).toBe('GROWTH_APPROVER_IS_DRAFTER');
    }
    // a sole drafter approving their own version: refused in every environment
    expect(
      refusal(() =>
        approveCampaign(
          campaign('VALIDATED'),
          campaignVersion(),
          VERSION,
          approval({ draftedByUserIds: [APPROVER], approvedByUserId: APPROVER }),
        ),
      ).code,
    ).toBe('GROWTH_APPROVER_IS_DRAFTER');
  });

  test('an approval without drafters, or with a malformed approver, is the caller’s error', () => {
    expect(() =>
      approveCampaign(
        campaign('VALIDATED'),
        campaignVersion(),
        VERSION,
        approval({ draftedByUserIds: [] }),
      ),
    ).toThrow(TypeError);
    expect(() =>
      approveCampaign(
        campaign('VALIDATED'),
        campaignVersion(),
        VERSION,
        approval({ approvedByUserId: 'someone' }),
      ),
    ).toThrow(TypeError);
  });
});

describe('review M-1: the approval is tied to the validated version of this campaign', () => {
  test('a version of another campaign is VERSION_NOT_OF_CAMPAIGN', () => {
    expect(
      refusal(() =>
        approveCampaign(
          campaign('VALIDATED'),
          campaignVersion({ campaignId: randomUUID() }),
          VERSION,
          approval(),
        ),
      ),
    ).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'VERSION_NOT_OF_CAMPAIGN' },
    });
  });

  test('a version other than the validated one is VERSION_NOT_VALIDATED', () => {
    const other = randomUUID();
    expect(
      refusal(() =>
        approveCampaign(
          campaign('VALIDATED'),
          campaignVersion({ id: other }),
          VERSION,
          approval({ campaignVersionId: other }),
        ),
      ),
    ).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'VERSION_NOT_VALIDATED' },
    });
  });

  test('an approval naming a version other than the loaded one is the caller’s error', () => {
    expect(() =>
      approveCampaign(
        campaign('VALIDATED'),
        campaignVersion(),
        VERSION,
        approval({ campaignVersionId: randomUUID() }),
      ),
    ).toThrow(TypeError);
  });

  test('a run of another campaign is RUN_NOT_OF_CAMPAIGN', () => {
    expect(
      refusal(() =>
        startCampaignRun(
          campaign('SCHEDULED'),
          run('fresh', { campaignId: randomUUID() }),
          VERSION,
        ),
      ),
    ).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'RUN_NOT_OF_CAMPAIGN' },
    });
  });
});

describe('the run the campaign state carries (G-GROW-001-3; decision D-6)', () => {
  test('startCampaignRun: the approved version, a run not yet started', () => {
    const moved = startCampaignRun(campaign('SCHEDULED'), run('fresh'), VERSION);
    expect(moved.change.state).toBe('RUNNING');
    expect(moved.transition.campaignRunId).toBe(run().id);
    expect(
      refusal(() => startCampaignRun(campaign('SCHEDULED'), run('fresh'), randomUUID())),
    ).toEqual({
      code: 'GROWTH_PRECONDITION_NOT_MET',
      details: { precondition: 'RUN_VERSION_NOT_APPROVED' },
    });
    for (const kind of ['open', 'ended'] as const) {
      expect(refusal(() => startCampaignRun(campaign('SCHEDULED'), run(kind), VERSION))).toEqual({
        code: 'GROWTH_PRECONDITION_NOT_MET',
        details: { precondition: 'RUN_ALREADY_STARTED' },
      });
    }
  });

  test('pauseCampaign: by staff or because the run failed (OD-W9-24); nothing else', () => {
    expect(pauseCampaign(campaign('RUNNING'), 'RUN_FAILED').transition.pauseCause).toBe(
      'RUN_FAILED',
    );
    expect(pauseCampaign(campaign('RUNNING'), 'STAFF').change.state).toBe('PAUSED');
    expect(() => pauseCampaign(campaign('RUNNING'), 'AUTOMATION' as 'STAFF')).toThrow(TypeError);
  });

  test('completeCampaign needs the open run; a pause is final (review M-2: no resume)', () => {
    expect(completeCampaign(campaign('RUNNING'), run('open')).change.state).toBe('COMPLETED');
    expect(completeCampaign(campaign('PAUSED'), run('open')).change.state).toBe('COMPLETED');
    expect(CAMPAIGN_TRANSITIONS.filter((t) => t.from === 'PAUSED').map((t) => t.to)).toEqual([
      'COMPLETED',
    ]);
    for (const kind of ['fresh', 'ended'] as const) {
      expect(refusal(() => completeCampaign(campaign('RUNNING'), run(kind)))).toEqual({
        code: 'GROWTH_PRECONDITION_NOT_MET',
        details: { precondition: 'RUN_NOT_OPEN' },
      });
    }
  });

  test('cancelCampaign: a scheduled campaign that never ran', () => {
    expect(cancelCampaign(campaign('SCHEDULED')).change.state).toBe('CANCELLED');
  });

  test('a change is saved under the version the operation read', () => {
    const moved = pauseCampaign(campaign('RUNNING', { version: 11 }), 'STAFF');
    expect(moved.change.version).toBe(11);
    expect(moved.transition.versionRead).toBe(11);
  });
});
