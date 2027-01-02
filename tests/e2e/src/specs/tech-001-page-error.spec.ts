import { expect, test } from '../harness/index.js';

test('a page that fails while it is drawn: words and a retry, the menu stays, one report by its code only', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const reports: Record<string, unknown>[] = [];
  page.on('console', (message) => {
    if (!message.text().startsWith('[fixora report]')) return;
    void message
      .args()[1]
      ?.jsonValue()
      .then((report: Record<string, unknown>) => {
        if (report.name === 'runtime_error') reports.push(report);
      });
  });
  // the schedule reads both lists: neither may refuse this person before the page is drawn
  for (const list of ['appointments', 'assignments']) {
    await page.route(`**/api/v1/technician/${list}*`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ data: { [list]: [] }, meta: { correlation_id: 'c' } }),
      }),
    );
  }
  // a browser that fails at the first time it has to write
  await page.addInitScript(() => {
    Object.assign(window, { broken: true });
    const own = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format');
    Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
      get(this: Intl.DateTimeFormat) {
        if ((window as unknown as { broken: boolean }).broken) throw new RangeError('SECRET');
        return own?.get?.call(this) as unknown;
      },
    });
  });
  await page.goto('/schedule');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page could not be shown');
  await expect(page.getByRole('alert').filter({ hasText: 'Try again' })).not.toContainText(
    'SECRET',
  );
  await expect(page.getByRole('link', { name: 'Schedule' })).toBeVisible();
  await checkAccessibility();
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]).toMatchObject({ kind: 'error', code: 'uncaught_error', route: '/schedule' });
  expect(JSON.stringify(reports[0])).not.toMatch(/SECRET|RangeError|stack/i);
  await page.evaluate(() => {
    Object.assign(window, { broken: false });
  });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Schedule');
  await expect(page.getByTestId('last-updated')).toBeVisible();
});
