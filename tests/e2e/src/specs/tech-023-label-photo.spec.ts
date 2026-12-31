import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  type SeededVisit,
  type TestPrincipal,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  concludedCase,
  checkMockedAnswer,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  drainOutbox,
  ensureTrade,
  retireSchedulingFixture,
  seedOffers,
  seedVisit,
  setHomeConsumers,
  staffAssign,
  takeContractViolations,
  test,
  visitDayHasCome,
} from '../harness/index.js';
import { PHONE, axe, structural } from '../harness/a11y-baseline.js';
import { tabTo } from '../harness/keyboard.js';
import { scrollPast } from '../harness/scroll-past.js';

/**
 * FIX-TECH-023: maker, model and serial number of a part from a photo of its label. Everything is the
 * real API over PostgreSQL (the job, the person, the recorded part) except the read itself: the E2E API
 * has no label reader, so its answer is scripted here and held to the contract. No AI provider is
 * involved.
 */
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const value = (text: string, confidence = 'CLEAR') => ({ value: text, confidence });
const READ = {
  outcome: 'READ',
  make: value('Northvale'),
  model: value('NVC-3614A'),
  serial_number: value('SYN24H0071936', 'UNSURE'),
};
const NOTHING = { outcome: 'COULD_NOT_READ', make: null, model: null, serial_number: null };

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface Job {
  readonly requestId: string;
  readonly owner: TestPrincipal;
  readonly propertyId: string;
  readonly technician: TestPrincipal;
  readonly workOrderId: string;
}

/** A visit whose work has started, all through the real routes. */
async function startedJob(
  visitTo: (
    owner: TestPrincipal,
    propertyId: string,
  ) => Promise<Pick<SeededVisit, 'requestId' | 'appointmentId' | 'technician'>> = (
    requester,
    propertyId,
  ) => seedVisit({ requester, propertyId }),
): Promise<Job> {
  await ensureFixtureZone();
  const owner = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const { technician, requestId, appointmentId } = await visitTo(owner, propertyId);
  const { assignments } = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  );
  const assignment = assignments.find((one) => one.service_request_id === requestId);
  const { work_order: made } = data<{ work_order: WorkOrder }>(
    await api(await mintPlatformAdmin(), 'POST', '/manage/work-orders', {
      assignment_id: assignment?.id,
    }),
    201,
    'createWorkOrder',
  );
  for (const step of ['en-route', 'arrived']) {
    const path = `/technician/appointments/${appointmentId}/${step}`;
    data(await api(technician, 'POST', path, {}), 200, step);
  }
  let { version } = made;
  const amount = { amount_minor: 12550, currency: 'USD' }; // TEST DATA
  for (const [path, body] of [
    ['/accept', {}],
    [
      '/scope/confirm/v2',
      {
        work_description: 'Replace the igniter',
        price: { lines: [{ kind: 'LABOR', amount }], total: amount },
      },
    ],
    ['/start', {}],
  ] as const) {
    const answered = await api(technician, 'POST', `/technician/work-orders/${made.id}${path}`, {
      expected_version: version,
      ...body,
    });
    version = data<{ work_order: WorkOrder }>(answered, 200, path).work_order.version;
  }
  return { requestId, owner, propertyId, technician, workOrderId: made.id };
}

/**
 * A visit the homeowner booked for a real case about this equipment, so that the home knows of the request
 * (a seeded request tells it nothing). Staff assign the technician, as in `vs-008-twin-learning.spec.ts`.
 */
