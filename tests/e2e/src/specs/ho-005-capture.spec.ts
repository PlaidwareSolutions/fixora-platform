import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  STORAGE_ORIGIN,
  WEB_ORIGIN,
  api,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  expireStorageLinks,
  refuseStorage,
  scriptSafety,
  storedObjects,
  test,
} from '../harness/index.js';
import { film } from '../harness/film.js';
import { largeTextProblems } from '../harness/large-text.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-005 against the real API composition: the real Authorizer, PostgreSQL, the real consent
 * ledger behind the upload gate, a loopback object store a browser can reach (it refuses and
 * expires links like R2), and a fake camera and microphone stream. Every consent, people-in-frame
 * and guidance text on the screens is the server's draft; the media limits are E2E test data.
 */
const FILE_NAME = 'zq-private-name.webm';
const PEOPLE_KEY = 'people_in_frame_agreed';

interface CaseData {
  readonly diagnostic_case_id: string;
  readonly version: number;
  readonly intake_answers: readonly { question_key: string; answer: unknown }[];
  readonly media: readonly { asset_id: string; verified: boolean; processing_status: string }[];
}

test.beforeAll(async () => {
  await ensureFixtureZone();
});
test.afterEach(async () => {
  await scriptSafety('unresolved');
  await refuseStorage(0);
});

async function newCase(principal: TestPrincipal): Promise<string> {
  const householdId = await createHouseholdFor(principal);
  const propertyId = await createPropertyFor(principal, householdId);
  const made = await api<CaseData>(principal, 'POST', '/diagnostics', { property_id: propertyId });
  if (made.status !== 201) throw new Error(`create case answered ${String(made.status)}`);
  return made.body.data?.diagnostic_case_id ?? '';
}

const readCase = async (principal: TestPrincipal, caseId: string): Promise<CaseData> => {
  const answer = await api<CaseData>(principal, 'GET', `/diagnostics/${caseId}`);
  if (answer.body.data === undefined) throw new Error('case not readable');
  return answer.body.data;
};

async function grantConsent(principal: TestPrincipal, narration = false): Promise<void> {
  await api(principal, 'POST', '/me/consents/media_capture/grant', {});
  if (narration) await api(principal, 'POST', '/me/consents/audio_narration/grant', {});
}

async function confirmPeople(principal: TestPrincipal, caseId: string): Promise<void> {
  const current = await readCase(principal, caseId);
  const done = await api(principal, 'POST', `/diagnostics/${caseId}/intake-answers`, {
    expected_version: current.version,
    question_key: PEOPLE_KEY,
    answer: true,
  });
  if (done.status !== 200) throw new Error(`confirm answered ${String(done.status)}`);
}

/** A ready-to-capture case: consent granted and people confirmed through the API. */
async function ready(
  signInAs: (profile: 'homeowner') => Promise<TestPrincipal>,
  options: { narration?: boolean } = {},
) {
  const principal = await signInAs('homeowner');
  const caseId = await newCase(principal);
  await grantConsent(principal, options.narration === true);
  await confirmPeople(principal, caseId);
  return { principal, caseId };
}

const file = (name = FILE_NAME, type = 'video/webm', size = 2048) => ({
  name,
  mimeType: type,
  buffer: film(size),
});

/** Records every request, console line and navigation of a page. */
function watch(page: Page) {
  const requests: { url: string; body: string }[] = [];
  const consoleLines: string[] = [];
  page.on('request', (request) => {
    requests.push({ url: request.url(), body: request.postData() ?? '' });
  });
  page.on('console', (message) => consoleLines.push(message.text()));
  return { requests, consoleLines };
}

async function constraintsSeen(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __constraints: unknown[] };
    w.__constraints = [];
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (constraints) => {
      w.__constraints.push(constraints);
      // this machine has no audio input and headless Chromium waits for one forever, so a request
      // for audio alone is answered with a silent synthetic stream; the app code is unchanged
      if (constraints?.audio === true && constraints.video === false) {
        const context = new AudioContext();
        return Promise.resolve(context.createMediaStreamDestination().stream);
      }
      return original(constraints);
    };
  });
}

/** Chosen files stay on the device until the case is sent; this sends them ahead of it. */
const uploadNow = (page: Page) => page.getByRole('button', { name: 'Upload now' }).click();

const received = (page: Page) => page.getByTestId('asset-state').filter({ hasText: 'Received' });

