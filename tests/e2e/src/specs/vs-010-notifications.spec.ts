import type { Browser, BrowserContext, Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  type NoticeRow,
  TECHNICIAN_WEB_ORIGIN,
  type TestPrincipal,
  WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  drainOutbox,
  ensureFixtureZone,
  ensureNoticeTemplate,
  expect,
  failDelivery,
  fulfillmentRows,
  mintOpsAgent,
  mintPlatformAdmin,
  mintPrincipal,
  noticesOfEvent,
  retireSchedulingFixture,
  rowsByCorrelation,
  runEngagementJob,
  seedOffers,
  setEngagementConsumers,
  test,
} from '../harness/index.js';

/**
 * FIX-VS-010 Part 2a (plan section 10): a technician's own taps reach the homeowner's in-app inbox,
 * on the LOCAL stack in real browsers, NO MOCKED SERVER (`scripts/exit-journey-no-mock.test.mjs`).
 * The tap commits the business fact and its event; the real outbox dispatcher hands the event to the
 * real Engagement consumer, which queues the notice; the real `SendNotification` rechecks consent and
 * the homeowner's preference and delivers it; the homeowner reads it in the homeowner app. Then the
 * preference switched off on the screen, and a forced failure that a person resolves.
 *
 * Stand-ins, each named (plan 10.1):
 * S1. the request, its technician and the open offer: `seedOffers` (FIX-TECH-003's fixture);
 * S2. the worker's consumers over Redis: the Engagement consumers and the Operations case intake, fed
 *     in process by the composition's outbox dispatcher (`POST /engagement/consumers`);
 * S3. the worker's one-minute schedule: each job run once on demand (`POST /engagement/jobs/run`);
 * S4. the failing channel of the forced failure (`POST /engagement/channel-answer`): in-app does not
 *     fail, so Engagement's own commands record a permanent failure for one queued notice.
 * In-app is the only channel; email stays off. Fixture people and words only.
 */
const ASSIGNED = 'fixora.marketplace_fulfillment.technician_assigned';
const SCHEDULED = 'fixora.marketplace_fulfillment.appointment_scheduled';

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly correlation: string | undefined;
}
interface Tab {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly seen: Seen[];
}
interface Job {
  readonly requestId: string;
  readonly offerId: string;
  readonly technician: TestPrincipal;
  readonly tab: Tab;
}
/** What the signed-in inbox says while the template holds only the neutral text. */
const SHOWN: Readonly<Record<string, readonly [heading: string, body: string]>> = {
  TECHNICIAN_ASSIGNED: [
    'A technician was assigned to your request',
    'Press Open to see your request and what happens next.',
  ],
  APPOINTMENT_SCHEDULED: ['A time was set for your visit', 'Press Open to see the day and time.'],
};
interface InboxNotice {
  readonly id: string;
  readonly notification_type: string;
  readonly subject: string | null;
  readonly body: string;
}