async function bookedVisit(owner: TestPrincipal, propertyId: string, equipmentId: string) {
  const staff = await mintPlatformAdmin();
  await ensureTrade(staff, 'PLUMBING');
  const caseId = await concludedCase(owner, staff, 'PLUMBING', { propertyId, equipmentId });
  const { booking_offer: offer } = data<{
    booking_offer: { allowed_windows: { starts_at: string; ends_at: string }[] } | null;
  }>(
    await api(
      owner,
      'GET',
      `/booking/offer?property_id=${propertyId}&diagnostic_case_id=${caseId}`,
    ),
    200,
    'getBookingOffer',
  );
  const block = offer?.allowed_windows[0];
  if (block === undefined) throw new Error('no block can be booked');
  const requestId = data<{ request: { id: string } }>(
    await api(owner, 'POST', '/service-requests', {
      property_id: propertyId,
      diagnostic_case_id: caseId,
      urgency: 'STANDARD',
      availability_windows: [{ starts_at: block.starts_at, ends_at: block.ends_at }],
    }),
    201,
    'createServiceRequest',
  ).request.id;
  const seeded = (await seedOffers(1)).offers[0];
  if (seeded === undefined) throw new Error('no technician was seeded');
  const { technician, technicianId } = seeded;
  const request = `/service-requests/${requestId}`;
  data(await api(staff, 'POST', `/manage${request}/start-matching`, {}), 200, 'startMatching');
  await staffAssign(requestId, technicianId);
  const starts = Date.parse(block.starts_at) + 30 * 60_000;
  const { appointment } = data<{ appointment: { id: string } }>(
    await api(technician, 'POST', `/technician${request}/appointment`, {
      starts_at: new Date(starts).toISOString(),
      ends_at: new Date(starts + 120 * 60_000).toISOString(),
    }),
    201,
    'scheduleAppointment',
  );
  await visitDayHasCome(appointment.id);
  return { requestId, appointmentId: appointment.id, technician };
}

const recorded = async ({ technician, workOrderId }: Job) =>
  data<{ parts: Record<string, unknown>[] }>(
    await api(technician, 'GET', `/technician/work-orders/${workOrderId}/parts`),
    200,
    'getInstalledPartsAsTechnician',
  ).parts;

/** Scripts the read and keeps what the page sent. */
async function reader(page: Page, reply: (route: Route) => Promise<void>) {
  const sent: { photo: string; key: string }[] = [];
  await page.route(
    `${API_ORIGIN}/api/v1/technician/work-orders/*/equipment-label-reads`,
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const body = route.request().postDataJSON() as { purpose: string; photo_base64: string };
      expect(Object.keys(body).sort()).toEqual(['photo_base64', 'purpose']);
      expect(body.purpose).toBe('WORK_ORDER_EQUIPMENT');
      sent.push({
        photo: body.photo_base64,
        key: route.request().headers()['idempotency-key'] ?? '',
      });
      return reply(route);
    },
  );
  return sent;
}
const answer =
  (read: unknown, status = 200) =>
  async (route: Route): Promise<void> => {
    const body = status < 300 ? { data: read } : read;
    await checkMockedAnswer(route.request(), status, body);
    await route.fulfill({
      status,
      contentType: 'application/json',
      headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? '' },
      body: JSON.stringify(body),
    });
  };
const refusal = (code: string, status: number) =>
  answer({ error: { code, message: 'x', retryable: true, details: {} } }, status);

/** A label drawn in the browser, larger than what may be sent. */
async function photo(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const url = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 2250;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('no canvas');
    context.fillStyle = '#d9dcdc';
    context.fillRect(0, 0, 3000, 2250);
    context.fillStyle = '#111';
    context.font = 'bold 150px monospace';
    context.fillText('MODEL NVC-3614A', 300, 900);
    context.fillText('SERIAL SYN24H0071936', 300, 1200);
    return canvas.toDataURL('image/png');
  });
  return {
    name: 'label.png',
    mimeType: 'image/png',
    buffer: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'),
  };
}
async function take(page: Page): Promise<void> {
  const file = await photo(page);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^(Photograph the label|Take another photo)$/ }).click();
  await (await chooser).setFiles(file);
}
async function open(page: Page, job: Job): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, token]) => {
      sessionStorage.setItem(key, token);
    },
    [FIXTURE_SESSION_KEY, job.technician.token] as const,
  );
  await page.goto(`/jobs/${job.requestId}/parts`);
  await expect(page.getByTestId('part-form')).toBeVisible();
}
/** Every element that receives the focus from now on, by its words: what a screen reader reads out. */
const focusMoves = async (page: Page): Promise<() => Promise<string[]>> => {
  await page.evaluate(() => {
    const moves: string[] = [];
    Object.assign(window, { focusMoves: moves });
    document.addEventListener('focusin', ({ target }) => {
      moves.push((target as HTMLElement).textContent);
    });
  });
  return () => page.evaluate(() => (window as unknown as { focusMoves: string[] }).focusMoves);
};
const panel = (page: Page) => page.getByTestId('label-photo');
const maker = (page: Page) => page.getByTestId('part-manufacturer');
const model = (page: Page) => page.getByTestId('part-model');
const serial = (page: Page) => page.getByTestId('part-serial');
const title = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });

test.describe('FIX-TECH-023 a part label from a photo', () => {
  test.setTimeout(120_000);
  /** One job for the tests that record nothing. */
  let shared: Job;

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    shared = await startedJob();
  });
  test.afterEach(() => {
    expect(takeContractViolations()).toEqual([]);
  });
  test.afterAll(async () => {
    expect(await recorded(shared)).toEqual([]); // no read, failed or not, recorded anything
    await retireSchedulingFixture();
  });

  test('AC-1, AC-2: the photo fills the form, the technician corrects it, and only the button records what is in the form', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await startedJob();
    const sent = await reader(page, answer(READ));
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().startsWith(`${API_ORIGIN}/api/`))
        posts.push(new URL(request.url()).pathname.split('/').at(-1) ?? '');
    });
    await open(page, job);
    await expect(panel(page)).toContainText('An AI service reads the text on your photo.');
    await expect(panel(page)).toContainText('(Placeholder)');
    await page.getByTestId('part-description').fill('Igniter');
    await page.getByTestId('part-quantity').fill('1');
    await take(page);
    await expect(title(page, 'Check these against the photo')).toBeFocused();
    await expect(page.getByAltText('The photo of the label')).toBeVisible();
    await expect(panel(page)).toContainText('Look twice');
    await expect(maker(page)).toHaveValue('Northvale');
    await expect(model(page)).toHaveValue('NVC-3614A');
    await expect(serial(page)).toHaveValue('SYN24H0071936');
    await checkAccessibility();
    expect(await recorded(job)).toEqual([]);

    await serial(page).fill('SYN24H0071938');
    await expect(panel(page)).toContainText('The form keeps “SYN24H0071938”.');
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
    expect(await recorded(job)).toEqual([
      expect.objectContaining({
        description: 'Igniter',
        manufacturer: 'Northvale',
        model_number: 'NVC-3614A',
        serial_number: 'SYN24H0071938',
      }),
    ]);
    await expect(panel(page)).toHaveAttribute('data-phase', 'ready'); // ready for the next part

    // one press, one read; the photo left as a smaller JPEG and went nowhere else
    expect(posts.sort()).toEqual(['equipment-label-reads', 'parts']);
    expect(sent).toHaveLength(1);
    const width = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/jpeg;base64,${base64}`;
      await image.decode();
      return image.width;
    }, sent[0]?.photo ?? '');
    expect(width).toBe(2000);
    const kept = await page.evaluate(() =>
      [localStorage, sessionStorage]
        .flatMap((store) => Object.keys(store).map((key) => store.getItem(key)))
        .join(),
    );
    expect(kept).not.toContain(sent[0]?.photo.slice(0, 40) ?? '');
  });

  test('AC-1 with the keyboard alone: from the empty form over the photo and a correction to the recorded part', async ({
    page,
  }) => {
    const job = await startedJob();
    const sent = await reader(page, answer(READ));
    await open(page, job);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const file = await photo(page);
    // one click to stand in the form; from here on no mouse and no touch
    await page.getByTestId('part-description').click();
    await page.keyboard.type('Igniter');
    await tabTo(page, page.getByTestId('part-quantity'));
    await page.keyboard.type('1');
    await tabTo(page, button('Photograph the label'));
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    await (await chooser).setFiles(file);
    await expect(title(page, 'Check these against the photo')).toBeFocused();
    await expect(serial(page)).toHaveValue('SYN24H0071936');
    // from the result the way leads over its own button into the fields it filled, in their order
    await tabTo(page, button('Take another photo'), 1);
    await tabTo(page, maker(page), 2);
    await tabTo(page, model(page), 1);
    await tabTo(page, serial(page), 1);
    await page.keyboard.press('ArrowRight'); // Tab selected the whole number: go to its end
    await page.keyboard.press('Backspace');
    await page.keyboard.type('8');
    await tabTo(page, page.getByTestId('record-part'));
    expect(await recorded(job)).toEqual([]);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
    expect(await recorded(job)).toEqual([
      expect.objectContaining({
        description: 'Igniter',
        manufacturer: 'Northvale',
        model_number: 'NVC-3614A',
        serial_number: 'SYN24H0071938',
      }),
    ]);
    expect(sent).toHaveLength(1);
  });

  test('AC-2 from the photo to the home: the label is read, corrected and saved, and the home learns the saved values, not the ones that were read', async ({
    page,
  }) => {
    await setHomeConsumers(true);
    try {
      let equipmentId = '';
      const job = await startedJob(async (owner, propertyId) => {
        const added = data<{ version: number; system: { system_id: string } }>(
          await api(owner, 'POST', `/properties/${propertyId}/systems`, {
            expected_version: 1,
            category_key: 'heating_cooling',
          }),
          201,
          'addPropertySystem',
        );
        equipmentId = data<{ equipment: { equipment_id: string } }>(
          await api(owner, 'POST', `/properties/${propertyId}/equipment`, {
            expected_version: added.version,
            system_id: added.system.system_id,
            category_key: 'furnace',
          }),
          201,
          'addEquipment',
        ).equipment.equipment_id;
        return bookedVisit(owner, propertyId, equipmentId);
      });
      const learned = async () => {
        await drainOutbox();
        return data<{
          equipment: { identifiers: { model: string | null; serial: string | null } };
          facts: { attribute: string; value: unknown }[];
        }>(
          await api(job.owner, 'GET', `/properties/${job.propertyId}/equipment/${equipmentId}`),
          200,
          'getEquipment',
        );
      };
      const sent = await reader(page, answer(READ));
      await open(page, job);
      await page.getByTestId('part-description').fill('Control board');
      await page.getByTestId('part-quantity').fill('1');
      await take(page);
      await expect(serial(page)).toHaveValue(READ.serial_number.value);
      await page.locator('label').filter({ hasText: 'Equipment item 1, furnace' }).click();
      // read, and nothing saved: the home knows none of it
      const before = await learned();
      expect(before.equipment.identifiers).toEqual({ model: null, serial: null });
      expect(JSON.stringify(before)).not.toContain('Northvale');

      const saved = { maker: 'Northvale HVAC', model: 'NVC-3614B', serial: 'SYN24H0071938' };
      await maker(page).fill(saved.maker);
      await model(page).fill(saved.model);
      await serial(page).fill(saved.serial);
      await page.getByTestId('record-part').click();
      await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
      expect(sent).toHaveLength(1);
      const after = await learned();
      expect(after.equipment.identifiers).toEqual({ model: saved.model, serial: saved.serial });
      // the maker is one fact and exactly the saved one: 'Northvale', as it was read, is no second one
      expect(
        after.facts.filter((fact) => fact.attribute === 'manufacturer').map((fact) => fact.value),
      ).toEqual([saved.maker]);
      for (const read of [READ.model.value, READ.serial_number.value])
        expect(JSON.stringify(after)).not.toContain(read);
    } finally {
      await setHomeConsumers(false);
    }
  });

  test('typed text is never replaced; a value from a photo gives way to a better photo until it is corrected', async ({
    page,
  }) => {
    let reply = answer(READ);
    await reader(page, (route) => reply(route));
    await open(page, shared);
    await maker(page).fill('TYPED');
    await take(page);
    await expect(panel(page)).toContainText('The form keeps “TYPED”.');
    await expect(maker(page)).toHaveValue('TYPED');
    await serial(page).fill('SYN24H0071930');
    reply = answer({ ...READ, model: value('NVC-3614B'), serial_number: value('SYN24H0071938') });
    await take(page);
    await expect(model(page)).toHaveValue('NVC-3614B'); // untouched since the first photo
    await expect(serial(page)).toHaveValue('SYN24H0071930');
    // put back by hand, it is the technician's own text
    await model(page).fill('OTHER');
    await model(page).fill('NVC-3614B');
    reply = answer({ ...READ, model: value('NVC-3614C') });
    await take(page);
    await expect(panel(page)).toContainText('The form keeps “NVC-3614B”.');
    await expect(model(page)).toHaveValue('NVC-3614B');
    // a field emptied by hand is filled again by a press
    await maker(page).fill('');
    await page.getByRole('button', { name: 'Fill the empty fields' }).click();
    await expect(maker(page)).toHaveValue('Northvale');
    await expect(title(page, 'Check these against the photo')).toBeFocused();
    // a value that is not on the photo is said to be missing, not guessed
    reply = answer({ ...READ, serial_number: null });
    await take(page);
    await expect(panel(page)).toContainText(
      /Not found on this photo\.\s*The form has “SYN24H0071930”/,
    );
  });

  test('AC-3: every failed read keeps what was typed and leads on; none is sent twice by itself', async ({
    page,
    checkAccessibility,
  }) => {
    let reply = answer(NOTHING);
    const sent = await reader(page, (route) => reply(route));
    const endings: readonly [string, typeof reply, boolean][] = [
      ['This label could not be read', answer(NOTHING), true],
      [
        'No maker, model or serial number on this photo',
        answer({ ...READ, make: null, model: null, serial_number: null }),
        true,
      ],
      ['This picture cannot be used', refusal('DIAGNOSIS_LABEL_PHOTO_REFUSED', 422), true],
      ['The photo could not be read this time', refusal('DIAGNOSIS_LABEL_READ_FAILED', 502), true],
      // 503 is repeated by the shared client for other operations
      [
        'The photo could not be read this time',
        refusal('DIAGNOSIS_LABEL_CHECK_UNAVAILABLE', 503),
        true,
      ],
      ['The photo could not be read this time', refusal('RATE_LIMIT_UNAVAILABLE', 503), true],
      ['No connection', (route) => route.abort('connectionreset'), true],
      ['Too many photos for now', refusal('RATE_LIMITED', 429), false],
      ['No more photos today', refusal('DIAGNOSIS_LABEL_DAY_LIMIT_REACHED', 429), false],
      [
        'The homeowner has not allowed photos',
        refusal('DIAGNOSIS_MEDIA_CONSENT_REQUIRED', 403),
        false,
      ],
    ];
    await open(page, shared);
    for (const [name, ending, another] of endings) {
      reply = ending;
      sent.length = 0;
      await model(page).fill('TYPED-1');
      await take(page);
      await expect(title(page, name)).toBeFocused();
      await expect(model(page)).toHaveValue('TYPED-1');
      await checkAccessibility();
      await page.waitForTimeout(700); // longer than the shared client's first repeat
      expect(sent, name).toHaveLength(1);
      if (name === 'No connection') {
        // "Try again" is the person's own press: the same photo, as a new read with a new key
        reply = answer(NOTHING);
        await page.getByRole('button', { name: 'Try again' }).click();
        await expect(title(page, 'This label could not be read')).toBeFocused();
        expect(sent).toHaveLength(2);
        expect(sent[1]?.photo).toBe(sent[0]?.photo);
        expect(sent[1]?.key).not.toBe(sent[0]?.key);
      }
      if (another) continue;
      await expect(page.getByRole('button', { name: 'Take another photo' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Type the numbers instead' }).click();
      await expect(maker(page)).toBeFocused();
    }
    // a file that is no picture never leaves the phone
    sent.length = 0;
    await page.getByTestId('label-library').setInputFiles({
      name: 'x.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('not a picture'),
    });
    await expect(title(page, 'This picture cannot be used')).toBeVisible();
    expect(sent).toHaveLength(0);
  });

  for (const [name, reply] of [
    ['reading is switched off', refusal('DIAGNOSIS_LABEL_READING_NOT_AVAILABLE', 503)],
    ['the technician may not', refusal('AUTH_FORBIDDEN', 403)],
  ] as const) {
    test(`AC-3: ${name}: the offer goes away and the form still works`, async ({
      page,
      checkAccessibility,
    }) => {
      await reader(page, reply);
      await open(page, shared);
      await take(page);
      await expect(panel(page)).toHaveText(
        'Labels cannot be read from a photo on this job right now. Type the numbers.',
      );
      await expect(page.getByRole('button', { name: /photo/i })).toHaveCount(0);
      await expect(panel(page)).toBeFocused();
      await model(page).fill('TYPED-2');
      await expect(page.getByTestId('record-part')).toBeEnabled();
      await checkAccessibility();
    });
  }

  test('AC-3: a read that never answers ends by itself, was sent once and keeps what was typed', async ({
    page,
  }) => {
    await page.clock.install();
    const sent = await reader(page, () => new Promise<void>(() => undefined)); // the server is silent
    await open(page, shared);
    await model(page).fill('TYPED-1');
    await take(page);
    await expect.poll(() => sent.length).toBe(1);
    await expect(panel(page)).toHaveAttribute('data-phase', 'reading');
    await page.clock.fastForward(16_000); // the shared client waits 15 seconds
    await expect(title(page, 'The photo could not be read this time')).toBeFocused();
    await page.clock.fastForward(16_000); // no repeat, however long the person waits
    await page.waitForTimeout(300);
    expect(sent).toHaveLength(1);
    await expect(model(page)).toHaveValue('TYPED-1');
  });

  test('offline: the panel says so and sends nothing, not even when the connection is back', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    const sent = await reader(page, answer(READ));
    await open(page, shared);
    await context.setOffline(true);
    await expect(panel(page)).toContainText('this device is offline. Type the numbers.');
    await expect(page.getByRole('button', { name: 'Photograph the label' })).toBeDisabled();
    await checkAccessibility();
    await model(page).fill('TYPED-3');
    await context.setOffline(false);
    await expect(page.getByRole('button', { name: 'Photograph the label' })).toBeEnabled();
    await page.waitForTimeout(700);
    expect(sent).toHaveLength(0);
    await expect(model(page)).toHaveValue('TYPED-3');
  });

  test('cancelling or leaving ends the wait: a late answer changes nothing', async ({ page }) => {
    let late = Promise.withResolvers<undefined>();
    await reader(page, async (route) => {
      await late.promise;
      await answer(READ)(route).catch(() => undefined); // the page may have dropped the request
    });
    await open(page, shared);
    await take(page);
    await expect(title(page, 'Reading the label')).toBeFocused();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(title(page, 'Read the label')).toBeFocused();
    late.resolve(undefined);
    await page.waitForTimeout(300);
    await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
    await expect(model(page)).toHaveValue('');

    late = Promise.withResolvers<undefined>();
    await take(page);
    await expect(panel(page)).toHaveAttribute('data-phase', 'reading');
    await page.goto('/jobs');
    late.resolve(undefined);
    await open(page, shared);
    await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
    await expect(model(page)).toHaveValue('');
  });

  test('a late answer leaves the technician in the field they are typing in, and is announced', async ({
    page,
  }) => {
    const late = Promise.withResolvers<undefined>();
    await reader(page, async (route) => {
      await late.promise;
      await answer(READ)(route);
    });
    await open(page, shared);
    await take(page);
    await expect(panel(page)).toHaveAttribute('data-phase', 'reading');
    await model(page).focus();
    late.resolve(undefined);
    await expect(page.getByTestId('label-news')).toHaveText(
      'Photo of the label: Check these against the photo',
    );
    await page.keyboard.type('ABC');
    await expect(model(page)).toBeFocused();
    await expect(model(page)).toHaveValue('ABC'); // the field in use is left alone, also when empty
    await expect(serial(page)).toHaveValue('SYN24H0071936');
  });

  test('a field tapped the moment the panel changes keeps the focus: the panel never takes it back', async ({
    page,
  }) => {
    await reader(page, answer(READ));
    await open(page, shared);
    // the quickest person there can be: in the field at once when the photo is on the page
    await page.evaluate(() => {
      const box = document.querySelector('[data-testid="label-photo"]')?.parentElement;
      const field = document.querySelector<HTMLElement>('[data-testid="part-model"]');
      if (box === null || box === undefined || field === null) throw new Error('no panel or field');
      const lost: string[] = [];
      Object.assign(window, { lost });
      field.addEventListener('blur', () => lost.push('the field lost the focus'));
      new MutationObserver((_, observer) => {
        if (box.querySelector('[data-phase="reading"] img') === null) return;
        observer.disconnect();
        field.focus();
      }).observe(box, { subtree: true, childList: true, attributes: true });
    });
    await take(page);
    await expect(page.getByTestId('label-news')).toHaveText(
      'Photo of the label: Check these against the photo',
    );
    await expect(model(page)).toBeFocused();
    expect(await page.evaluate(() => (window as unknown as { lost: string[] }).lost)).toEqual([]);
  });

  test('each new state is told: the focus moves again for a good read and for an unreadable label', async ({
    page,
  }) => {
    let reply = answer(READ);
    await reader(page, (route) => reply(route));
    await open(page, shared);
    const moves = await focusMoves(page);
    await take(page);
    await expect
      .poll(moves)
      .toEqual(expect.arrayContaining(['Reading the label', 'Check these against the photo']));
    reply = answer(NOTHING);
    await take(page);
    await expect.poll(moves).toContain('This label could not be read');
  });

  for (const tapped of [true, false]) {
    test(`an answer never pulls the page back: scrolled down${tapped ? ' and tapped the page' : ''}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 664 });
      const late = Promise.withResolvers<undefined>();
      await reader(page, async (route) => {
        await late.promise;
        await answer(READ)(route);
      });
      await open(page, shared);
      await take(page);
      const old = page.getByRole('heading', { name: 'Reading the label' });
      await expect(old).toBeFocused();
      const before = await scrollPast(page, panel(page), old);
      if (tapped) {
        await page.mouse.click(2, 300); // beside the form
        await expect(page.locator('body')).toBeFocused();
      }
      late.resolve(undefined);
      await expect(panel(page)).toHaveAttribute('data-phase', 'read');
      if (tapped) {
        await expect(page.getByTestId('label-news')).toHaveText(
          'Photo of the label: Check these against the photo',
        );
        await expect(page.locator('body')).toBeFocused();
      } else
        await expect(
          page.getByRole('heading', { name: 'Check these against the photo' }),
        ).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before - 2);
    });
  }

  test('switched off, the screen says nothing about photos', async ({ page }) => {
    // Chromium takes a page answered by the test for a public one, which may not call this machine's API
    await page.context().grantPermissions(['local-network-access']);
    // the settings as a deployment without this one sends them; the same length, so the stream stays whole
    await page.route(`**/jobs/${shared.requestId}/parts`, async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      expect(body).toContain('labelPhoto');
      await route.fulfill({ response, body: body.replaceAll('labelPhoto', 'labelPhot_') });
    });
    await open(page, shared);
    await expect(model(page)).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByText(/photo/i)).toHaveCount(0);
  });

  for (const look of [
    { name: '390 pixels', width: 390, height: 844, scale: 1, scheme: 'light' },
    { name: '320 pixels', ...PHONE, scale: 1, scheme: 'dark' },
    { name: '390 pixels with text at 200%', width: 390, height: 844, scale: 2, scheme: 'dark' },
  ] as const) {
    test(`the panel fits a phone: ${look.name}, ${look.scheme}`, async ({ page }) => {
      await reader(page, answer({ ...READ, model: value('W'.repeat(60)) }));
      await page.setViewportSize({ width: look.width, height: look.height });
      await page.emulateMedia({ colorScheme: look.scheme });
      await open(page, shared);
      if (look.scale !== 1) {
        await page.addStyleTag({ content: `html { font-size: ${String(look.scale * 100)}% }` });
      }
      const check = async (): Promise<void> => {
        expect(await structural(page, look.scale === 1)).toEqual([]);
        expect(await axe(page)).toEqual([]);
        // the panel and all in it; the page's own header does not fit at 200% (G-TECH-023-1)
        const wide = await panel(page).evaluate((box) => {
          const inside = [...box.querySelectorAll<HTMLElement>('*')].filter(
            (one) =>
              one.getBoundingClientRect().right > box.getBoundingClientRect().right + 0.5 ||
              // words that run out of their own box; an inline element has no box of its own
              (one.clientWidth > 0 && one.scrollWidth > one.clientWidth + 1),
          );
          const past = box.getBoundingClientRect().right > document.documentElement.clientWidth;
          return [...inside.map((one) => one.tagName), ...(past ? ['PANEL'] : [])];
        });
        expect(wide).toEqual([]);
        if (look.scale === 1) {
          const sideways = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          );
          expect(sideways).toBeLessThanOrEqual(0);
        }
      };
      await check();
      await take(page);
      await expect(panel(page)).toHaveAttribute('data-phase', 'read');
      await check();
    });
  }
});