test('AC-01 to AC-04, AC-07, AC-10: consent, people, record on the fake camera, upload, send last', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await newCase(principal);
  const seen = watch(page);
  await constraintsSeen(page);

  await page.goto(`/diagnose/capture?case=${caseId}`);
  // the server check ran before anything opened; no active policy is a review: its wording, no all-clear
  const notice = page.getByTestId('safety-notice');
  await expect(notice).toHaveAttribute('data-outcome', 'review');
  await expect(notice.getByTestId('outcome-notice')).toContainText(
    /No result is shown for this case until a person has reviewed it.*\(Placeholder\)$/,
  );
  // the server's texts say so themselves; the app adds no second mark
  await expect(page.getByTestId('not-for-release')).toHaveCount(0);
  // consent comes first, with the server's purpose text, and the camera is not offered yet
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  await expect(page.getByTestId('consent-audio-purpose')).toContainText(
    'The final wording of both choices is being prepared. (Placeholder)',
  );
  await expect(page.getByRole('button', { name: 'Open the camera' })).toHaveCount(0);
  await checkAccessibility();
  await page.getByLabel(/Allow Fixora to take in photos and video/).check();
  await page.getByRole('button', { name: 'Continue' }).click();

  // people in frame: the server's text; nothing is recorded until the person confirms
  await expect(page.getByRole('heading', { name: 'People in the picture' })).toBeFocused();
  // the consent is recorded with the wording set and version the person read
  const recorded = await api<{
    history: { consent_type: string; policy_or_terms_version?: string }[];
  }>(principal, 'GET', '/me/consents/history');
  expect(
    recorded.body.data?.history.find((entry) => entry.consent_type === 'media_capture')
      ?.policy_or_terms_version,
  ).toBe('capture-placeholder-not-for-release/2');
  expect((await readCase(principal, caseId)).intake_answers).toEqual([]);
  await checkAccessibility();
  await page.getByLabel('I confirm').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  // AC-03: recorded with the case before the first asset
  const before = await readCase(principal, caseId);
  expect(before.intake_answers).toContainEqual({ question_key: PEOPLE_KEY, answer: true });
  expect(before.media).toEqual([]);
  await expect(page.getByTestId('guidance').locator('li').last()).toContainText('(Placeholder)');
  await expect(page.getByRole('button', { name: 'Record spoken narration' })).toHaveCount(0);
  await checkAccessibility();

  // record a short clip on the fake camera
  await page.getByRole('button', { name: 'Open the camera' }).click();
  await expect(page.getByTestId('viewfinder')).toBeVisible();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  expect((await storedObjects()).count).toBe(1);
  const after = await readCase(principal, caseId);
  expect(after.media.filter((m) => m.verified)).toHaveLength(1);
  await checkAccessibility();

  // AC-02: the microphone was never asked for, because narration was never consented
  const constraints = await page.evaluate(
    () => (window as unknown as { __constraints: { audio?: unknown }[] }).__constraints,
  );
  expect(constraints.length).toBeGreaterThan(0);
  expect(constraints.every((c) => c.audio === false)).toBe(true);

  // submit is the last step and happens once, even on a double press
  const send = page.getByRole('button', { name: 'Send my case' });
  await send.dblclick();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your case was sent' })).toBeFocused();
  expect(seen.requests.filter((r) => r.url.endsWith('/submit'))).toHaveLength(1);
  // the server's wording for the returned outcome (review): not a stop, not an all-clear
  await expect(page.getByTestId('capture-sent')).toHaveAttribute('data-outcome', 'review');
  await expect(page.getByTestId('capture-sent')).not.toHaveAttribute('role', 'alert');
  await checkAccessibility();
  await page.getByRole('link', { name: 'See progress' }).click();
  // the progress screen of FIX-HO-006: a case just sent reads as received, from the server
  await expect(page.getByTestId('status-live')).toHaveAttribute('data-step', 'RECEIVED');
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);

  // AC-07: no link, key or name in any URL, console line or API request
  const storageCalls = seen.requests.filter((r) => r.url.startsWith(STORAGE_ORIGIN));
  expect(storageCalls.length).toBeGreaterThan(0);
  const outside = seen.requests.filter((r) => !r.url.startsWith(STORAGE_ORIGIN));
  for (const request of outside) {
    expect(request.url).not.toContain(STORAGE_ORIGIN);
    expect(request.body).not.toContain(STORAGE_ORIGIN);
    expect(request.body).not.toContain('upload');
  }
  for (const line of seen.consoleLines) {
    expect(line).not.toContain(STORAGE_ORIGIN);
    expect(line).not.toContain('/upload/');
  }
  expect(page.url()).not.toContain('upload');
  expect(page.url()).not.toContain(STORAGE_ORIGIN);
});

test('AC-02: with the audio narration consent the microphone is asked for, and the narration uploads as audio', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs, { narration: true });
  await constraintsSeen(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByRole('button', { name: 'Record spoken narration' }).click();
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: 'Stop narration' }).click();
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  const constraints = await page.evaluate(
    () => (window as unknown as { __constraints: { audio?: unknown }[] }).__constraints,
  );
  expect(constraints.some((c) => c.audio === true)).toBe(true);
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
});

test('AC-01: declining stops with the server sentence and grants nothing; withdrawing blocks the next request', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await newCase(principal);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByRole('button', { name: 'No thanks' }).click();
  await expect(page.getByTestId('declined-notice')).toContainText('(Placeholder)');
  const consents = await api<{ consents: { consent_type: string; status: string }[] }>(
    principal,
    'GET',
    '/me/consents',
  );
  expect(
    consents.body.data?.consents.find((c) => c.consent_type === 'media_capture')?.status,
  ).not.toBe('GRANTED');
  // without consent the server refuses a link
  const refused = await api(principal, 'POST', `/diagnostics/${caseId}/media/upload-requests`, {
    content_type: 'video/webm',
    size_bytes: 100,
    purpose: 'diagnostic_original',
  });
  expect(refused.body.error?.code).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');

  // grant, confirm, then withdraw on the page: back at the consent step, and the server refuses again
  await grantConsent(principal);
  await confirmPeople(principal, caseId);
  await page.reload();
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  const again = await api(principal, 'POST', `/diagnostics/${caseId}/media/upload-requests`, {
    content_type: 'video/webm',
    size_bytes: 100,
    purpose: 'diagnostic_original',
  });
  expect(again.body.error?.code).toBe('DIAGNOSIS_MEDIA_CONSENT_REQUIRED');
});

test('a refused step of a case that is open is said as it is, with the way back to it', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await newCase(principal);
  await page.route(/\/me\/consents\/[^/]+\/grant$/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 403,
          headers: {
            'access-control-allow-origin': WEB_ORIGIN,
            'access-control-expose-headers': 'x-correlation-id',
            'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
          },
          json: {
            error: { code: 'AUTHORIZATION_DENIED', message: 'x', retryable: false, details: {} },
          },
        })
      : route.fallback(),
  );
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByRole('checkbox').first().check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Start a diagnosis first' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
});

test('a reload keeps the place: consent and the people confirmation come from the server', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
});

test('AC-09: a refused camera explains and offers file selection, and the upload still works', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(Object.assign(new Error('refused'), { name: 'NotAllowedError' }));
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByRole('button', { name: 'Open the camera' }).click();
  await expect(page.getByTestId('camera-denied')).toBeVisible();
  await checkAccessibility();
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
});

test('local validation uses the limits the server returned: a type or size over them is refused with nothing sent', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  const seen = watch(page);
  const stored = (await storedObjects()).count;
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await page.getByLabel('Choose photos or video').setInputFiles(file('a.mp4', 'video/mp4'));
  await expect(page.getByTestId('refusals').locator('li')).toHaveText([
    'That kind of file is not accepted.',
  ]);
  await page
    .getByLabel('Choose photos or video')
    .setInputFiles(file('b.webm', 'video/webm', 5_000_001));
  // only what was chosen last is spoken of
  await expect(page.getByTestId('refusals').locator('li')).toHaveText([
    'That file is too large to add here.',
  ]);
  expect(seen.requests.filter((r) => r.url.includes('/media/upload-requests'))).toHaveLength(0);
  expect((await storedObjects()).count).toBe(stored);
});

test('AC-05: a refused store is retried and replaced; the case ends with one verified asset and none unfinished', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  const stored = (await storedObjects()).count;
  // two refusals fail the first link twice, so a new asset and link are used (the old one is abandoned)
  await refuseStorage(2);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  expect((await storedObjects()).count).toBe(stored + 1);
  const data = await readCase(principal, caseId);
  expect(data.media.filter((m) => m.verified)).toHaveLength(1);
  expect(data.media.filter((m) => !m.verified && m.processing_status !== 'REJECTED')).toHaveLength(
    0,
  );
  expect(seen.requests.filter((r) => r.url.includes('/media/upload-requests')).length).toBe(2);
  expect(seen.requests.filter((r) => r.url.includes('/abandon')).length).toBe(1);
  // the failed sends were three attempts on two links, and the file name never left the page
  for (const request of seen.requests) {
    expect(request.url).not.toContain(FILE_NAME);
    expect(request.body).not.toContain(FILE_NAME);
  }
});