async function openTab(browser: Browser, origin: string, token: string): Promise<Tab> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const seen: Seen[] = [];
  page.on('response', (response: Response) => {
    const url = new URL(response.url());
    if (url.origin !== API_ORIGIN || response.request().method() === 'OPTIONS') return;
    seen.push({
      method: response.request().method(),
      path: url.pathname.replace('/api/v1', ''),
      status: response.status(),
      correlation: response.headers()['x-correlation-id'],
    });
  });
  await page.goto(`${origin}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  return { context, page, seen };
}

/** The journey's evidence (stdout at the end): the tap, its correlation id, its event and its notice. */
const evidence: string[] = [];
/** The event each notice was made from, to read the notice's state again. */
const eventOf = new Map<string, string>();

/** The one notice an event made: exactly one, whoever it is for. */
async function oneNotice(eventId: string, label: string): Promise<NoticeRow> {
  const [notice, ...more] = await noticesOfEvent(eventId);
  if (notice === undefined || more.length > 0) {
    throw new Error(
      `${label}: ${String(notice === undefined ? 0 : more.length + 1)} notices, not one`,
    );
  }
  return notice;
}
const noticeNow = (id: string): Promise<NoticeRow> => oneNotice(eventOf.get(id) ?? '', id);

/**
 * The one event of `type` the page's last matching POST committed, followed by its correlation id,
 * and the one in-app notice the consumer made from it.
 */
async function noticeOfTap(
  label: string,
  seen: readonly Seen[],
  path: RegExp,
  status: number,
  type: string,
): Promise<NoticeRow> {
  const tap = seen.findLast((s) => s.method === 'POST' && path.test(s.path));
  expect(tap?.status, label).toBe(status);
  await drainOutbox();
  const rows = await rowsByCorrelation(tap?.correlation ?? '');
  const events = rows.outbox.filter((e) => e.event_type === type);
  expect(events, `${label}: one ${type}`).toHaveLength(1);
  const eventId = events[0]?.id ?? '';
  const notice = await oneNotice(eventId, label);
  expect(notice.channel).toBe('IN_APP');
  eventOf.set(notice.id, eventId);
  evidence.push(
    `${label} | ${tap?.correlation ?? ''} | ${type} | ${notice.notification_type} ${notice.id}`,
  );
  return notice;
}

test.describe
  .serial('FIX-VS-010 Part 2a: a technician acts and the homeowner is told, local stack', () => {
  test.setTimeout(180_000);

  let owner: TestPrincipal;
  let other: TestPrincipal;
  let propertyId = '';
  let home: Tab;
  const tabs: Tab[] = [];
  /** The notices that must be in the homeowner's inbox so far, and nothing else. */
  const delivered: string[] = [];

  const newJob = async (browser: Browser): Promise<Job> => {
    const world = await seedOffers(1, { requester: owner, propertyId, withRegion: true });
    const offer = world.offers[0];
    if (offer === undefined) throw new Error('no offer was seeded');
    const tab = await openTab(browser, TECHNICIAN_WEB_ORIGIN, offer.technician.token);
    tabs.push(tab);
    return {
      requestId: world.requestId,
      offerId: offer.offerId,
      technician: offer.technician,
      tab,
    };
  };

  /** Technician: opens the offer on the Job offers screen and accepts it; the queued notice. */
  const accept = async (job: Job, label: string): Promise<NoticeRow> => {
    const { page, seen } = job.tab;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers`);
    await page.getByTestId('offer-list').getByTestId('open-offer').click();
    await expect(page).toHaveURL(new RegExp(`/offers/${job.offerId}$`));
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="accepted"]')).toContainText(
      'Accepted. Fixora confirmed it.',
    );
    const path = /\/technician\/job-offers\/[^/]+\/accept$/;
    const notice = await noticeOfTap(`${label}: accept`, seen, path, 200, ASSIGNED);
    expect(notice).toMatchObject({
      notification_type: 'TECHNICIAN_ASSIGNED',
      state: 'QUEUED',
      withheld_reason: null,
      related_record_type: 'SERVICE_REQUEST',
      related_record_id: job.requestId,
      attempts: 0,
    });
    return notice;
  };

  /** Technician: sets the first offered visit time from My jobs; the queued notice. */
  const schedule = async (job: Job, label: string): Promise<NoticeRow> => {
    const { page, seen } = job.tab;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs`);
    await page
      .getByTestId('my-jobs-list')
      .getByTestId('job')
      .filter({ has: page.locator(`[href="/jobs/${job.requestId}/brief"]`) })
      .getByTestId('job-schedule')
      .click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/visit-time$`));
    await page.getByTestId('visit-date').selectOption({ index: 1 });
    await page.getByTestId('visit-start').selectOption({ index: 1 });
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_scheduled"]')).toContainText(
      'Visit time set. Fixora confirmed it.',
    );
    const path = /\/technician\/service-requests\/[^/]+\/appointment$/;
    const notice = await noticeOfTap(`${label}: schedule`, seen, path, 201, SCHEDULED);
    expect(notice).toMatchObject({
      notification_type: 'APPOINTMENT_SCHEDULED',
      state: 'QUEUED',
      withheld_reason: null,
      related_record_type: 'APPOINTMENT',
      attempts: 0,
    });
    return notice;
  };

  /**
   * Homeowner: the inbox screen, opened again, shows exactly the delivered notices: the server's
   * order, what each kind of notice says, the server's unread count.
   */
  const inboxShowsDelivered = async () => {
    const real = data<{ notifications: InboxNotice[] }>(
      await api(owner, 'GET', '/notifications'),
      200,
      'listNotifications',
    ).notifications;
    expect(real.map((n) => n.id).sort()).toEqual([...delivered].sort());
    const { page } = home;
    await page.goto(`${WEB_ORIGIN}/notifications`);
    const items = page.getByTestId('inbox-item');
    if (delivered.length === 0) {
      await expect(page.getByTestId('inbox-empty')).toHaveText('You have no notifications.');
    }
    await expect(items).toHaveCount(delivered.length);
    expect(await items.evaluateAll((els) => els.map((e) => e.getAttribute('data-id')))).toEqual(
      real.map((n) => n.id),
    );
    // what leaves the server stays free of content; the screen names what happened
    for (const n of real)
      expect([n.subject, n.body]).toEqual([
        'An update from Fixora',
        'You have an update in Fixora.',
      ]);
    const shown = real.map((n) => SHOWN[n.notification_type] ?? ['no words', 'no words']);
    await expect(items.locator('h2')).toHaveText(shown.map(([heading]) => heading));
    await expect(items.locator('.notice-body')).toHaveText(shown.map(([, body]) => body));
    await expect(page.getByTestId('notifications-link')).toHaveAttribute(
      'data-unread',
      String(delivered.length),
    );
  };

  /** Homeowner: switches service updates on or off on the preferences screen, confirmed in place. */
  const switchServiceUpdates = async (on: boolean) => {
    const { page } = home;
    await page.goto(`${WEB_ORIGIN}/account/preferences`);
    const choice = page.locator('[data-testid="preference-choice"][data-topic="service_updates"]');
    await expect(choice).toHaveAttribute('data-enabled', String(!on));
    await choice.getByTestId('preference-toggle').click();
    await choice.getByTestId('preference-confirm-send').click();
    await expect(page.getByTestId('preference-outcome')).toHaveText(
      `Fixora recorded Service updates as ${on ? 'on' : 'off'}.`,
    );
    await expect(choice).toHaveAttribute('data-enabled', String(on));
  };

  /** Homeowner: the request page says what the technician did, whatever happened to the notice. */
  const requestShows = async (job: Job, outcome: string, title: string) => {
    await home.page.goto(`${WEB_ORIGIN}/diagnose/request?request=${job.requestId}`);
    await expect(home.page.getByTestId('request-outcome')).toHaveAttribute('data-outcome', outcome);
    await expect(home.page.getByTestId('request-title')).toHaveText(title);
  };

  test.beforeAll(async ({ browser }) => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await ensureFixtureZone();
    const staff = await mintPlatformAdmin();
    await ensureNoticeTemplate(staff, 'TECHNICIAN_ASSIGNED');
    await ensureNoticeTemplate(staff, 'APPOINTMENT_SCHEDULED');
    // two factors, so a staff route refuses this person for who they are, not for how they signed in
    owner = await mintPrincipal('homeowner-two-factor');
    propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
    other = await mintPrincipal('homeowner');
    await createHouseholdFor(other);
    // whatever earlier specs recorded has left the outbox: no notice is made from it
    await drainOutbox();
    await setEngagementConsumers(true);
    home = await openTab(browser, WEB_ORIGIN, owner.token);
    tabs.push(home);
  });

  test.afterAll(async () => {
    // every clean-up step runs; the first error is reported after all of them
    const failures: unknown[] = [];
    for (const step of [
      () => setEngagementConsumers(false),
      () => retireSchedulingFixture(),
      ...tabs.map((tab) => () => tab.context.close()),
    ]) {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    }
    process.stdout.write(`FIX-VS-010 Part 2a evidence\n${evidence.join('\n')}\n`);
    if (failures.length > 0) throw failures[0];
  });

  test('1. the homeowner finds service updates off, switches them on in the preferences screen, and has an empty inbox', async () => {
    await switchServiceUpdates(true);
    await inboxShowsDelivered();
  });

  test('2. the technician accepts the job and sets the visit time on the screens; the homeowner finds both notices in the inbox after the send run, not before, and nobody else is told', async ({
    browser,
  }) => {
    const job = await newJob(browser);
    const assigned = await accept(job, 'job 1');
    const scheduled = await schedule(job, 'job 1');
    // made and queued, not yet sent: nothing is shown as delivered before it is
    await inboxShowsDelivered();

    await runEngagementJob('send');
    delivered.push(assigned.id, scheduled.id);
    for (const id of delivered) {
      expect(await noticeNow(id)).toMatchObject({ state: 'DELIVERED', attempts: 1 });
    }
    await inboxShowsDelivered();
    // the notice leads to the record it is about
    await home.page
      .locator(`[data-testid="inbox-item"][data-id="${assigned.id}"]`)
      .getByTestId('inbox-open')
      .click();
    await expect(home.page).toHaveURL(`${WEB_ORIGIN}/diagnose/request?request=${job.requestId}`);
    await requestShows(job, 'scheduled', 'Your appointment is scheduled');

    // told once: a further run sends nothing again
    await runEngagementJob('send');
    for (const id of delivered) expect((await noticeNow(id)).attempts).toBe(1);
    await inboxShowsDelivered();

    // another homeowner's inbox is empty on the screen, and the technician's own is empty
    const stranger = await openTab(browser, WEB_ORIGIN, other.token);
    tabs.push(stranger);
    await stranger.page.goto(`${WEB_ORIGIN}/notifications`);
    await expect(stranger.page.getByTestId('inbox-empty')).toHaveText('You have no notifications.');
    expect(
      data<{ notifications: InboxNotice[] }>(
        await api(job.technician, 'GET', '/notifications'),
        200,
        'listNotifications',
      ).notifications,
    ).toEqual([]);
  });

  test('3. switched off on the screen, the next notice is withheld while the job goes on; switched on again it is not resent, and the next one arrives', async ({
    browser,
  }) => {
    await switchServiceUpdates(false);
    const job = await newJob(browser);
    const withheld = await accept(job, 'job 2 (updates off)');
    await runEngagementJob('send');
    const refused = {
      state: 'QUEUED',
      withheld_reason: 'PREFERENCE_NOT_ENABLED',
      attempts: 0,
    };
    expect(await noticeNow(withheld.id)).toMatchObject(refused);
    await inboxShowsDelivered();
    await requestShows(job, 'assigned', 'A technician is assigned');

    await switchServiceUpdates(true);
    await runEngagementJob('send');
    expect(await noticeNow(withheld.id)).toMatchObject(refused);
    await inboxShowsDelivered();

    const next = await schedule(job, 'job 2 (updates on)');
    await runEngagementJob('send');
    delivered.push(next.id);
    await inboxShowsDelivered();
  });

  test('4. forced failure: the notice never reaches the inbox and is not resent, the job stands on both screens, and an operations agent resolves the case it opened', async ({
    browser,
  }) => {
    const agent = await mintOpsAgent();
    const job = await newJob(browser);
    const failing = await accept(job, 'job 3 (delivery fails)');
    const before = await fulfillmentRows(job.requestId);
    expect(before).toMatchObject({ request_state: 'ASSIGNED', live_assignments: 1 });

    await failDelivery(failing.id);
    expect(await noticeNow(failing.id)).toMatchObject({ state: 'FAILED', attempts: 1 });
    await runEngagementJob('retry');
    const ended = { state: 'FAILED_FINAL', attempts: 1 };
    expect(await noticeNow(failing.id)).toMatchObject(ended);
    await inboxShowsDelivered();

    // the business fact stands (invariant 3): the rows, the homeowner's page, the technician's list
    expect(await fulfillmentRows(job.requestId)).toEqual(before);
    await requestShows(job, 'assigned', 'A technician is assigned');
    await job.tab.page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs`);
    await expect(job.tab.page.locator(`[href="/jobs/${job.requestId}/brief"]`)).toBeVisible();

    // the final failure reached a person: one case, worked through the real Operations routes
    await drainOutbox();
    const ops = '/manage/ops';
    const queue = data<{ queues: { id: string; queue_key: string }[] }>(
      await api(agent.principal, 'GET', `${ops}/queues`),
      200,
      'listOpsQueues',
    ).queues.find((q) => q.queue_key === 'NOTIFICATION_FAILURE');
    const cases = data<{
      cases: {
        id: string;
        case_kind: string;
        subject_id: string;
        state: string;
        version: number;
      }[];
    }>(
      await api(agent.principal, 'GET', `${ops}/queues/${queue?.id ?? ''}/cases?limit=100`),
      200,
      'listOpsQueueCases',
    ).cases.filter((c) => c.subject_id === failing.id);
    expect(cases).toEqual([
      expect.objectContaining({ case_kind: 'NOTIFICATION_FAILURE', state: 'OPEN' }),
    ]);
    const caseId = cases[0]?.id ?? '';
    let version = cases[0]?.version ?? 0;
    const refused = await api(owner, 'GET', `${ops}/cases/${caseId}`);
    expect([refused.status, refused.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const work = async (step: string, body: Record<string, unknown> = {}): Promise<string> => {
      const done = data<{ case: { state: string; version: number } }>(
        await api(agent.principal, 'POST', `${ops}/cases/${caseId}/${step}`, {
          expected_version: version,
          ...body,
        }),
        200,
        step,
      ).case;
      version = done.version;
      evidence.push(`operations agent: ${step} | case ${caseId} | ${done.state}`);
      return done.state;
    };
    expect(await work('assignment', { assignee_user_id: agent.userId })).toBe('ASSIGNED');
    await work('notes', { body_text: 'Checked: the request page shows the assigned technician.' });
    expect(await work('resolution')).toBe('RESOLVED');
    expect(await work('closure')).toBe('CLOSED');

    // nothing is resent, and the same job's next notice arrives
    await runEngagementJob('send');
    await runEngagementJob('retry');
    expect(await noticeNow(failing.id)).toMatchObject(ended);
    const next = await schedule(job, 'job 3 (after the failure)');
    await runEngagementJob('send');
    delivered.push(next.id);
    await inboxShowsDelivered();
  });
});
