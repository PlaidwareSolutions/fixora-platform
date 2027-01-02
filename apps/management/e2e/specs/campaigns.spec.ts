import { type Locator, type Page, expect } from '@playwright/test';

import {
  ADMIN_B,
  CAMPAIGNS_ME,
  CAMPAIGNS_READER_ME,
  CampaignsStub,
  NO_CAMPAIGNS_ME,
  RUN_COUNTS,
  SEEDED_AUDIENCE,
  SEEDED_CAMPAIGN,
  campaignsMe,
} from '../campaigns-stub';
import {
  type MeAnswer,
  type Stubs,
  axe,
  expectConsoleErrors,
  expectPickerFocus,
  signInWithEmailCode,
  signOut,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';
import { ME_ID } from '../geography-stub';
import { comesBack } from '../place-checks';

/**
 * The campaign screens in a real browser (FIX-MGMT-010): the campaigns and audiences the server
 * lists, a page at a time, and the empty state (AC-1); a campaign taken from a draft to a completed
 * run, with a second person approving (AC-2); the approval never offered to the drafter and the
 * server's refusal shown when it is forced (AC-3); no gated attribute, no other type and no person
 * (AC-4); a campaign that moved, offline and a stale read (AC-5); axe throughout (AC-6); the
 * power-action refusal answered with the sign-in in place; the gates. The API is a stateful,
 * real-shaped stub that checks the bearer, the `Idempotency-Key` and the closed body fields and
 * applies the server's rules; each test asserts what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const BASE = '/api/v1/manage/growth';
const LIST = '/manage/campaigns';
const DETAIL = `${LIST}/${SEEDED_CAMPAIGN}`;
const READ_LIST = 'Refresh the campaigns';
const READ_ONE = 'Refresh the campaign';

async function enter(
  page: Page,
  campaigns: CampaignsStub,
  path: string = LIST,
  me: MeAnswer = CAMPAIGNS_ME,
): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = campaigns.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  return stubs;
}

/** The screen's read has answered. */
const settled = (page: Page, button: string): Promise<void> =>
  expect(page.getByRole('button', { name: button })).toBeEnabled();

const listReady = async (page: Page): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'Campaigns' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Audiences' })).toBeVisible();
  await settled(page, READ_LIST);
  await openAll(page);
};

const oneReady = async (page: Page, name: string, state: string): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByTestId('state')).toHaveAttribute('data-state', state);
  await settled(page, READ_ONE);
  await openAll(page);
};

/**
 * Signs out and in again as another staff member (the stub's actor and the server's list). No read
 * is in flight when the cookies are cleared: a read still running then would reach the stub with no
 * credential, which is the test's doing, not the screen's.
 */