test('AC-05: a link that expired on its way is never sent again; a new link and asset take its place', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  const putUrls: string[] = [];
  let expired = false;
  await page.route(`${STORAGE_ORIGIN}/**`, async (route) => {
    if (route.request().method() === 'PUT') {
      putUrls.push(route.request().url());
      if (!expired) {
        expired = true;
        await expireStorageLinks();
      }
    }
    await route.continue();
  });
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  expect(new Set(putUrls).size).toBe(2);
  const last = putUrls.at(-1);
  expect(putUrls.filter((url) => url === last)).toHaveLength(1);
  const data = await readCase(principal, caseId);
  expect(data.media.filter((m) => m.verified)).toHaveLength(1);
  expect(data.media.filter((m) => !m.verified && m.processing_status !== 'REJECTED')).toHaveLength(
    0,
  );
});

test('AC-06: an upload the store never received is not shown as received, and is sent again', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  const before = (await storedObjects()).count;
  let swallowed = false;
  await page.route(`${STORAGE_ORIGIN}/**`, async (route) => {
    if (route.request().method() === 'PUT' && !swallowed) {
      swallowed = true;
      // a success answer with CORS headers, but the object is not stored
      await route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*' },
        body: '',
      });
      return;
    }
    await route.continue();
  });
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  expect((await storedObjects()).count).toBe(before + 1);
});

test('offline mid-upload: a visible failed state with Resume; back online it finishes without a second asset', async ({
  page,
  context,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByTestId('offline-note')).toBeVisible();
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(page.getByTestId('asset-reason')).toContainText('offline', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Send my case' })).toBeDisabled();
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(received(page)).toHaveCount(1);
  const data = await readCase(principal, caseId);
  expect(data.media.filter((m) => m.verified)).toHaveLength(1);
  expect(data.media.filter((m) => !m.verified && m.processing_status !== 'REJECTED')).toHaveLength(
    0,
  );
});

test('a failed asset never loops: help is offered, and an unfinished asset left by a reload is removed on the page', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await refuseStorage(10);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(page.getByTestId('asset-reason')).toContainText('several tries', {
    timeout: 20_000,
  });
  await expect(page.getByRole('link', { name: 'Ask for help' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send my case' })).toBeDisabled();
  // the page is reloaded: the file is gone, the server still holds an unfinished asset
  await page.reload();
  await expect(page.getByTestId('unfinished')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Send my case' })).toBeDisabled();
  await page.getByRole('button', { name: 'Remove it' }).click();
  await expect(page.getByTestId('unfinished')).toHaveCount(0);
  const data = await readCase(principal, caseId);
  expect(data.media.filter((m) => !m.verified && m.processing_status !== 'REJECTED')).toHaveLength(
    0,
  );
});

test('a server deny is the stop: the camera never opens and the upload link is refused', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await scriptSafety('deny');
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const stop = page.getByTestId('outcome-stop');
  await expect(stop).toBeVisible();
  await expect(stop).toHaveAttribute('role', 'alert');
  await expect(page.getByRole('button', { name: 'Open the camera' })).toHaveCount(0);
  await expect(page.getByLabel('Choose photos or video')).toHaveCount(0);
  const refused = await api(principal, 'POST', `/diagnostics/${caseId}/media/upload-requests`, {
    content_type: 'video/webm',
    size_bytes: 100,
    purpose: 'diagnostic_original',
  });
  expect(refused.body.error?.code).toBe('DIAGNOSIS_SAFETY_CHECK_DENIED');
});

test('the page allows the storage origin and no other in connect-src, and the camera to itself only', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  const response = await page.goto(`/diagnose/capture?case=${caseId}`);
  const csp = response?.headers()['content-security-policy'] ?? '';
  const connect = csp.split('; ').find((d) => d.startsWith('connect-src')) ?? '';
  expect(connect.split(' ')).toEqual(['connect-src', "'self'", API_ORIGIN, STORAGE_ORIGIN]);
  // a clip plays back from the page's own memory, on this page only and for media only
  expect(csp.split('; ').filter((d) => d.includes('blob:'))).toEqual(["media-src 'self' blob:"]);
  expect(response?.headers()['permissions-policy']).toContain('camera=(self)');
  // every other page keeps the camera and microphone off
  const other = await page.goto('/home');
  expect(other?.headers()['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
  expect(other?.headers()['content-security-policy']).not.toContain('blob:');
});

test('M-1, m-5: files chosen together upload one after the other, and the count limit holds across the selection', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  const input = page.getByLabel('Choose photos or video');
  await input.setInputFiles([file('a.webm'), file('b.webm', 'video/webm', 3000)]);
  await uploadNow(page);
  await expect(received(page)).toHaveCount(2);
  const data = await readCase(principal, caseId);
  expect(data.media.filter((m) => m.verified)).toHaveLength(2);
  expect(data.media.filter((m) => !m.verified && m.processing_status !== 'REJECTED')).toHaveLength(
    0,
  );
  // no request failed on a version conflict
  expect(seen.requests.filter((r) => r.url.includes('/media/upload-requests'))).toHaveLength(2);
  // the case holds at most four: two more are taken, the fifth and sixth file of a larger selection are refused
  // the chooser is closed until the case was read again; `setInputFiles` does not wait for that
  await expect(input).toBeEnabled();
  await input.setInputFiles([file('c.webm'), file('d.webm'), file('e.webm'), file('f.webm')]);
  await uploadNow(page);
  await expect(received(page)).toHaveCount(4);
  await expect(page.getByTestId('refusals').locator('li')).toHaveCount(2);
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(4);
});

test('M-2: withdrawing during a recording stops it, takes nothing in, and returns to consent', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const stored = (await storedObjects()).count;
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByRole('button', { name: 'Open the camera' }).click();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByTestId('asset')).toHaveCount(0);
  expect((await storedObjects()).count).toBe(stored);
  expect((await readCase(principal, caseId)).media).toEqual([]);
});

test('M-2: withdrawing during an upload aborts it and leaves no unfinished asset', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  let hold: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    hold = resolve;
  });
  let started: () => void = () => undefined;
  const sending = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route(`${STORAGE_ORIGIN}/**`, async (route) => {
    if (route.request().method() !== 'PUT') {
      await route.continue();
      return;
    }
    started();
    await gate;
    await route.abort('failed').catch(() => undefined);
  });
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await sending;
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  hold();
  const data = await readCase(principal, caseId);
  expect(data.media.filter((m) => m.verified)).toHaveLength(0);
  await expect
    .poll(async () => {
      const fresh = await readCase(principal, caseId);
      return fresh.media.filter((m) => !m.verified && m.processing_status !== 'REJECTED').length;
    })
    .toBe(0);
});

