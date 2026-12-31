import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

import { paymentReportsSection } from './payment-report-arrival.js';

/** G-PROD-006-5: the setting, and that nothing is composed without a provider. */
describe('PAYMENT_REPORT_WAIT_MINUTES', () => {
  const { spec } = paymentReportsSection.fields.PAYMENT_REPORT_WAIT_MINUTES;

  test('unset it is the demo value of 60', () => {
    expect(spec).toMatchObject({ presence: 'default', defaultValue: 60 });
  });

  test('whole minutes only, from 10 minutes to 3 days', () => {
    for (const good of ['10', '60', '4320']) {
      expect(spec.parse(good)).toEqual({ ok: true, value: Number(good) });
    }
    for (const bad of ['9', '0', '-60', '4321', '60.5', '1h', '', ' 60']) {
      expect(spec.parse(bad).ok, bad).toBe(false);
    }
  });

  test('the worker composes the job only with a payment provider', () => {
    const bootstrap = readFileSync(new URL('./bootstrap.ts', import.meta.url), 'utf8');
    expect(bootstrap).toMatch(
      /\.\.\.\(paymentProviders === undefined\s*\? \[\]\s*: \[\s*createPaymentReportArrivalJob\(/,
    );
    expect(bootstrap.match(/createPaymentReportArrivalJob\(/g)).toHaveLength(1);
  });

  test('the template of the worker names it', () => {
    const template = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
    expect(template).toMatch(/^PAYMENT_REPORT_WAIT_MINUTES=$/m);
  });
});