async function switchPerson(
  page: Page,
  campaigns: CampaignsStub,
  stubs: Stubs,
  userId: string,
  path: string,
  button: string,
): Promise<void> {
  await settled(page, button);
  campaigns.actor = userId;
  stubs.me = campaignsMe(userId);
  await signOut(page);
  await page.goto(path);
  await signInWithEmailCode(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const trigger = (page: Page, id: string): Locator =>
  panel(page, id).getByRole('button', { name: 'Review and confirm' });

async function review(page: Page, id: string, reason: string): Promise<Locator> {
  await openPanel(page, id);
  await page.locator(`#${id}-reason`).fill(reason);
  await trigger(page, id).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

const press = (page: Page, id: string) =>
  panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();

async function confirm(page: Page, id: string, outcome: string | RegExp): Promise<void> {
  await press(page, id);
  await expect(page.getByTestId('outcome')).toContainText(outcome);
}

const controls = (page: Page): Promise<string[]> =>
  page
    .locator('main input, main select, main textarea')
    .evaluateAll((els) => els.map((el) => el.id));

/** A day well in the future, as the date field takes it. */
const FUTURE_DATE = `${String(new Date().getUTCFullYear() + 1)}-03-01`;
/** The same day at 09:30 of the computer (US Central), as a page writes it. */
const FUTURE_TEXT = `Mar 1, ${String(new Date().getUTCFullYear() + 1)}, 9:30 AM CST`;

/** A seeded draft with a version naming the seeded audience, validated by `ME_ID`. */
async function validated(page: Page, campaigns: CampaignsStub): Promise<void> {
  await oneReady(page, 'Autumn heating check', 'DRAFT');
  await review(page, 'add-version', 'First version');
  await confirm(page, 'add-version', 'The version was added');
  await expect(page.getByTestId('versions').locator('tbody tr')).toHaveCount(1);
  await settled(page, READ_ONE);
  await review(page, 'validate', 'Checked the audience');
  await confirm(page, 'validate', 'The version was validated');
  await oneReady(page, 'Autumn heating check', 'VALIDATED');
  expect(campaigns.campaign(SEEDED_CAMPAIGN)?.state).toBe('VALIDATED');
}

test.describe('the campaign screens (FIX-MGMT-010)', () => {
  test('lists the campaigns and the audiences the server reports; no type, gated attribute, offer or person control exists (AC-1, AC-4); axe', async ({
    page,
  }) => {
    const campaigns = CampaignsStub.seeded();
    await enter(page, campaigns);
    await listReady(page);
    const row = page.getByTestId('campaigns').locator('tbody tr');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Autumn heating check');
    await expect(row).toContainText('Seasonal maintenance reminder');
    await expect(row).toContainText('Draft');
    await expect(row.getByRole('link')).toHaveAttribute('href', DETAIL);
    const audience = page.getByTestId('audiences').locator('tbody tr');
    await expect(audience).toContainText('Consenting households');
    await expect(audience).toContainText('Has given marketing consent');
    await expect(audience).toHaveAttribute('data-in-use', 'no');
    await expect(page.getByTestId('governed')).toContainText('it carries no offer and no discount');
    await expect(page.getByTestId('marketing-off')).toContainText(
      'Nothing promotional is delivered to anyone until counsel answers and the owner switches marketing on',
    );

    // AC-4: every control of the screen, by id
    expect(await controls(page)).toEqual([
      'create-campaign-name',
      'create-campaign-reason',
      'add-criterion-target',
      'add-criterion-name',
      'add-criterion-attribute',
      'add-criterion-value',
      'add-criterion-reason',
    ]);
    // the type is stated, not chosen; the gated attributes are named, not offered
    await expect(page.getByTestId('create-campaign-type')).toContainText(
      'Kind: Seasonal maintenance reminder. It is the only kind the founder has decided',
    );
    expect(
      await page
        .locator('#add-criterion-attribute option')
        .evaluateAll((els) => els.map((el) => (el as HTMLOptionElement).value)),
    ).toEqual(['OPEN_SERVICE_REGION', 'MARKETING_CONSENT', 'COMMUNICATION_PREFERENCE']);
    await expect(page.getByTestId('add-criterion-gated')).toHaveText(
      'Equipment type and Past service are on the founder’s list but wait for legal advice, so they are not offered.',
    );
    for (const label of await page.locator('main label').allTextContents()) {
      expect(label).not.toMatch(/offer|discount|email|phone|address|recipient|person|kind|type/i);
    }
    await axe(page);
    expect(campaigns.commands()).toEqual([]);
    // no per-person read exists on these screens
    expect(campaigns.requests.map((r) => r.path).sort()).toEqual([
      `${BASE}/audiences`,
      `${BASE}/campaigns`,
    ]);
    expect(campaigns.violations).toEqual([]);
  });

  test('with nothing yet both lists say so; older campaigns are read a page at a time, and a new read starts the list again (AC-1); axe', async ({
    page,
  }) => {
    const empty = new CampaignsStub();
    const stubs = await enter(page, empty);
    await listReady(page);
    await expect(page.getByTestId('no-campaigns')).toHaveText('No campaign exists yet.');
    await expect(page.getByTestId('no-audiences')).toHaveText('No audience exists yet.');
    await expect(page.getByRole('button', { name: 'Show older campaigns' })).toHaveCount(0);
    await axe(page);
    expect(empty.violations).toEqual([]);

    const paged = CampaignsStub.seeded();
    paged.addDrafts(4);
    paged.pageSize = 2;
    paged.audiencesCut = true;
    stubs.handler = paged.handler;
    await page.goto(LIST);
    await listReady(page);
    const names = page.getByTestId('campaigns').locator('tbody th');
    await expect(names).toHaveText(['Reminder 4', 'Reminder 3']);
    await expect(page.getByTestId('audiences-more')).toContainText('Only the 50 newest audiences');
    const older = page.getByRole('button', { name: 'Show older campaigns' });
    await older.click();
    await expect(names).toHaveText(['Reminder 4', 'Reminder 3', 'Reminder 2', 'Reminder 1']);
    await expect(page.getByTestId('older-shown')).toContainText('until the list is read again');
    await older.click();
    await expect(names).toHaveText([
      'Reminder 4',
      'Reminder 3',
      'Reminder 2',
      'Reminder 1',
      'Autumn heating check',
    ]);
    await expect(older).toHaveCount(0);
    const asked = paged.requests.filter((r) => r.path === `${BASE}/campaigns`);
    expect(asked).toHaveLength(3);
    // a new read of the first page starts the list again
    await page.getByRole('button', { name: READ_LIST }).click();
    await expect(names).toHaveText(['Reminder 4', 'Reminder 3']);
    await axe(page);
    expect(paged.violations).toEqual([]);
  });

  test('a campaign goes from a draft to a completed run, drafted by one administrator and approved by another (AC-2, AC-3)', async ({
    page,
  }) => {
    const campaigns = new CampaignsStub();
    const stubs = await enter(page, campaigns);
    await listReady(page);

    // an audience: a new one with one criterion, then a second criterion on it
    const criterion = 'add-criterion';
    await page.locator(`#${criterion}-name`).fill('Open region households');
    await page.locator(`#${criterion}-attribute`).selectOption('COMMUNICATION_PREFERENCE');
    await page.locator(`#${criterion}-reason`).fill('In-app reminders only');
    // free text is never a value
    await page.locator(`#${criterion}-value`).fill('Jane Doe');
    await expect(page.locator(`#${criterion}-value-problem`)).toContainText('No free text');
    await expect(trigger(page, criterion)).toBeDisabled();
    await page.locator(`#${criterion}-value`).fill('IN_APP');
    await trigger(page, criterion).click();
    await expect(page.getByTestId(`${criterion}-stated`)).toContainText(
      'This adds the criterion Accepts this channel: IN_APP to a new audience named Open region households',
    );
    await confirm(page, criterion, 'The criterion was added');
    expect(campaigns.commands()[0]?.path).toBe(`${BASE}/segments`);
    expect(campaigns.commands()[0]?.body).toEqual({
      audience_display_name: 'Open region households',
      attribute: 'COMMUNICATION_PREFERENCE',
      attribute_value: 'IN_APP',
      reason: 'In-app reminders only',
    });
    const audienceId = campaigns.audiences[0]?.id ?? '';
    await expect(page.locator(`#${criterion}-target option`)).toHaveCount(2);
    await settled(page, READ_LIST);
    await page.locator(`#${criterion}-target`).selectOption(audienceId);
    await expect(page.locator(`#${criterion}-name`)).toHaveCount(0);
    await page.locator(`#${criterion}-attribute`).selectOption('MARKETING_CONSENT');
    await expect(page.locator(`#${criterion}-value`)).toHaveCount(0);
    await expect(page.getByTestId(`${criterion}-no-value`)).toContainText('No value');
    await review(page, criterion, 'Consent is required');
    await confirm(page, criterion, 'It is now part of Open region households');
    expect(campaigns.commands()[1]?.body).toEqual({
      audience_definition_id: audienceId,
      attribute: 'MARKETING_CONSENT',
      reason: 'Consent is required',
    });
    await expect(page.getByTestId('audiences').locator('tbody tr li')).toHaveText([
      'Accepts this channel: IN_APP',
      'Has given marketing consent',
    ]);
    await settled(page, READ_LIST);

    // the draft
    const create = 'create-campaign';
    await page.locator(`#${create}-name`).fill('Spring roof check');
    const made = await review(page, create, 'The spring reminder');
    await expect(made).toContainText('A draft sends nothing and reaches nobody');
    await expect(page.getByTestId(`${create}-facts`)).not.toContainText(
      'sign-in from the last 15 minutes',
    );
    await axe(page);
    await confirm(page, create, 'The campaign was created');
    expect(campaigns.commands()[2]?.body).toEqual({
      campaign_type: 'SEASONAL_MAINTENANCE_REMINDER',
      display_name: 'Spring roof check',
      reason: 'The spring reminder',
    });
    const id = campaigns.byName('Spring roof check')?.id ?? '';
    const path = `${LIST}/${id}`;
    await settled(page, READ_LIST);
    await page.getByTestId('created-campaign').click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await oneReady(page, 'Spring roof check', 'DRAFT');
    await expect(page.getByTestId('created-by')).toContainText('by you');
    await expect(page.getByTestId('no-versions')).toBeVisible();
    await expect(page.getByTestId('no-runs')).toBeVisible();
    // a draft with no version is not validated
    await expect(panel(page, 'validate')).toHaveCount(0);

    // a version naming the audience
    const version = await review(page, 'add-version', 'First version');
    await expect(version).toContainText('From then on that audience takes no more criteria');
    await expect(page.getByTestId('add-version-stated')).toContainText(
      'This adds version 1 to Spring roof check, naming the audience Open region households',
    );
    await confirm(page, 'add-version', 'The version was added');
    expect(campaigns.commands()[3]?.path).toBe(`${BASE}/campaigns/${id}/versions`);
    expect(campaigns.commands()[3]?.body).toEqual({
      audience_definition_id: audienceId,
      expected_version: 1,
      reason: 'First version',
    });
    const versionId = campaigns.campaign(id)?.versions[0]?.id ?? '';
    await expect(page.getByTestId('versions').locator('tbody tr')).toContainText(
      'Accepts this channel: IN_APP; Has given marketing consent',
    );
    await settled(page, READ_ONE);

    // validate: it proposes the version to a second person
    const valid = await review(page, 'validate', 'Audience checked');
    await expect(valid).toContainText('This validates version 1 of Spring roof check');
    await expect(valid).toContainText('a validated campaign does not return to draft');
    await confirm(page, 'validate', 'The version was validated');
    expect(campaigns.commands()[4]?.path).toBe(`${BASE}/campaigns/${id}/validation`);
    expect(campaigns.commands()[4]?.body).toEqual({
      campaign_version_id: versionId,
      expected_version: 2,
      reason: 'Audience checked',
    });
    await oneReady(page, 'Spring roof check', 'VALIDATED');
    await expect(page.getByTestId('no-way-back')).toBeVisible();
    // AC-3: the drafter is not offered the approval
    await expect(page.getByTestId('approve-not-offered')).toContainText(
      'You created or validated this campaign, so you may not approve it',
    );
    await expect(panel(page, 'approve')).toHaveCount(0);
    await expect(panel(page, 'add-version')).toHaveCount(0);
    await axe(page);

    // another administrator approves and schedules
    await switchPerson(page, campaigns, stubs, ADMIN_B, path, READ_ONE);
    await oneReady(page, 'Spring roof check', 'VALIDATED');
    await expect(page.getByTestId('validated-by')).toContainText(`account ${ME_ID.slice(0, 8)}`);
    await page.locator('#approve-reason').fill('Read the audience, agreed');
    await expectPickerFocus(page.locator('#approve-date'));
    await expectPickerFocus(page.locator('#approve-time'));
    // a run in the past is not sent
    await page.locator('#approve-date').fill('2020-01-01');
    await page.locator('#approve-time').fill('09:30');
    await expect(page.locator('#approve-date-problem')).toHaveText(
      'The run must be in the future.',
    );
    await expect(trigger(page, 'approve')).toBeDisabled();
    await page.locator('#approve-date').fill(FUTURE_DATE);
    await trigger(page, 'approve').click();
    const approve = page.getByTestId('approve-statement');
    await expect(approve).toContainText(
      `This approves version 1 of Spring roof check, with you as the second person, and schedules its run for ${FUTURE_TEXT}.`,
    );
    await expect(approve).toContainText('A scheduled campaign cannot be cancelled here');
    await expect(page.getByTestId('approve-facts')).toContainText(
      'sign-in from the last 15 minutes',
    );
    await axe(page);
    await confirm(page, 'approve', 'The campaign was approved and scheduled');
    expect(campaigns.commands()[5]?.path).toBe(`${BASE}/campaigns/${id}/schedule`);
    expect(campaigns.commands()[5]?.body).toEqual({
      campaign_version_id: versionId,
      scheduled_for: `${FUTURE_DATE}T15:30:00.000Z`,
      expected_version: 3,
      reason: 'Read the audience, agreed',
    });
    await oneReady(page, 'Spring roof check', 'SCHEDULED');
    await expect(page.getByTestId('approved-by')).toContainText('by you');
    await expect(page.getByTestId('no-cancel')).toBeVisible();
    await expect(page.getByTestId('run')).toContainText(FUTURE_TEXT);

    // start, pause, complete
    const start = await review(page, 'start', 'Scheduled time reached');
    await expect(start).toContainText(
      'a send is requested only for a person who passes the consent',
    );
    await expect(start).toContainText('Nothing promotional is delivered to anyone until');
    await expect(start).toContainText(
      `the approver scheduled it for ${FUTURE_TEXT}, and the server does not hold a run until then`,
    );
    await expect(page.getByTestId('start-facts')).toContainText('sign-in from the last 15 minutes');
    await confirm(page, 'start', 'The run was started');
    expect(campaigns.commands()[6]?.path).toBe(`${BASE}/campaigns/${id}/run`);
    expect(campaigns.commands()[6]?.body).toEqual({
      expected_version: 4,
      reason: 'Scheduled time reached',
    });
    await oneReady(page, 'Spring roof check', 'RUNNING');
    const counts = page.getByTestId('run-counts');
    await expect(counts.locator('[data-recipient-state="SENT"] td')).toHaveText(
      String(RUN_COUNTS.SENT),
    );
    await expect(counts.locator('[data-recipient-state="SUPPRESSED"] td')).toHaveText(
      String(RUN_COUNTS.SUPPRESSED),
    );
    await expect(counts.locator('[data-recipient-state="FAILED"] td')).toHaveText('0');
    await expect(panel(page, 'complete')).toBeVisible();
    await axe(page);

    const pause = await review(page, 'pause', 'Wrong season wording');
    await expect(pause).toContainText('A paused campaign cannot be resumed here');
    await expect(page.getByTestId('pause-facts')).not.toContainText(
      'sign-in from the last 15 minutes',
    );
    await confirm(page, 'pause', 'The campaign was paused');
    expect(campaigns.commands()[7]?.path).toBe(`${BASE}/campaigns/${id}/pause`);
    await oneReady(page, 'Spring roof check', 'PAUSED');
    await expect(panel(page, 'pause')).toHaveCount(0);

    const complete = await review(page, 'complete', 'Season over');
    await expect(complete).toContainText('It is final');
    await confirm(page, 'complete', 'The campaign was completed');
    expect(campaigns.commands()[8]?.path).toBe(`${BASE}/campaigns/${id}/completion`);
    expect(campaigns.commands()[8]?.body).toEqual({ expected_version: 6, reason: 'Season over' });
    await oneReady(page, 'Spring roof check', 'COMPLETED');
    await expect(page.getByTestId('finished')).toBeVisible();
    await expect(page.locator('[data-action]')).toHaveCount(0);
    expect(campaigns.campaign(id)?.runs[0]?.ended_at).not.toBeNull();
    await axe(page);

    // the audience is now named by a version: it takes no more criteria and is not offered
    await page.getByRole('link', { name: 'All campaigns' }).click();
    await listReady(page);
    await expect(page.getByTestId('audiences').locator('tbody tr')).toHaveAttribute(
      'data-in-use',
      'yes',
    );
    await expect(page.locator('#add-criterion-target option')).toHaveText(['A new audience']);
    // nothing per person was read anywhere on the way
    for (const request of campaigns.requests) {
      expect(request.path).not.toMatch(/recipient|attribution|lifecycle|segments\//);
    }
    expect(campaigns.violations).toEqual([]);
  });

  test("the server's second-person refusal is shown when an approval is forced, and when the approver wrote the audience (AC-3)", async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const campaigns = CampaignsStub.seeded();
    const stubs = await enter(page, campaigns, DETAIL);
    await validated(page, campaigns);
    // the screen believes another person is signed in; the server knows it is the validator
    await settled(page, READ_ONE);
    stubs.me = campaignsMe(ADMIN_B);
    await signOut(page);
    await page.goto(DETAIL);
    await signInWithEmailCode(page);
    await oneReady(page, 'Autumn heating check', 'VALIDATED');
    await page.locator('#approve-date').fill(FUTURE_DATE);
    await page.locator('#approve-time').fill('10:00');
    await review(page, 'approve', 'Looks fine');
    await press(page, 'approve');
    const refusal = page.locator('[data-refusal="approver_is_drafter"]');
    await expect(refusal).toContainText('A second person is required');
    await expect(refusal).toContainText('its version, its audience or one of its criteria');
    await expect(refusal).toHaveAttribute('role', 'alert');
    await expect(refusal).not.toContainText('SERVER PROSE');
    expect(campaigns.campaign(SEEDED_CAMPAIGN)?.state).toBe('VALIDATED');
    // what was typed is kept
    await expect(page.locator('#approve-reason')).toHaveValue('Looks fine');
    await expect(page.locator('#approve-date')).toHaveValue(FUTURE_DATE);

    // a person the campaign's record does not name, who wrote a criterion of its audience: the
    // screen offers the approval, the server refuses it
    const second = CampaignsStub.seeded();
    second.audiences[0]?.authors.add(ADMIN_B);
    second.actor = ME_ID;
    stubs.handler = second.handler;
    stubs.me = campaignsMe(ME_ID);
    await settled(page, READ_ONE);
    await signOut(page);
    await page.goto(DETAIL);
    await signInWithEmailCode(page);
    await validated(page, second);
    await switchPerson(page, second, stubs, ADMIN_B, DETAIL, READ_ONE);
    await oneReady(page, 'Autumn heating check', 'VALIDATED');
    await page.locator('#approve-date').fill(FUTURE_DATE);
    await page.locator('#approve-time').fill('10:00');
    await review(page, 'approve', 'Agreed');
    await press(page, 'approve');
    await expect(page.locator('[data-refusal="approver_is_drafter"]')).toBeVisible();
    expect(second.campaign(SEEDED_CAMPAIGN)?.state).toBe('VALIDATED');
    expect(second.campaign(SEEDED_CAMPAIGN)?.runs).toEqual([]);
    await axe(page);
    expect(second.violations).toEqual([]);
    expect(campaigns.violations).toEqual([]);
  });

  test('a campaign that changed since it was read is refused, read again and what was typed is kept; offline and a stale read switch every change off (AC-5)', async ({
    page,
    context,
  }) => {
    expectConsoleErrors(/Failed to load resource|ERR_INTERNET_DISCONNECTED/);
    const campaigns = CampaignsStub.seeded();
    campaigns.addDrafts(1);
    const stubs = await enter(page, campaigns, DETAIL);
    await oneReady(page, 'Autumn heating check', 'DRAFT');
    // a reason typed on one campaign is never carried to another (review M-1)
    await page.locator('#add-version-reason').fill('Typed on the autumn campaign');
    await page.getByRole('link', { name: 'All campaigns' }).click();
    await listReady(page);
    await page.getByRole('link', { name: 'Reminder 1' }).click();
    await oneReady(page, 'Reminder 1', 'DRAFT');
    await expect(page.locator('#add-version-reason')).toHaveValue('');
    await page.getByRole('link', { name: 'All campaigns' }).click();
    await listReady(page);
    await page.getByRole('link', { name: 'Autumn heating check' }).click();
    await oneReady(page, 'Autumn heating check', 'DRAFT');
    await expect(page.locator('#add-version-reason')).toHaveValue('Typed on the autumn campaign');
    await review(page, 'add-version', 'First version');
    campaigns.touchBehind(SEEDED_CAMPAIGN);
    await press(page, 'add-version');
    const conflict = page.locator('[data-refusal="conflict"]');
    await expect(conflict).toBeVisible();
    await expect(conflict).toHaveAttribute('role', 'alert');
    await expect(conflict).not.toContainText('SERVER PROSE');
    expect(campaigns.campaign(SEEDED_CAMPAIGN)?.versions).toEqual([]);
    await expect(page.locator('#add-version-reason')).toHaveValue('First version');
    // read again: the same command now names the version the server holds
    await settled(page, READ_ONE);
    await trigger(page, 'add-version').click();
    await confirm(page, 'add-version', 'The version was added');
    expect(
      campaigns.commands().map((c) => (c.body as { expected_version: number }).expected_version),
    ).toEqual([1, 2]);
    expect(campaigns.commands()[1]?.key).not.toBe(campaigns.commands()[0]?.key);
    await settled(page, READ_ONE);

    // offline: no command can be confirmed
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.locator('button:enabled', { hasText: 'Review and confirm' })).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByTestId('offline')).toHaveCount(0);
    await settled(page, READ_ONE);

    // a failed re-read keeps what is shown, says so, and switches every change off
    const answer = campaigns.handler;
    stubs.handler = (request) =>
      request.method === 'GET' && request.path.startsWith(`${BASE}/campaigns/`)
        ? {
            status: 503,
            body: {
              error: {
                code: 'DATABASE_UNAVAILABLE',
                message: 'SERVER PROSE',
                retryable: true,
                details: {},
              },
            },
          }
        : answer(request);
    await page.getByRole('button', { name: READ_ONE }).click();
    await expect(page.getByText('The campaign could not be read again')).toBeVisible();
    await expect(page.getByTestId('versions').locator('tbody tr')).toHaveCount(1);
    await openPanel(page, 'validate');
    await page.locator('#validate-reason').fill('Checked');
    await expect(trigger(page, 'validate')).toBeDisabled();
    await axe(page);
    stubs.handler = answer;
    await page.getByRole('button', { name: READ_ONE }).click();
    await expect(page.getByText('The campaign could not be read again')).toHaveCount(0);
    await expect(trigger(page, 'validate')).toBeEnabled();
    expect(campaigns.violations).toEqual([]);
  });

  test('a refused change while the campaign cannot be read: the page never says that it was read again', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const campaigns = CampaignsStub.seeded();
    const stubs = await enter(page, campaigns, DETAIL);
    await oneReady(page, 'Autumn heating check', 'DRAFT');
    await review(page, 'add-version', 'First version');
    campaigns.touchBehind(SEEDED_CAMPAIGN);
    const answer = campaigns.handler;
    stubs.handler = (request) =>
      request.method === 'GET' && request.path.startsWith(`${BASE}/campaigns/`)
        ? {
            status: 503,
            body: {
              error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
            },
          }
        : answer(request);
    await press(page, 'add-version');
    const conflict = page.locator('[data-refusal="conflict"]');
    await expect(conflict).toContainText('could not be read again just now');
    await expect(conflict).not.toContainText('was read again');
    await expect(page.getByText('The campaign could not be read again')).toBeVisible();
    stubs.handler = answer;
    await page.getByRole('button', { name: READ_ONE }).click();
    await expect(conflict).toContainText('was read again');
  });

  test('without a recent sign-in the sign-in opens in place, what was typed is kept, and the same approval is sent after', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const campaigns = CampaignsStub.seeded();
    const stubs = await enter(page, campaigns, DETAIL);
    await validated(page, campaigns);
    await switchPerson(page, campaigns, stubs, ADMIN_B, DETAIL, READ_ONE);
    await oneReady(page, 'Autumn heating check', 'VALIDATED');
    campaigns.recentSignIn = false;
    await page.locator('#approve-date').fill(FUTURE_DATE);
    await page.locator('#approve-time').fill('08:15');
    await review(page, 'approve', 'Read and agreed');
    const before = campaigns.commands().length;
    await press(page, 'approve');
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(campaigns.commands()).toHaveLength(before + 1);
    campaigns.recentSignIn = true;
    await signInWithEmailCode(page);
    await oneReady(page, 'Autumn heating check', 'VALIDATED');
    await expect(page.locator('#approve-date')).toHaveValue(FUTURE_DATE);
    await expect(page.locator('#approve-time')).toHaveValue('08:15');
    await expect(page.locator('#approve-reason')).toHaveValue('Read and agreed');
    await trigger(page, 'approve').click();
    await confirm(page, 'approve', 'The campaign was approved and scheduled');
    const [first, second] = campaigns.commands().slice(before);
    expect(second?.key).toBe(first?.key);
    expect(second?.body).toEqual(first?.body);
    expect(campaigns.campaign(SEEDED_CAMPAIGN)?.runs).toHaveLength(1);
    expect(campaigns.violations).toEqual([]);
  });

  test('a reader sees the campaigns and no command; a path that is not a campaign reads nothing; without campaign.read the pages are refused', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const campaigns = CampaignsStub.seeded();
    const stubs = await enter(page, campaigns, LIST, CAMPAIGNS_READER_ME);
    await listReady(page);
    await expect(page.getByTestId('campaigns').locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('[data-action]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Campaigns', exact: true })).toBeVisible();
    await page.goto(DETAIL);
    await oneReady(page, 'Autumn heating check', 'DRAFT');
    await expect(page.locator('[data-action]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Next step' })).toHaveCount(0);

    // not an identifier: nothing is read
    const before = campaigns.requests.length;
    await page.goto(`${LIST}/not-a-campaign`);
    await expect(page.getByRole('heading', { name: 'That is not a campaign link' })).toBeVisible();
    expect(campaigns.requests.slice(before).filter((r) => r.path.startsWith(BASE))).toEqual([]);
    // an identifier the server does not know
    await page.goto(`${LIST}/${SEEDED_AUDIENCE}`);
    await expect(page.locator('[data-refusal="campaign_not_found"]')).toContainText(
      'That campaign was not found',
    );

    const refused = CampaignsStub.seeded();
    stubs.handler = refused.handler;
    stubs.me = NO_CAMPAIGNS_ME;
    await settled(page, READ_ONE);
    await signOut(page);
    for (const path of [LIST, DETAIL]) {
      await page.goto(path);
      if (path === LIST) await signInWithEmailCode(page);
      await expect(
        page.getByRole('heading', { name: 'You do not have access to this page' }),
      ).toBeVisible();
    }
    await expect(page.getByRole('link', { name: 'Campaigns', exact: true })).toHaveCount(0);
    expect(refused.requests.filter((r) => r.path.startsWith(BASE))).toEqual([]);
    expect(campaigns.violations).toEqual([]);
  });

  test('an open step to validate ends when a newer version was added', async ({ page }) => {
    const campaigns = CampaignsStub.seeded();
    const campaign = campaigns.campaign(SEEDED_CAMPAIGN);
    if (campaign === undefined) throw new Error('no campaign');
    const add = (n: number): void => {
      campaign.versions.push({
        id: `93000000-0000-4000-8000-00000000000${String(n)}`,
        campaign_id: campaign.id,
        version_number: n,
        audience_definition_id: SEEDED_AUDIENCE,
        trigger_type: 'STAFF_SCHEDULED',
        created_at: '2026-12-01T10:00:00.000Z',
      });
      campaigns.touchBehind(campaign.id);
    };
    add(1);
    await enter(page, campaigns, DETAIL);
    await oneReady(page, 'Autumn heating check', 'DRAFT');
    const statement = await review(page, 'validate', 'Checked the audience');
    await expect(statement).toContainText('validates version 1');
    add(2);
    await comesBack(page);
    await expect(page.getByTestId('versions').locator('tbody tr')).toHaveCount(2);
    await expect(statement).toHaveCount(0);
    await expect(page.locator('#validate-reason')).toHaveValue('Checked the audience');
    expect(campaigns.commands()).toEqual([]);
    expect(campaigns.violations).toEqual([]);
  });
});