test('M-4: a case with no verified file needs an explicit confirmation before it is sent', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await expect(page.getByTestId('no-evidence-text')).toContainText('(Placeholder)');
  const send = page.getByRole('button', { name: 'Send my case' });
  await expect(send).toBeDisabled();
  await checkAccessibility();
  await page.getByLabel('I confirm').check();
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  expect((await readCase(principal, caseId)).media).toEqual([]);
});

test('N-1: the way in from the intake is a hard navigation, so the camera opens without a reload', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await newCase(principal);
  // the intake is complete on the server, so the screen shows the server check and the link on load
  const answer = async (key: string, value: string | boolean): Promise<void> => {
    const current = await readCase(principal, caseId);
    const done = await api(principal, 'POST', `/diagnostics/${caseId}/intake-answers`, {
      expected_version: current.version,
      question_key: key,
      answer: value,
    });
    if (done.status !== 200) throw new Error(`answer ${key} answered ${String(done.status)}`);
  };
  await answer('placeholder_issue_description', 'a problem');
  await answer('placeholder_understood_emergency', true);
  await answer('placeholder_understood_not_watched', true);
  await grantConsent(principal);
  await confirmPeople(principal, caseId);

  await page.goto(`/diagnose/intake?case=${caseId}`);
  await page.getByRole('link', { name: 'Continue to add photos or video' }).click();
  await expect(page).toHaveURL(/\/diagnose\/capture\?case=/);
  // no reload and no goto: the headers of this document are the ones the link loaded
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await page.getByRole('button', { name: 'Open the camera' }).click();
  await expect(page.getByTestId('viewfinder')).toBeVisible();
  await expect(page.getByTestId('camera-denied')).toHaveCount(0);
});

test('text at 200% on the smallest phone: adding photos fits, the guidance list included', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByTestId('guidance')).toBeVisible();
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  expect(await largeTextProblems(page)).toEqual([]);
});

/** A real 40 by 20 photo made in the browser: red on the left half, blue on the right half. */
async function photo(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 20;
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('no canvas');
    context.fillStyle = 'rgb(255, 0, 0)';
    context.fillRect(0, 0, 20, 20);
    context.fillStyle = 'rgb(0, 0, 255)';
    context.fillRect(20, 0, 20, 20);
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  });
  return Buffer.from(base64, 'base64');
}

/** The size of the photo in the open window, and the colour of its top left and bottom right corners. */
const shownPhoto = (page: Page) =>
  page
    .getByRole('dialog')
    .getByTestId('photo')
    .evaluate((element) => {
      const canvas = element as HTMLCanvasElement;
      const context = canvas.getContext('2d');
      const at = (x: number, y: number) => {
        const [red = 0, , blue = 0] = context?.getImageData(x, y, 1, 1).data ?? [];
        return red > blue ? 'red' : 'blue';
      };
      return {
        size: [canvas.width, canvas.height],
        corners: [at(1, 1), at(canvas.width - 2, canvas.height - 2)],
      };
    });

/** The bytes of every file the page sends to storage, read in the page: the browser's own request log
 *  has no body for a file made of several parts. Call before the page is opened. */
async function filesSent(page: Page): Promise<() => Promise<Buffer[]>> {
  await page.addInitScript(() => {
    const sent: Blob[] = [];
    (window as unknown as { __sent: Blob[] }).__sent = sent;
    const send = Reflect.get(XMLHttpRequest.prototype, 'send');
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body) {
      if (body instanceof Blob) sent.push(body);
      send.call(this, body);
    };
  });
  return async () => {
    const bytes = await page.evaluate(() =>
      Promise.all(
        (window as unknown as { __sent: Blob[] }).__sent.map(async (blob) =>
          Array.from(new Uint8Array(await blob.arrayBuffer())),
        ),
      ),
    );
    return bytes.map((file) => Buffer.from(file));
  };
}

/** A JPEG of the page's canvas with a turn and a place written beside the picture, as a phone does. */
async function phonePhoto(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 20;
    canvas.getContext('2d')?.fillRect(0, 0, 20, 20);
    return canvas.toDataURL('image/jpeg').split(',')[1] ?? '';
  });
  const plain = Buffer.from(base64, 'base64');
  const details = Buffer.concat([
    Buffer.from('4578696600004d4d002a00000008000101120003000000010006000000000000', 'hex'),
    Buffer.from('PLANTED PLACE'),
  ]);
  const head = Buffer.from([0xff, 0xe1, 0, details.length + 2]);
  return Buffer.concat([
    plain.subarray(0, 2),
    head,
    details,
    plain.subarray(2),
    Buffer.from('PLANTED CLIP'),
  ]);
}

test('a photo nobody edited is sent upright and without what the phone wrote beside it; one that cannot be cleaned is refused', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const sent = await filesSent(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const input = page.getByLabel('Choose photos or video');
  await expect(input).toBeVisible();
  const buffer = await phonePhoto(page);
  expect(buffer.includes('PLANTED')).toBe(true);
  await input.setInputFiles([
    { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') },
    { name: 'phone.jpg', mimeType: 'image/jpeg', buffer },
  ]);
  await expect(page.getByTestId('refusals')).toContainText('so it was not added');
  await expect(page.getByTestId('asset')).toHaveCount(1);
  await page.getByRole('button', { name: 'Open Photo 1' }).click();
  // turned as the phone said: 40 by 20 stands upright
  await expect.poll(async () => (await shownPhoto(page)).size).toEqual([20, 40]);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
  const bodies = await sent();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]?.length).toBeGreaterThan(100);
  expect(bodies[0]?.includes('PLANTED')).toBe(false);
});

test('a chosen video is sent without what the phone wrote beside it; one that cannot be cleaned is refused', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const sent = await filesSent(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const input = page.getByLabel('Choose photos or video');
  await expect(input).toBeVisible();
  await expect(page.getByText('Photos and videos are sent without the place')).toBeVisible();
  const buffer = film(4096, 'PLANTED PLACE');
  expect(buffer.toString('latin1').split('PLANTED')).toHaveLength(3);
  await input.setInputFiles([
    { ...file('broken.webm'), buffer: Buffer.alloc(2048, 7) },
    { ...file('phone.webm'), buffer },
  ]);
  await expect(page.getByTestId('refusals')).toContainText('out of this file, so it was not added');
  await expect(page.getByTestId('asset')).toHaveCount(1);
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
  const bodies = await sent();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toHaveLength(buffer.length);
  expect(bodies[0]?.includes('PLANTED')).toBe(false);
  // the picture itself is all there, in its place
  const sample = buffer.lastIndexOf('PLANTED PLACE') + 'PLANTED PLACE'.length;
  expect(bodies[0]?.subarray(sample).equals(buffer.subarray(sample))).toBe(true);
});

