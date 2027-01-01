import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  type TestPrincipal,
  WEB_ORIGIN,
  api,
  checkMockedAnswer,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { PHONE, axe, structural } from '../harness/a11y-baseline.js';
import { tabTo } from '../harness/keyboard.js';
import { scrollPast } from '../harness/scroll-past.js';

/**
 * FIX-HO-023: the model and serial number from a photo of the label. Everything is the real API over
 * PostgreSQL (consent, equipment, the saved numbers) except the read itself: the E2E API has no label
 * reader, so its answer is scripted here and held to the contract. No AI provider is involved.
 */
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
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

test.beforeAll(async () => {
  await ensureFixtureZone();
});
test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

interface Home {
  readonly owner: TestPrincipal;
  readonly propertyId: string;
  readonly systemId: string;
  readonly version: number;
}

async function home(
  signInAs: (profile: 'homeowner') => Promise<TestPrincipal>,
  consent = true,
): Promise<Home> {
  const owner = await signInAs('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const system = await api<{ version: number; system: { system_id: string } }>(
    owner,
    'POST',
    `/properties/${propertyId}/systems`,
    { expected_version: 1, category_key: 'heating_cooling' },
  );
  if (system.body.data === undefined) throw new Error(`system: ${String(system.status)}`);
  if (consent) await api(owner, 'POST', '/me/consents/media_capture/grant', {});
  const { version } = system.body.data;
  return { owner, propertyId, systemId: system.body.data.system.system_id, version };
}

async function furnace({ owner, propertyId, systemId, version }: Home): Promise<string> {
  const item = await api<{ equipment: { equipment_id: string } }>(
    owner,
    'POST',
    `/properties/${propertyId}/equipment`,
    { expected_version: version, system_id: systemId, category_key: 'furnace' },
  );
  return item.body.data?.equipment.equipment_id ?? '';
}

const numbers = async ({ owner, propertyId }: Home) => {
  const list = await api<{
    equipment: { identifiers: { model: string | null; serial: string | null } }[];
  }>(owner, 'GET', `/properties/${propertyId}/equipment`);
  return list.body.data?.equipment.map(({ identifiers }) => identifiers);
};

/** Scripts the read and keeps what the page sent. */
async function reader(page: Page, reply: (route: Route) => Promise<void>) {
  const sent: { photo: string; key: string }[] = [];
  await page.route(`${API_ORIGIN}/api/v1/properties/*/equipment-label-reads`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON() as { purpose: string; photo_base64: string };
    expect(Object.keys(body).sort()).toEqual(['photo_base64', 'purpose']);
    sent.push({
      photo: body.photo_base64,
      key: route.request().headers()['idempotency-key'] ?? '',
    });
    return reply(route);
  });
  return sent;
}
const answer =
  (data: unknown, status = 200) =>
  async (route: Route): Promise<void> => {
    const body = status < 300 ? { data } : data;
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
/** Opens a page with the panel and waits until the panel knows whether photos are allowed. */
async function visit(page: Page, path: string): Promise<void> {
  const asked = page.waitForResponse(
    (response) => response.url().endsWith('/me/consents') && response.request().method() === 'GET',
  );
  await page.goto(path);
  await (await asked).finished();
}
async function take(page: Page): Promise<void> {
  const file = await photo(page); // drawn first: it also gives the panel the time to show its state
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Take a(nother)? photo/ }).click();
  await (await chooser).setFiles(file);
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
const step = (propertyId: string) => `/property/onboard/equipment?property=${propertyId}`;