test('a picture whose parts cannot be kept as they are is drawn again and sent so', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const sent = await filesSent(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const input = page.getByLabel('Choose photos or video');
  await expect(input).toBeVisible();
  // a PNG that holds the phone's details in a part of its own, right after its header
  const plain = await photo(page);
  const details = Buffer.from('PLANTED PLACE');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(details.length);
  const buffer = Buffer.concat([
    plain.subarray(0, 33),
    length,
    Buffer.from('eXIf'),
    details,
    Buffer.alloc(4),
    plain.subarray(33),
  ]);
  await input.setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer });
  await page.getByRole('button', { name: 'Open Photo 1' }).click();
  await expect.poll(() => shownPhoto(page)).toEqual({ size: [40, 20], corners: ['red', 'blue'] });
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
  const bodies = await sent();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]?.length).toBeGreaterThan(50);
  expect(bodies[0]?.includes('PLANTED')).toBe(false);
});

test('a chosen photo opens, turns, crops and is removed on the device; only what is left goes, with the case', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  const sent = await filesSent(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const input = page.getByLabel('Choose photos or video');
  await expect(input).toBeVisible();
  const picture = { name: 'a.png', mimeType: 'image/png', buffer: await photo(page) };
  await input.setInputFiles([picture, { ...picture, name: 'b.png' }]);
  await expect(page.getByTestId('asset')).toHaveCount(2);
  await expect(page.getByTestId('asset-state').first()).toHaveText('Ready to send');
  await expect(page.getByTestId('asset').first().locator('canvas')).toBeVisible();
  await checkAccessibility();

  // open the first photo, turn it, cut the blue half away, and keep that
  await page.getByRole('button', { name: 'Open Photo 1' }).click();
  const window_ = page.getByRole('dialog', { name: 'Photo 1' });
  await expect(window_.getByRole('img', { name: 'Photo 1' })).toBeVisible();
  expect(await shownPhoto(page)).toEqual({ size: [40, 20], corners: ['red', 'blue'] });
  await window_.getByRole('button', { name: 'Turn right' }).click();
  await expect.poll(() => shownPhoto(page)).toEqual({ size: [20, 40], corners: ['red', 'blue'] });
  await window_.getByText('Crop', { exact: true }).click();
  await window_.getByLabel('Cut from the top').fill('45');
  await expect.poll(async () => (await shownPhoto(page)).size).toEqual([20, 22]);
  await checkAccessibility();
  await window_.getByRole('button', { name: 'Save changes' }).click();
  // the saved photo is the file now: there is nothing left to save
  await expect(window_.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  await expect.poll(() => shownPhoto(page)).toEqual({ size: [20, 22], corners: ['red', 'blue'] });
  await window_.getByRole('button', { name: 'Close' }).click();
  await expect(window_).toHaveCount(0);

  // the second one goes, from its own window
  await page.getByRole('button', { name: 'Open Photo 2' }).click();
  await page.getByRole('button', { name: 'Remove this file' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('asset')).toHaveCount(1);
  // nothing has left the device so far
  expect(
    seen.requests.filter(
      (r) => r.url.includes('/media/upload-requests') || r.url.startsWith(STORAGE_ORIGIN),
    ),
  ).toHaveLength(0);
  expect((await readCase(principal, caseId)).media).toEqual([]);

  // sending the case sends the one photo that is left, the edited one, and then the case, once
  await page.getByRole('button', { name: 'Send my case' }).dblclick();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
  expect(seen.requests.filter((r) => r.url.endsWith('/submit'))).toHaveLength(1);
  const bodies = await sent();
  expect(bodies).toHaveLength(1);
  expect(bodies[0]?.length).toBeGreaterThan(50);
  expect(bodies[0]?.length).not.toBe(picture.buffer.length);
});

for (const [shape, viewport] of [
  ['a phone', { width: 390, height: 844 }],
  ['a wide screen', { width: 1280, height: 800 }],
] as const) {
  test(`the camera buttons stay where they are when the picture arrives: ${shape}`, async ({
    page,
    signInAs,
  }) => {
    const { caseId } = await ready(signInAs);
    await page.setViewportSize(viewport);
    await page.goto(`/diagnose/capture?case=${caseId}`);
    await page.getByRole('button', { name: 'Open the camera' }).click();
    const view = page.getByTestId('viewfinder');
    const picture = view.locator('video');
    await expect
      .poll(() => picture.evaluate((v) => (v as HTMLVideoElement).videoWidth))
      .toBeGreaterThan(0);
    /** The place of the button below the top of the camera view. */
    const place = () =>
      view.evaluate((v) => {
        const button = v.querySelector('button');
        return (button?.getBoundingClientRect().top ?? NaN) - v.getBoundingClientRect().top;
      });
    const withPicture = await place();
    expect(withPicture).toBeGreaterThan(0);
    // as it is before the first picture: a press that begins now must end on the same button
    await picture.evaluate((v) => {
      (v as HTMLVideoElement).srcObject = null;
    });
    await expect.poll(() => picture.evaluate((v) => (v as HTMLVideoElement).videoWidth)).toBe(0);
    expect(await place()).toBe(withPicture);
    // the picture and its button fit on the screen together
    expect(withPicture).toBeLessThan(viewport.height);
  });
}

test('a recorded clip plays back before it is sent; once received it only opens', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { caseId } = await ready(signInAs);
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByRole('button', { name: 'Open the camera' }).click();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await page.getByRole('button', { name: 'Edit Video 1' }).click();
  const clip = page.getByRole('dialog').locator('video');
  await expect.poll(() => clip.evaluate((v) => (v as HTMLVideoElement).readyState)).toBe(4);
  await clip.evaluate((v) => (v as HTMLVideoElement).play());
  await expect
    .poll(() => clip.evaluate((v) => (v as HTMLVideoElement).currentTime))
    .toBeGreaterThan(0);
  await checkAccessibility();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Remove Video 1' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open Video 1' }).click();
  await expect(page.getByTestId('file-kept')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove this file' })).toHaveCount(0);
  expect(problems.filter((line) => line.includes('Content Security Policy'))).toEqual([]);
});

/** A PNG of over a million bytes, all of them picture: what stands beside it would not be sent. */
async function noise(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 640;
    const context = canvas.getContext('2d');
    const pixels = new ImageData(640, 640);
    for (let row = 0; row < 640; row += 1) {
      crypto.getRandomValues(pixels.data.subarray(row * 2560, row * 2560 + 2560));
    }
    for (let at = 3; at < pixels.data.length; at += 4) pixels.data[at] = 255;
    context?.putImageData(pixels, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  });
  const picture = Buffer.from(base64, 'base64');
  expect(picture.length).toBeGreaterThan(1_000_000);
  expect(picture.length).toBeLessThan(5_000_000);
  return picture;
}

test('B-17: a photo over the limit of a photo reads as too large, and the other one stays', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const stored = (await storedObjects()).count;
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const input = page.getByLabel('Choose photos or video');
  await expect(input).toBeVisible();
  const small = { name: 'a.png', mimeType: 'image/png', buffer: await photo(page) };
  // under the general limit, which is the only one that the page knows before it asks
  const large = {
    ...small,
    name: 'b.png',
    buffer: await noise(page),
  };
  await input.setInputFiles([small, large]);
  await expect(page.getByTestId('asset')).toHaveCount(2);
  await expect(page.getByTestId('refusals')).toHaveCount(0);
  await uploadNow(page);
  await expect(page.getByTestId('asset-reason')).toContainText(
    'That file is too large to add here.',
  );
  await expect(page.getByTestId('asset-reason')).not.toContainText('no room');
  await expect(
    page.getByTestId('asset-reason').getByRole('button', { name: 'Try again' }),
  ).toHaveCount(0);
  await expect(received(page)).toHaveCount(1);
  await checkAccessibility();
  expect((await storedObjects()).count).toBe(stored + 1);
  const { media } = await readCase(principal, caseId);
  expect(media.map(({ verified }) => verified)).toEqual([true]);
});

test('a file that does not arrive stops the send: the case is not sent without it', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await refuseStorage(10);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('asset-reason')).toContainText('several tries', {
    timeout: 20_000,
  });
  await expect(page.getByRole('button', { name: 'Send my case' })).toBeDisabled();
  expect(seen.requests.filter((r) => r.url.endsWith('/submit'))).toHaveLength(0);
  // the window never says Fixora has a file that did not arrive, and lets the person remove it
  await page.getByRole('button', { name: 'Open Video 1' }).click();
  await expect(page.getByTestId('file-stage')).toContainText('was not sent');
  await expect(page.getByTestId('file-kept')).toHaveCount(0);
  await page.getByRole('button', { name: 'Remove this file' }).click();
  await expect(page.getByTestId('asset')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Your files' })).toBeFocused();
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(0);
});

/** Holds the first request the filter picks until `release`; `caught` resolves once it is held. */
async function hold(page: Page, url: string, method: string, afterServer: boolean) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let seen: () => void = () => undefined;
  const caught = new Promise<void>((resolve) => {
    seen = resolve;
  });
  await page.route(url, async (route) => {
    if (route.request().method() !== method) {
      await route.fallback();
      return;
    }
    // `afterServer`: the server has done the work and only its answer is late
    const response = afterServer ? await route.fetch() : undefined;
    seen();
    await gate;
    await (response === undefined ? route.continue() : route.fulfill({ response })).catch(
      () => undefined,
    );
  });
  return {
    caught,
    release: () => {
      release();
    },
  };
}

const submits = (seen: { requests: { url: string }[] }) =>
  seen.requests.filter((r) => r.url.endsWith('/submit')).length;

test('a file removed too late comes back as received, and the case is not sent with it unseen', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const confirm = await hold(page, '**/media/*/confirm', 'POST', true);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await page.getByRole('button', { name: 'Send my case' }).click();
  await confirm.caught;
  await page.getByRole('button', { name: 'Remove Video 1' }).click();
  await expect(page.getByTestId('asset')).toHaveCount(0);
  confirm.release();
  await expect(page.getByTestId('kept-note')).toContainText('could not be removed');
  await expect(received(page)).toHaveCount(1);
  expect(submits(seen)).toBe(0);
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
  // knowing that, the person may still send
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
});

test('a file removed while it is on its way stops the send and never joins the case', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const put = await hold(page, `${STORAGE_ORIGIN}/**`, 'PUT', false);
  await page.getByLabel('Choose photos or video').setInputFiles([file(), file('b.webm')]);
  await page.getByRole('button', { name: 'Send my case' }).click();
  await put.caught;
  // nothing can be added to a case that is on its way
  await expect(page.getByLabel('Choose photos or video')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Open the camera' })).toBeDisabled();
  await page.getByRole('button', { name: 'Remove Video 1' }).click();
  put.release();
  await expect(page.getByRole('button', { name: 'Send my case' })).toBeEnabled();
  await expect(page.getByTestId('asset-state')).toHaveText(['Ready to send']);
  expect(submits(seen)).toBe(0);
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
});

test('a running recording holds the send back, so it is not left out of the case', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  const send = page.getByRole('button', { name: 'Send my case' });
  await expect(send).toBeEnabled();
  await page.getByRole('button', { name: 'Open the camera' }).click();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await expect(send).toBeDisabled();
  await expect(page.getByTestId('recording-note')).toBeVisible();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await expect(page.getByTestId('asset')).toHaveCount(2);
  await expect(send).toBeEnabled();
});

test('withdrawing drops the files still on the page, and stops a send that is running', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const put = await hold(page, `${STORAGE_ORIGIN}/**`, 'PUT', false);
  await page.getByLabel('Choose photos or video').setInputFiles([file(), file('b.webm')]);
  await page.getByRole('button', { name: 'Send my case' }).click();
  await put.caught;
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  put.release();
  await page.waitForTimeout(500);
  expect(submits(seen)).toBe(0);
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(0);
  // consent given again starts with an empty list
  await page.getByLabel('Allow Fixora to take in photos').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await expect(page.getByTestId('asset')).toHaveCount(0);
});