test('AC-1, AC-2: an item is added with numbers from a photo, and a corrected one is saved as corrected', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const at = await home(signInAs);
  const sent = await reader(page, answer(READ));
  await visit(page, step(at.propertyId));
  await take(page);
  await expect(page.getByRole('heading', { name: 'Check these numbers' })).toBeFocused();
  await expect(page.getByAltText('The photo of your label')).toBeVisible();
  await expect(panel(page)).toContainText('Look twice');
  await expect(panel(page)).not.toContainText('Northvale'); // nothing can save a maker
  await checkAccessibility();
  // a suggestion is in no field and nowhere on the server until the person says so
  await expect(page.getByLabel('Model number (optional)')).toHaveValue('');
  expect(await numbers(at)).toEqual([]);

  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await expect(page.getByLabel('Model number (optional)')).toHaveValue('NVC-3614A');
  await expect(panel(page)).toContainText('Look twice at the serial number');
  await checkAccessibility();
  expect(await numbers(at)).toEqual([]);
  await page.getByLabel('Serial number (optional)').fill('SYN24H0071938');
  await page.getByRole('button', { name: 'Add equipment' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Furnace');
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready'); // ready for the next item
  expect(await numbers(at)).toEqual([{ model: 'NVC-3614A', serial: 'SYN24H0071938' }]);

  // one press, one read; the photo left as a smaller JPEG
  expect(sent).toHaveLength(1);
  const bytes = Buffer.from(sent[0]?.photo ?? '', 'base64');
  expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  const width = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${base64}`;
    await image.decode();
    return image.width;
  }, sent[0]?.photo ?? '');
  expect(width).toBe(2000);
});

test('AC-5 with the keyboard alone: from the permission over the photo and a correction to the added item', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs, false);
  const sent = await reader(page, answer(READ));
  await visit(page, step(at.propertyId));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const title = (name: string) => page.getByRole('heading', { name, exact: true });
  const model = page.getByLabel('Model number (optional)');
  const serial = page.getByLabel('Serial number (optional)');
  const file = await photo(page);
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
  // no mouse and no touch from here on; the first Tab starts at the top of the page
  await tabTo(page, button('Take a photo of the label'), 40);
  await page.keyboard.press('Enter');
  await expect(title('May Fixora use your photos?')).toBeFocused();
  // typing is one press away, and leads into the first field
  await tabTo(page, button('Allow photos'), 1);
  await tabTo(page, button('Type the numbers instead'), 1);
  await page.keyboard.press('Space');
  await expect(model).toBeFocused();
  // back up to the panel: nothing holds the focus
  await tabTo(page, button('Choose a photo'), 6, 'Shift+Tab');
  await tabTo(page, button('Take a photo of the label'), 1, 'Shift+Tab');
  await page.keyboard.press('Enter');
  await tabTo(page, button('Allow photos'), 1);
  await page.keyboard.press('Enter');
  await expect(title('Let the label fill this in')).toBeFocused();
  await tabTo(page, button('Take a photo of the label'), 1);
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(file);

  await expect(title('Check these numbers')).toBeFocused();
  await tabTo(page, button('Use these numbers'), 1);
  await page.keyboard.press('Space');
  await expect(title('Now in the form below')).toBeFocused();
  await tabTo(page, model);
  await tabTo(page, serial, 1);
  await page.keyboard.press('ArrowRight'); // Tab selected the whole number: go to its end
  await page.keyboard.press('Backspace');
  await page.keyboard.type('8');
  await tabTo(page, button('Add equipment'));
  expect(await numbers(at)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('added-list')).toContainText('Furnace');
  expect(await numbers(at)).toEqual([{ model: 'NVC-3614A', serial: 'SYN24H0071938' }]);
  expect(sent).toHaveLength(1);
});

test('AC-1: an item without its numbers gets them on its own page, only the missing ones', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const at = await home(signInAs);
  const equipmentId = await furnace(at);
  await reader(page, answer({ ...READ, serial_number: null }));
  await visit(page, `/property/equipment/${equipmentId}?property=${at.propertyId}`);
  const form = page.getByTestId('identify-equipment');
  await expect(form).toContainText('Add the model number and serial number');
  await take(page);
  await expect(panel(page)).toContainText('Not found on the photo');
  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toContainText('Add the serial number');
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
  await expect(form).not.toContainText('Nothing is saved yet');
  await expect(form.getByLabel('Model number')).toHaveCount(0);
  expect(await numbers(at)).toEqual([{ model: 'NVC-3614A', serial: null }]);

  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert')).toHaveText('Type a number first, or leave this for later.');
  await checkAccessibility();
  await form.getByLabel('Serial number').fill('SYN1');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0); // nothing is missing any more
  expect(await numbers(at)).toEqual([{ model: 'NVC-3614A', serial: 'SYN1' }]);
});

test('AC-3: without the consent no camera opens and nothing is sent; typing still works, and allowing is one press', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const at = await home(signInAs, false);
  const sent = await reader(page, answer(READ));
  let opened = 0;
  page.on('filechooser', () => (opened += 1));
  await visit(page, step(at.propertyId));
  await page.getByRole('button', { name: 'Take a photo of the label' }).click();
  await expect(page.getByRole('heading', { name: 'May Fixora use your photos?' })).toBeFocused();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Type the numbers instead' }).click();
  await expect(page.getByLabel('Model number (optional)')).toBeFocused();
  expect(opened).toBe(0);
  expect(sent).toHaveLength(0);

  await page.getByRole('button', { name: 'Choose a photo' }).click();
  await page.getByRole('button', { name: 'Allow photos' }).click();
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
  const consents = await api<{ consents: { consent_type: string; status: string }[] }>(
    at.owner,
    'GET',
    '/me/consents',
  );
  expect(consents.body.data?.consents).toContainEqual(
    expect.objectContaining({ consent_type: 'media_capture', status: 'GRANTED' }),
  );
  await take(page);
  await expect(panel(page)).toHaveAttribute('data-phase', 'read');
  expect(sent).toHaveLength(1);
});

test('AC-4: every failed read keeps what was typed and leads on; none is sent twice by itself', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const at = await home(signInAs);
  let reply = answer(NOTHING);
  const sent = await reader(page, (route) => reply(route));
  await visit(page, step(at.propertyId));
  await page.getByLabel('Model number (optional)').fill('TYPED-1');
  const endings: readonly [string, typeof reply][] = [
    ['We could not read this label', answer(NOTHING)],
    ['No number found on this photo', answer({ ...READ, model: null, serial_number: null })],
    ['This picture cannot be used', refusal('DIAGNOSIS_LABEL_PHOTO_REFUSED', 422)],
    ['The photo could not be read this time', refusal('DIAGNOSIS_LABEL_READ_FAILED', 502)],
    // refused by the server although the browser is connected: 503 is repeated for other operations
    ['The photo could not be read this time', refusal('DIAGNOSIS_LABEL_CHECK_UNAVAILABLE', 503)],
    // the server cannot count reads just now, so it takes no photo (FIX-DIAG-013 D-49)
    ['The photo could not be read this time', refusal('RATE_LIMIT_UNAVAILABLE', 503)],
    ['You are offline', (route) => route.abort('connectionreset')],
    ['Too many photos for now', refusal('RATE_LIMITED', 429)],
    ['No more photos today', refusal('DIAGNOSIS_LABEL_DAY_LIMIT_REACHED', 429)],
  ];
  for (const [title, ending] of endings) {
    reply = ending;
    sent.length = 0;
    await take(page);
    await expect(page.getByRole('heading', { name: title })).toBeFocused();
    await expect(page.getByLabel('Model number (optional)')).toHaveValue('TYPED-1');
    await checkAccessibility();
    await page.waitForTimeout(700); // longer than the shared client's first repeat
    expect(sent, title).toHaveLength(1);
    if (title === 'You are offline') {
      // "Try again" is the person's own press: the same photo, as a new read with a new key
      reply = answer(NOTHING);
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(
        page.getByRole('heading', { name: 'We could not read this label' }),
      ).toBeVisible();
      expect(sent).toHaveLength(2);
      expect(sent[1]?.photo).toBe(sent[0]?.photo);
      expect(sent[1]?.key).not.toBe(sent[0]?.key);
    }
    if (title === 'Too many photos for now' || title === 'No more photos today') {
      await page.getByRole('button', { name: 'Type the numbers instead' }).click();
      await expect(page.getByLabel('Model number (optional)')).toBeFocused();
    }
  }
  // a file that is no picture never leaves the phone
  sent.length = 0;
  await page
    .getByTestId('label-library')
    .setInputFiles({ name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') });
  await expect(page.getByRole('heading', { name: 'This picture cannot be used' })).toBeVisible();
  expect(sent).toHaveLength(0);
});

test('AC-4: a read that never answers ends by itself, was sent once and keeps what was typed', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  await page.clock.install();
  const sent = await reader(page, () => new Promise<void>(() => undefined)); // the server is silent
  await visit(page, step(at.propertyId));
  await page.getByLabel('Model number (optional)').fill('TYPED-1');
  await take(page);
  await expect.poll(() => sent.length).toBe(1);
  await expect(panel(page)).toHaveAttribute('data-phase', 'reading');
  await page.clock.fastForward(16_000); // the shared client waits 15 seconds
  await expect(
    page.getByRole('heading', { name: 'The photo could not be read this time' }),
  ).toBeFocused();
  await page.clock.fastForward(16_000); // no repeat, however long the person waits
  await page.waitForTimeout(300);
  expect(sent).toHaveLength(1);
  await expect(page.getByLabel('Model number (optional)')).toHaveValue('TYPED-1');
});

test('not available: the offer goes away and the step is finished by typing', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const at = await home(signInAs);
  await reader(page, refusal('DIAGNOSIS_LABEL_READING_NOT_AVAILABLE', 503));
  await visit(page, step(at.propertyId));
  await take(page);
  await expect(panel(page)).toHaveText(
    'Photos of labels cannot be read right now. Please type the numbers.',
  );
  await expect(panel(page)).toBeFocused();
  await expect(page.getByRole('button', { name: /photo/i })).toHaveCount(0);
  await checkAccessibility();
  await page.getByLabel('Model number (optional)').fill('TYPED-2');
  await page.getByRole('button', { name: 'Add equipment' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Furnace');
  expect(await numbers(at)).toEqual([{ model: 'TYPED-2', serial: null }]);
});

test('cancelling or leaving ends the wait: a late answer changes nothing, and coming back starts fresh', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  let late = Promise.withResolvers<undefined>();
  await reader(page, async (route) => {
    await late.promise;
    await answer(READ)(route).catch(() => undefined); // nobody waits for it any more
  });
  await visit(page, step(at.propertyId));
  await take(page);
  await expect(page.getByRole('heading', { name: 'Reading the label' })).toBeFocused();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
  late.resolve(undefined);
  await page.waitForTimeout(500);
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
  late = Promise.withResolvers<undefined>();
  await take(page);
  await page.goto('/home');
  late.resolve(undefined);
  await visit(page, step(at.propertyId));
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
  await expect(page.getByLabel('Model number (optional)')).toHaveValue('');
});

test('a late answer leaves the person in the field they are typing in, and is announced', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  let late = Promise.withResolvers<undefined>();
  let reply = answer(READ);
  await reader(page, async (route) => {
    await late.promise;
    await reply(route);
  });
  await visit(page, step(at.propertyId));
  const model = page.getByLabel('Model number (optional)');
  const news = page.getByTestId('label-news');
  await take(page);
  await model.focus();
  await page.keyboard.type('ABC');
  late.resolve(undefined);
  await expect(panel(page)).toHaveAttribute('data-phase', 'read');
  await expect(news).toHaveText('Photo of the label: Check these numbers');
  await page.keyboard.type('DEF');
  await expect(model).toBeFocused();
  await expect(model).toHaveValue('ABCDEF');

  // what was typed is kept, and the panel says so before the press
  await expect(panel(page)).toContainText('Your form keeps “ABCDEF”');
  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await expect(model).toHaveValue('ABCDEF');
  await expect(page.getByLabel('Serial number (optional)')).toHaveValue('SYN24H0071936');
  await expect(page.getByRole('heading', { name: 'Now in the form below' })).toBeFocused();
  await expect(news).toBeEmpty(); // the focus tells it already

  // a better photo may replace what a photo filled in; emptying a field makes room too
  reply = answer({ ...READ, serial_number: value('SYN24H0071938') });
  await model.fill('');
  await take(page);
  await expect(panel(page)).toHaveAttribute('data-phase', 'read');
  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await expect(model).toHaveValue('NVC-3614A');
  await expect(page.getByLabel('Serial number (optional)')).toHaveValue('SYN24H0071938');

  late = Promise.withResolvers<undefined>();
  reply = refusal('DIAGNOSIS_LABEL_READING_NOT_AVAILABLE', 503);
  await take(page);
  await model.focus();
  late.resolve(undefined);
  await expect(news).toHaveText(/cannot be read right now/);
  await expect(model).toBeFocused();
});

test('a field tapped the moment the panel changes keeps the focus: the panel never takes it back', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  await reader(page, answer(READ));
  await visit(page, step(at.propertyId));
  // the quickest person there can be: in the field at once when the photo is on the page
  await page.getByLabel('Model number (optional)').evaluate((field) => {
    const box = document.querySelector('[data-testid="label-photo"]')?.parentElement;
    if (box === null || box === undefined) throw new Error('no panel');
    const lost: string[] = [];
    Object.assign(window, { lost });
    field.addEventListener('blur', () => lost.push('the field lost the focus'));
    new MutationObserver((_, observer) => {
      if (box.querySelector('[data-phase="reading"] img') === null) return;
      observer.disconnect();
      (field as HTMLElement).focus();
    }).observe(box, { subtree: true, childList: true, attributes: true });
  });
  await take(page);
  await expect(page.getByTestId('label-news')).toHaveText(
    'Photo of the label: Check these numbers',
  );
  await expect(page.getByLabel('Model number (optional)')).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { lost: string[] }).lost)).toEqual([]);
});

test('each new state is told: the focus moves again for a good read and for an unreadable label', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  let reply = answer(READ);
  await reader(page, (route) => reply(route));
  await visit(page, step(at.propertyId));
  const moves = await focusMoves(page);
  await take(page);
  await expect
    .poll(moves)
    .toEqual(expect.arrayContaining(['Reading the label', 'Check these numbers']));
  reply = answer(NOTHING);
  await take(page);
  await expect.poll(moves).toContain('We could not read this label');
});

for (const tapped of [true, false]) {
  test(`an answer never pulls the page back: scrolled down${tapped ? ' and tapped the page' : ''}`, async ({
    page,
    signInAs,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    const at = await home(signInAs);
    const late = Promise.withResolvers<undefined>();
    await reader(page, async (route) => {
      await late.promise;
      await answer(READ)(route);
    });
    await visit(page, step(at.propertyId));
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
        'Photo of the label: Check these numbers',
      );
      await expect(page.locator('body')).toBeFocused();
    } else await expect(page.getByRole('heading', { name: 'Check these numbers' })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before - 2);
  });
}

test('a number from a photo that the person corrected survives the next photo', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  let reply = answer(READ);
  await reader(page, (route) => reply(route));
  await visit(page, step(at.propertyId));
  const model = page.getByLabel('Model number (optional)');
  const serial = page.getByLabel('Serial number (optional)');
  await take(page);
  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await serial.fill('SYN24H0071930');
  reply = answer({ ...READ, model: value('NVC-3614B'), serial_number: value('SYN24H0071938') });
  await take(page);
  await expect(panel(page)).toContainText('Your form keeps “SYN24H0071930”');
  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await expect(serial).toHaveValue('SYN24H0071930');
  await expect(model).toHaveValue('NVC-3614B'); // untouched since the first photo, so replaced

  // changed and put back by hand: it is the person's now, also when it reads as the photo did
  await model.fill('NVC-3614');
  await model.fill('NVC-3614B');
  reply = answer({ ...READ, model: value('NVC-3614C') });
  await take(page);
  await expect(panel(page)).toContainText('Your form keeps “NVC-3614B”');
  await expect(page.getByRole('button', { name: 'Use these numbers' })).toHaveCount(0); // both are theirs
  await expect(model).toHaveValue('NVC-3614B');
});

test('the type of equipment may change while the label is read: the choice and the numbers both hold', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  const late = Promise.withResolvers<undefined>();
  await reader(page, async (route) => {
    await late.promise;
    await answer(READ)(route);
  });
  await visit(page, step(at.propertyId));
  await take(page);
  const kind = page.getByLabel('Type of equipment');
  await kind.focus();
  await kind.selectOption('air_conditioner');
  late.resolve(undefined);
  await expect(panel(page)).toHaveAttribute('data-phase', 'read');
  await expect(kind).toBeFocused();
  await expect(kind).toHaveValue('air_conditioner');
  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await page.getByRole('button', { name: 'Add equipment' }).click();
  await expect(page.getByTestId('added-list')).toContainText('Equipment: Air conditioner');
  await expect(page.getByTestId('added-list').getByText(/^Equipment:/)).toHaveCount(1);
  expect(await numbers(at)).toEqual([{ model: 'NVC-3614A', serial: 'SYN24H0071936' }]);
});

test('AC-3: a consent withdrawn while the page is open is asked for again, by the real API', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  // no scripted reader: the API refuses for the missing consent before it needs one
  const refused: number[] = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/equipment-label-reads')) refused.push(response.status());
  });
  let opened = 0;
  await visit(page, step(at.propertyId));
  await expect(panel(page)).toContainText('An AI service reads the numbers from your photo.');
  await take(page);
  await expect(panel(page)).toHaveAttribute('data-phase', 'not_available'); // allowed, but no reader here
  await visit(page, step(at.propertyId));
  await api(at.owner, 'POST', '/me/consents/media_capture/withdraw', {});
  await page.getByLabel('Model number (optional)').fill('TYPED-3');
  await take(page);
  await expect(page.getByRole('heading', { name: 'May Fixora use your photos?' })).toBeFocused();
  await expect(page.getByLabel('Model number (optional)')).toHaveValue('TYPED-3');
  expect(refused).toEqual([503, 403]);
  // from here on no camera opens until the person allows it again
  page.on('filechooser', () => (opened += 1));
  await page.getByRole('button', { name: 'Type the numbers instead' }).click();
  await page.getByRole('button', { name: 'Take a photo of the label' }).click();
  await expect(panel(page)).toHaveAttribute('data-phase', 'consent');
  expect(opened).toBe(0);
  await page.getByRole('button', { name: 'Allow photos' }).click();
  await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
  expect(refused).toHaveLength(2);
});

test('once one number is saved and the next one fails, the panel no longer says that nothing is saved', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  let reply = answer(READ);
  await reader(page, (route) => reply(route));
  await page.route(
    `${API_ORIGIN}/api/v1/properties/*/equipment/*/identification`,
    async (route) => {
      const second = route.request().postData()?.includes('SYN24H0071936') === true;
      await (second ? route.abort('connectionreset') : route.continue());
    },
  );
  const equipmentId = await furnace(at);
  for (const [path, save, again] of [
    [`/property/equipment/${equipmentId}?property=${at.propertyId}`, 'Save', 'Save'],
    [step(at.propertyId), 'Add equipment', 'Save the serial number'],
  ] as const) {
    reply = answer(READ);
    await visit(page, path);
    await take(page);
    await page.getByRole('button', { name: 'Use these numbers' }).click();
    await expect(panel(page)).toContainText('Nothing is saved yet');
    await page.getByRole('button', { name: save, exact: true }).click();
    await expect(panel(page)).toHaveAttribute('data-phase', 'ready');
    await expect(page.getByText('Nothing is saved yet')).toHaveCount(0);
    await expect(page.getByLabel(/^Serial number/)).toHaveValue('SYN24H0071936'); // still to be saved
    // a better photo: the sentence stays away, and its number goes to the same item
    reply = answer({ ...READ, serial_number: value('SYN24H0071938', 'UNSURE') });
    await take(page);
    await page.getByRole('button', { name: 'Use these numbers' }).click();
    await expect(panel(page)).toContainText('Look twice at the serial number');
    await expect(page.getByText('Nothing is saved yet')).toHaveCount(0);
    await page.getByRole('button', { name: again, exact: true }).click();
    if (save === 'Save') await expect(page.getByTestId('identify-equipment')).toHaveCount(0);
    else {
      await expect(page.getByLabel(/^Serial number/)).toHaveValue('');
      await take(page); // the next item: nothing of it is saved
      await page.getByRole('button', { name: 'Use these numbers' }).click();
      await expect(panel(page)).toContainText('Nothing is saved yet');
    }
  }
  expect(await numbers(at)).toEqual([
    { model: 'NVC-3614A', serial: 'SYN24H0071938' },
    { model: 'NVC-3614A', serial: 'SYN24H0071938' },
  ]);
});

test('the next number is saved with the version of the first one, also before the page has read the item again', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  const equipmentId = await furnace(at);
  await visit(page, `/property/equipment/${equipmentId}?property=${at.propertyId}`);
  const reread = Promise.withResolvers<undefined>();
  await page.route(`${API_ORIGIN}/api/v1/properties/*/equipment/*`, async (route) => {
    if (route.request().method() === 'GET') await reread.promise;
    await route.continue();
  });
  const form = page.getByTestId('identify-equipment');
  await form.getByLabel('Model number').fill('FX-1');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByLabel('Model number')).toHaveValue('');
  await form.getByLabel('Serial number').fill('SN-1');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByLabel('Serial number')).toHaveValue('');
  await expect(page.locator('section.state')).toHaveCount(0);
  expect(await numbers(at)).toEqual([{ model: 'FX-1', serial: 'SN-1' }]);
  reread.resolve(undefined);
  await expect(form).toHaveCount(0);
});

test('a save refused because the home changed elsewhere is saved by the next press', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  const equipmentId = await furnace(at);
  await visit(page, `/property/equipment/${equipmentId}?property=${at.propertyId}`);
  const elsewhere = await api(at.owner, 'POST', `/properties/${at.propertyId}/systems`, {
    expected_version: at.version + 1,
    category_key: 'plumbing',
  });
  expect(elsewhere.status).toBe(201);
  const form = page.getByTestId('identify-equipment');
  await form.getByLabel('Model number').fill('FX-1');
  const reread = page.waitForResponse(
    (response) =>
      response.url().includes(`/equipment/${equipmentId}`) && response.request().method() === 'GET',
  );
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.locator('[data-state="conflict"]')).toBeVisible();
  await expect(form.getByLabel('Model number')).toHaveValue('FX-1');
  expect(await numbers(at)).toEqual([{ model: null, serial: null }]);
  await (await reread).finished();
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toContainText('Add the serial number');
  expect(await numbers(at)).toEqual([{ model: 'FX-1', serial: null }]);
});

test('after a try whose reply was lost, the panel does not claim that nothing is saved', async ({
  page,
  signInAs,
}) => {
  const at = await home(signInAs);
  await reader(page, answer(READ));
  await page.route(
    `${API_ORIGIN}/api/v1/properties/*/equipment/*/identification`,
    async (route) => {
      if (route.request().method() === 'POST') await route.fetch(); // saved, and nobody hears of it
      await route.abort('connectionreset');
    },
  );
  const equipmentId = await furnace(at);
  for (const [path, save] of [
    [`/property/equipment/${equipmentId}?property=${at.propertyId}`, 'Save'],
    [step(at.propertyId), 'Add equipment'],
  ] as const) {
    await visit(page, path);
    await take(page);
    await page.getByRole('button', { name: 'Use these numbers' }).click();
    await expect(panel(page)).toContainText('Nothing is saved yet');
    await page.getByRole('button', { name: save, exact: true }).click();
    await expect(page.locator('section.state')).toBeVisible();
    await expect(page.getByText('Nothing is saved yet')).toHaveCount(0);
    if (save === 'Save') await expect(page.getByRole('button', { name: save })).toBeFocused();
  }
  // the reply to adding the item is the one that is lost: the numbers stay in the panel's care
  await page.route(`${API_ORIGIN}/api/v1/properties/*/equipment`, (route) =>
    route.request().method() === 'POST' ? route.abort('connectionreset') : route.continue(),
  );
  await visit(page, step(at.propertyId));
  await take(page);
  await page.getByRole('button', { name: 'Use these numbers' }).click();
  await expect(panel(page)).toContainText('Nothing is saved yet');
  await page.getByRole('button', { name: 'Add equipment', exact: true }).click();
  await expect(page.locator('section.state')).toBeVisible();
  await expect(panel(page)).toHaveAttribute('data-phase', 'used');
  await expect(page.getByText('Nothing is saved yet')).toHaveCount(0);
});

test('switched off, the page says nothing about photos', async ({ page, signInAs }) => {
  const at = await home(signInAs);
  // Chromium takes a page answered by the test for a public one, which may not call this machine's API
  await page.context().grantPermissions(['local-network-access']);
  // the settings as a deployment without this one sends them; the same length, so the stream stays whole
  await page.route(`**${step(at.propertyId)}`, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    expect(body).toContain('labelPhoto');
    await route.fulfill({ response, body: body.replaceAll('labelPhoto', 'labelPhot_') });
  });
  await page.goto(step(at.propertyId));
  await expect(page.getByLabel('Model number (optional)')).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByText(/photo/i)).toHaveCount(0);
});

for (const look of [
  { name: '390 pixels', width: 390, height: 844, scale: 1, scheme: 'light' },
  { name: '320 pixels', ...PHONE, scale: 1, scheme: 'dark' },
  { name: '390 pixels with text at 200%', width: 390, height: 844, scale: 2, scheme: 'dark' },
] as const) {
  test(`the panel fits a phone: ${look.name}, ${look.scheme}`, async ({ page, signInAs }) => {
    const at = await home(signInAs);
    const long = value('W'.repeat(60));
    await reader(page, answer({ ...READ, model: long }));
    await page.setViewportSize({ width: look.width, height: look.height });
    await page.emulateMedia({ colorScheme: look.scheme });
    await visit(page, step(at.propertyId));
    await expect(panel(page)).toBeVisible();
    if (look.scale !== 1) {
      await page.addStyleTag({ content: `html { font-size: ${String(look.scale * 100)}% }` });
    }
    const check = async (): Promise<void> => {
      expect(await structural(page, look.scale === 1)).toEqual([]);
      expect(await axe(page)).toEqual([]);
      const wide = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide).toBeLessThanOrEqual(0);
    };
    await check();
    await take(page);
    await expect(panel(page)).toHaveAttribute('data-phase', 'read');
    await check();
    // the item is added, its serial number is not: the unfinished item, with a long number
    await page.route(
      `${API_ORIGIN}/api/v1/properties/*/equipment/*/identification`,
      async (route) => {
        const second = route.request().postData()?.includes('SYN24H0071936') === true;
        await (second ? route.abort('connectionreset') : route.continue());
      },
    );
    await page.getByRole('button', { name: 'Use these numbers' }).click();
    await page.getByRole('button', { name: 'Add equipment', exact: true }).click();
    await expect(page.getByTestId('unfinished')).toContainText('W'.repeat(60));
    await check();
  });
}