test('closing with an unsaved change asks first, and leaving the page with unsent files asks too', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const input = page.getByLabel('Choose photos or video');
  await expect(input).toBeVisible();
  await input.setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: await photo(page) });
  await page.getByRole('button', { name: 'Open Photo 1' }).click();
  const window_ = page.getByRole('dialog', { name: 'Photo 1' });
  await window_.getByRole('button', { name: 'Turn right' }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(window_.getByTestId('file-unsaved')).toBeInViewport();
  await expect(window_.getByRole('button', { name: 'Save changes' })).toBeFocused();
  await checkAccessibility();
  await window_.getByRole('button', { name: 'Save changes' }).click();
  await expect(window_.getByTestId('file-saved')).toHaveText('Your change is saved.');
  await expect(window_.getByRole('button', { name: 'Close' })).toBeFocused();
  await window_.getByRole('button', { name: 'Turn right' }).click();
  await window_.getByRole('button', { name: 'Close' }).click();
  await window_.getByRole('button', { name: 'Close without saving' }).click();
  await expect(window_).toHaveCount(0);

  const asked: string[] = [];
  page.on('dialog', (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
  await expect(page.getByTestId('asset')).toHaveCount(0);
});

test('a safety stop that answers a file already removed is still shown', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  const request = await hold(page, '**/media/upload-requests', 'POST', false);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await page.getByRole('button', { name: 'Send my case' }).click();
  await request.caught;
  await scriptSafety('deny');
  await page.getByRole('button', { name: 'Remove Video 1' }).click();
  request.release();
  await expect(page.getByTestId('outcome-stop')).toBeVisible();
});

test('the case is not sent on a guess: when it cannot be read again, nothing is submitted', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  await page.route(`**/diagnostics/${caseId}`, (route) => route.abort('failed'));
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(submits(seen)).toBe(0);
  await page.unroute(`**/diagnostics/${caseId}`);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
});

test('a file that arrived although consent was withdrawn is shown again before a later send', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const confirm = await hold(page, '**/media/*/confirm', 'POST', true);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await page.getByRole('button', { name: 'Send my case' }).click();
  await confirm.caught;
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  // the withdrawal does not wait for the answer that is still held
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  confirm.release();
  expect(submits(seen)).toBe(0);
  expect((await readCase(principal, caseId)).media.filter((m) => m.verified)).toHaveLength(1);
  await page.getByLabel('Allow Fixora to take in photos').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(received(page)).toHaveCount(1);
  await expect(page.getByTestId('kept-note')).toBeVisible();
});

test('a case emptied while it was being sent is not sent without its own confirmation', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  const seen = watch(page);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const put = await hold(page, `${STORAGE_ORIGIN}/**`, 'PUT', false);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await page.getByRole('button', { name: 'Send my case' }).click();
  await put.caught;
  await page.getByRole('button', { name: 'Remove Video 1' }).click();
  put.release();
  await expect(page.getByTestId('no-evidence-text')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send my case' })).toBeDisabled();
  expect(submits(seen)).toBe(0);
});

test('a removed file leaves the memory of the page, and the chosen original leaves it at once', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.addInitScript(() => {
    const chosen: WeakRef<File>[] = [];
    const copies: WeakRef<File>[] = [];
    (window as unknown as { __held: WeakRef<File>[][] }).__held = [chosen, copies];
    document.addEventListener(
      'change',
      (event) => {
        const files = event.target instanceof HTMLInputElement ? event.target.files : null;
        for (const file of Array.from(files ?? [])) chosen.push(new WeakRef(file));
      },
      true,
    );
    // the page makes one file itself for every photo: the copy it keeps and sends
    window.File = new Proxy(window.File, {
      construct: (target, args) => {
        const made = Reflect.construct(target, args) as File;
        copies.push(new WeakRef(made));
        return made;
      },
    });
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const alive = async (): Promise<boolean[][]> => {
    await page.requestGC();
    return page.evaluate(() =>
      (window as unknown as { __held: WeakRef<File>[][] }).__held.map((refs) =>
        refs.map((ref) => ref.deref() !== undefined),
      ),
    );
  };
  const input = page.getByLabel('Choose photos or video');
  const picture = { name: 'a.png', mimeType: 'image/png', buffer: await photo(page) };
  await input.setInputFiles([picture, { ...picture, name: 'b.png' }]);
  await expect(page.getByTestId('asset')).toHaveCount(2);
  await expect.poll(alive).toEqual([
    [false, false],
    [true, true],
  ]);
  await page.getByRole('button', { name: 'Remove Photo 1' }).click();
  await expect(page.getByTestId('asset')).toHaveCount(1);
  await expect.poll(alive).toEqual([
    [false, false],
    [false, true],
  ]);
});

test('a file whose confirmation cannot be read is not confirmed; trying again sends no second file', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const keys: (string | undefined)[] = [];
  // the server confirms the file; its first answer arrives without its content
  await page.route(/\/media\/[^/]+\/confirm$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    const response = await route.fetch();
    return keys.length === 1
      ? route.fulfill({ response, body: '{}' })
      : route.fulfill({ response });
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(page.getByTestId('asset-state')).toHaveText('Not confirmed');
  await expect(page.getByTestId('asset-reason')).toContainText('it is not added twice');
  await checkAccessibility();
  await page.getByTestId('asset-reason').getByRole('button', { name: 'Try again' }).click();
  await expect(received(page)).toHaveCount(1);
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
  expect((await readCase(principal, caseId)).media).toHaveLength(1);
});

test('a removed file that was not confirmed but had arrived is shown again, and the case is not sent with it unseen', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const seen = watch(page);
  let confirms = 0;
  await page.route(/\/media\/[^/]+\/confirm$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    confirms += 1;
    const response = await route.fetch();
    return confirms === 1 ? route.fulfill({ response, body: '{}' }) : route.fulfill({ response });
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(page.getByTestId('asset-state')).toHaveText('Not confirmed');
  await page.getByTestId('asset-reason').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByTestId('asset')).toHaveCount(0);
  await page.getByLabel('Choose photos or video').setInputFiles(file('b.webm'));
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('kept-note')).toContainText('could not be removed');
  await expect(received(page)).toHaveCount(2);
  expect(submits(seen)).toBe(0);
  expect((await readCase(principal, caseId)).media).toHaveLength(2);
});

test('a file removed after its link request had no answer leaves nothing behind that stops the send', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  const keys: (string | undefined)[] = [];
  // the server makes the slot; its first answer arrives without its content
  await page.route(/\/media\/upload-requests$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    const response = await route.fetch();
    return keys.length === 1
      ? route.fulfill({ response, body: '{}' })
      : route.fulfill({ response });
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  // nothing was sent, so it is not called unconfirmed
  await expect(page.getByTestId('asset-state')).toHaveText('Not sent');
  await page.getByTestId('asset-reason').getByRole('button', { name: 'Remove' }).click();
  await page.getByLabel('Choose photos or video').setInputFiles(file('b.webm'));
  await page.getByRole('button', { name: 'Send my case' }).click();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  expect(keys).toHaveLength(3);
  expect(new Set(keys).size).toBe(2);
  const { media } = await readCase(principal, caseId);
  expect(media.filter((asset) => asset.verified)).toHaveLength(1);
  expect(media.filter((asset) => !asset.verified).map((asset) => asset.processing_status)).toEqual([
    'REJECTED',
  ]);
});

test('a file whose link answer was lost counts once against the limit', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  let requests = 0;
  // the server makes the first place; its answer arrives without its content
  await page.route(/\/media\/upload-requests$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    requests += 1;
    const response = await route.fetch();
    return requests === 1 ? route.fulfill({ response, body: '{}' }) : route.fulfill({ response });
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const input = page.getByLabel('Choose photos or video');
  await input.setInputFiles(file());
  await uploadNow(page);
  await expect(page.getByTestId('asset-state')).toHaveText('Not sent');
  await input.setInputFiles(file('b.webm'));
  await uploadNow(page);
  await expect(received(page)).toHaveCount(1);
  // the chooser is closed until the case was read again; `setInputFiles` does not wait for that
  await expect(input).toBeEnabled();
  // the case now holds both: the received one and the place of the first. Two of four are left.
  await input.setInputFiles([file('c.webm'), file('d.webm')]);
  await expect(page.getByTestId('asset')).toHaveCount(4);
  await expect(page.getByTestId('refusals')).toHaveCount(0);
  await input.setInputFiles(file('e.webm'));
  await expect(page.getByTestId('refusals').locator('li')).toHaveCount(1);
  await page.getByTestId('asset-reason').getByRole('button', { name: 'Try again' }).click();
  await expect(received(page)).toHaveCount(2);
  await uploadNow(page);
  await expect(received(page)).toHaveCount(4);
  expect((await readCase(principal, caseId)).media).toHaveLength(4);
});

test('a safety stop met while the place of a removed file is freed is shown, and nothing is sent', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  const seen = watch(page);
  let requests = 0;
  // no try of the first file reaches the server; the tries after them do
  await page.route(/\/media\/upload-requests$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    requests += 1;
    return requests === 1 ? route.fulfill({ status: 200, body: '{}' }) : route.fallback();
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(page.getByTestId('asset-state')).toHaveText('Not sent');
  await scriptSafety('deny');
  await page.getByTestId('asset-reason').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByTestId('outcome-stop')).toBeVisible();
  expect(submits(seen)).toBe(0);
  expect(requests).toBe(2);
});

test('a withdrawal goes out while the freeing of a stopped file is still waiting for its answer', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const put = await hold(page, `${STORAGE_ORIGIN}/**`, 'PUT', false);
  const abandon = await hold(page, '**/media/*/abandon', 'POST', false);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await put.caught;
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await abandon.caught;
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  const consents = await api<{ consents: { consent_type: string; status: string }[] }>(
    principal,
    'GET',
    '/me/consents',
  );
  expect(
    consents.body.data?.consents.find((row) => row.consent_type === 'media_capture')?.status,
  ).toBe('WITHDRAWN');
  put.release();
  abandon.release();
  await expect
    .poll(async () =>
      (await readCase(principal, caseId)).media.map((asset) => asset.processing_status),
    )
    .toEqual(['REJECTED']);
});

test('withdrawing while a link answer is lost makes no place, and none is left', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  let requests = 0;
  await page.route(/\/media\/upload-requests$/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    requests += 1;
    return requests === 1 ? route.fulfill({ status: 200, body: '{}' }) : route.fallback();
  });
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await uploadNow(page);
  await expect(page.getByTestId('asset-state')).toHaveText('Not sent');
  const withdrawal = await hold(page, '**/me/consents/media_capture/withdraw', 'POST', false);
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await withdrawal.caught;
  await page.waitForTimeout(500);
  // the replay that would learn the name of the place waits for the withdrawal
  expect(requests).toBe(1);
  withdrawal.release();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
  await expect.poll(() => requests).toBe(2);
  await page.waitForTimeout(500);
  expect((await readCase(principal, caseId)).media).toEqual([]);
});

test('a withdrawal that fails says so: consent is still given, and it can be withdrawn again', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await expect(page.getByTestId('asset')).toHaveCount(1);
  const withdraw = page.getByRole('button', { name: 'Withdraw my consent for photos and video' });
  await page.route('**/me/consents/media_capture/withdraw', (route) => route.abort('failed'));
  await withdraw.click();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('refusals')).toContainText('could not confirm that your consent');
  await expect(page.getByTestId('asset')).toHaveCount(0);
  await page.unroute('**/me/consents/media_capture/withdraw');
  await withdraw.click();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
});

test('a withdrawal that worked although its answer was lost is shown as withdrawn', async ({
  page,
  signInAs,
}) => {
  const { caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  await page.route('**/me/consents/media_capture/withdraw', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, body: '{}' });
  });
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
});

const mediaConsent = async (principal: TestPrincipal): Promise<string | undefined> => {
  const answer = await api<{ consents: { consent_type: string; status: string }[] }>(
    principal,
    'GET',
    '/me/consents',
  );
  return answer.body.data?.consents.find((row) => row.consent_type === 'media_capture')?.status;
};

test('withdrawn without an answer, given again and withdrawn again: the consent really ends', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  let withdrawals = 0;
  await page.route('**/me/consents/media_capture/withdraw', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    withdrawals += 1;
    const response = await route.fetch();
    return withdrawals === 1
      ? route.fulfill({ response, body: '{}' })
      : route.fulfill({ response });
  });
  const withdraw = page.getByRole('button', { name: 'Withdraw my consent for photos and video' });
  const consentStep = page.getByRole('heading', { name: 'Before you add photos or video' });
  await withdraw.click();
  await expect(consentStep).toBeVisible();
  await page.getByLabel('Allow Fixora to take in photos').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(withdraw).toBeVisible();
  expect(await mediaConsent(principal)).toBe('GRANTED');
  await withdraw.click();
  await expect(consentStep).toBeVisible();
  expect(await mediaConsent(principal)).toBe('WITHDRAWN');
});

test('a consent given again elsewhere while a withdrawal was answered is never shown as withdrawn', async ({
  page,
  signInAs,
}) => {
  const { principal, caseId } = await ready(signInAs);
  await page.goto(`/diagnose/capture?case=${caseId}`);
  const withdrawal = await hold(page, '**/me/consents/media_capture/withdraw', 'POST', true);
  await page.getByRole('button', { name: 'Withdraw my consent for photos and video' }).click();
  await withdrawal.caught;
  await grantConsent(principal);
  withdrawal.release();
  await expect(page.getByTestId('refusals')).toContainText('could not confirm that your consent');
  await expect(
    page.getByRole('heading', { name: 'Add photos or video', exact: true }),
  ).toBeVisible();
  // the page takes files again
  await page.getByLabel('Choose photos or video').setInputFiles(file());
  await expect(page.getByTestId('asset')).toHaveCount(1);
});
