import { inspect } from 'node:util';

import { ConfigError, SecretValue } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  LIVE_KEY_ENVIRONMENTS,
  liveKeyRefusal,
  type PaymentsConfig,
  paymentApiSettingsFrom,
  paymentWorkerSettingsFrom,
  paymentsSection,
} from './config.js';
import { UNPROVEN_PAYMENT_CASES } from './unproven-cases.js';

/**
 * FIX-COM-006 Part 2 (plan P2-3 item 3; ADR-0021 SC-10; OD-W6-09): the `payments` section. Key
 * values are built from parts so no line of this file looks like a key to the secret scanner.
 */
const key = (prefix: string, mode: string, body = 'Fixture1234') => `${prefix}_${mode}_${body}`;
const SECRET = key('rk', 'test');
const WEBHOOK = 'whsec_Fixture1234abcd';
const PUBLISHABLE = key('pk', 'test');

/** Production's own refusal, whatever the keys are. */
const NO_PROVIDER = expect.objectContaining({
  key: 'PAYMENT_PROVIDER',
  code: 'CONFIG_INVALID',
}) as unknown;

function config(changes: Partial<Record<keyof PaymentsConfig, unknown>> = {}): PaymentsConfig {
  return {
    PAYMENT_PROVIDER: 'stripe',
    PAYMENT_PROVIDER_SECRET: new SecretValue(SECRET),
    PAYMENT_WEBHOOK_SECRET: new SecretValue(WEBHOOK),
    PAYMENT_PUBLISHABLE_KEY: PUBLISHABLE,
    ...changes,
  } as PaymentsConfig;
}

function findings(run: () => unknown): { key: string; code: string; message: string }[] {
  try {
    run();
  } catch (caught) {
    if (!(caught instanceof ConfigError)) throw caught;
    const shown = `${caught.message} ${inspect(caught, { depth: 6 })}`;
    // no value, and no part of one, appears in any error text
    for (const value of [SECRET, WEBHOOK, PUBLISHABLE, 'Fixture1234']) {
      expect(shown).not.toContain(value);
    }
    return caught.findings.map((f) => ({ key: f.key, code: f.code, message: f.message }));
  }
  throw new Error('expected a ConfigError');
}

describe('the payments section (P2-D9)', () => {
  test('is the section "payments", defaulting to unselected; the two keys are sealed secrets', () => {
    expect(paymentsSection.name).toBe('payments');
    expect(Object.keys(paymentsSection.fields)).toEqual([
      'PAYMENT_PROVIDER',
      'PAYMENT_PROVIDER_SECRET',
      'PAYMENT_WEBHOOK_SECRET',
      'PAYMENT_PUBLISHABLE_KEY',
    ]);
    expect(paymentsSection.fields.PAYMENT_PROVIDER.spec.presence).toBe('default');
    expect(paymentsSection.fields.PAYMENT_PROVIDER.spec.defaultValue).toBe('unselected');
    expect(paymentsSection.fields.PAYMENT_PROVIDER.spec.parse('live').ok).toBe(false);
    expect(paymentsSection.fields.PAYMENT_PROVIDER_SECRET.spec.secret).toBe(true);
    expect(paymentsSection.fields.PAYMENT_WEBHOOK_SECRET.spec.secret).toBe(true);
    expect(paymentsSection.fields.PAYMENT_PUBLISHABLE_KEY.spec.secret).toBe(false);
  });

  test('unselected composes nothing, whatever else is set', () => {
    const unselected = config({ PAYMENT_PROVIDER: 'unselected' });
    expect(paymentApiSettingsFrom(unselected, 'development')).toEqual({ provider: 'unselected' });
    expect(paymentWorkerSettingsFrom(unselected, 'staging')).toEqual({ provider: 'unselected' });
  });

  test('stripe with test keys composes, in the API and in the worker', () => {
    const api = paymentApiSettingsFrom(config(), 'staging');
    expect(api).toMatchObject({ provider: 'stripe', publishableKey: PUBLISHABLE });
    if (api.provider !== 'stripe') throw new Error('unreachable');
    expect(api.secretKey.reveal()).toBe(SECRET);
    expect(api.webhookSecret.reveal()).toBe(WEBHOOK);
    const worker = paymentWorkerSettingsFrom(
      config({ PAYMENT_WEBHOOK_SECRET: undefined, PAYMENT_PUBLISHABLE_KEY: undefined }),
      'development',
    );
    expect(worker.provider).toBe('stripe');
    expect(
      paymentApiSettingsFrom(
        config({ PAYMENT_PROVIDER_SECRET: new SecretValue(key('sk', 'test')) }),
        'development',
      ).provider,
    ).toBe('stripe');
  });

  test("the owner's Railway state of 2026-12-02: sk_test_ and pk_test_ set, no webhook secret, provider unset", () => {
    // PAYMENT_PROVIDER unset (its default, unselected): the keys are present and never read
    const unset = config({
      PAYMENT_PROVIDER: 'unselected',
      PAYMENT_PROVIDER_SECRET: new SecretValue(key('sk', 'test')),
      PAYMENT_WEBHOOK_SECRET: undefined,
    });
    expect(paymentApiSettingsFrom(unset, 'development')).toEqual({ provider: 'unselected' });
    expect(paymentWorkerSettingsFrom(unset, 'staging')).toEqual({ provider: 'unselected' });
    // switched to stripe before the endpoint exists: the worker composes with the sk_test_ key, and
    // the API refuses to start, naming PAYMENT_WEBHOOK_SECRET only (never a value)
    const stripe = { ...unset, PAYMENT_PROVIDER: 'stripe' } as PaymentsConfig;
    expect(paymentWorkerSettingsFrom(stripe, 'staging').provider).toBe('stripe');
    expect(findings(() => paymentApiSettingsFrom(stripe, 'staging'))).toEqual([
      expect.objectContaining({ key: 'PAYMENT_WEBHOOK_SECRET', code: 'CONFIG_MISSING' }),
    ]);
  });

  test('stripe without the keys refuses the start, naming each missing key', () => {
    const empty = config({
      PAYMENT_PROVIDER_SECRET: undefined,
      PAYMENT_WEBHOOK_SECRET: undefined,
      PAYMENT_PUBLISHABLE_KEY: undefined,
    });
    expect(findings(() => paymentApiSettingsFrom(empty, 'development'))).toEqual([
      expect.objectContaining({ key: 'PAYMENT_PROVIDER_SECRET', code: 'CONFIG_MISSING' }),
      expect.objectContaining({ key: 'PAYMENT_WEBHOOK_SECRET', code: 'CONFIG_MISSING' }),
      expect.objectContaining({ key: 'PAYMENT_PUBLISHABLE_KEY', code: 'CONFIG_MISSING' }),
    ]);
    expect(findings(() => paymentWorkerSettingsFrom(empty, 'development'))).toEqual([
      expect.objectContaining({ key: 'PAYMENT_PROVIDER_SECRET', code: 'CONFIG_MISSING' }),
    ]);
  });

  test('a live key is refused in Development and Staging, and (OD-W6-09) in Production too', () => {
    expect(LIVE_KEY_ENVIRONMENTS).toEqual([]);
    for (const env of ['development', 'staging', 'production'] as const) {
      for (const prefix of ['sk', 'rk']) {
        const live = config({
          PAYMENT_PROVIDER_SECRET: new SecretValue(key(prefix, 'live')),
          PAYMENT_PUBLISHABLE_KEY: key('pk', 'live'),
        });
        // Production may select no provider at all, so it names that first
        const refused = env === 'production' ? [NO_PROVIDER] : [];
        expect(findings(() => paymentApiSettingsFrom(live, env))).toEqual([
          ...refused,
          expect.objectContaining({ key: 'PAYMENT_PROVIDER_SECRET', code: 'CONFIG_INVALID' }),
          expect.objectContaining({ key: 'PAYMENT_PUBLISHABLE_KEY', code: 'CONFIG_INVALID' }),
        ]);
        expect(
          findings(() =>
            paymentWorkerSettingsFrom(
              config({ PAYMENT_PROVIDER_SECRET: new SecretValue(key(prefix, 'live')) }),
              env,
            ),
          ),
        ).toEqual([...refused, expect.objectContaining({ key: 'PAYMENT_PROVIDER_SECRET' })]);
      }
      expect(
        findings(() =>
          paymentApiSettingsFrom(config({ PAYMENT_PUBLISHABLE_KEY: key('pk', 'live') }), env),
        ),
      ).toContainEqual(
        expect.objectContaining({ key: 'PAYMENT_PUBLISHABLE_KEY', code: 'CONFIG_INVALID' }),
      );
    }
  });

  test('a live key needs its environment named and every payment case proven, both', () => {
    const one = UNPROVEN_PAYMENT_CASES.slice(0, 1);
    expect(liveKeyRefusal('production', ['production'], [])).toBeNull();
    expect(liveKeyRefusal('production', [], [])).toContain('OD-W6-09');
    expect(liveKeyRefusal('production', ['production'], one)).toContain('1 payment cases');
    expect(liveKeyRefusal('staging', ['production'], [])).toContain('OD-W6-09');
    // with the list as it is, naming the environment opens nothing
    expect(liveKeyRefusal('production', ['production'])).toContain('unproven-cases.json');
  });

  test('the refusal of a live key says that payment cases are unproven', () => {
    const live = config({ PAYMENT_PROVIDER_SECRET: new SecretValue(key('rk', 'live')) });
    const said = findings(() => paymentWorkerSettingsFrom(live, 'production')).find(
      (one) => one.key === 'PAYMENT_PROVIDER_SECRET',
    );
    expect(said?.message).toContain(`${String(UNPROVEN_PAYMENT_CASES.length)} payment cases`);
  });

  test('Production refuses to start with a provider and names each test key, never a value', () => {
    for (const prefix of ['sk', 'rk']) {
      const test = config({ PAYMENT_PROVIDER_SECRET: new SecretValue(key(prefix, 'test')) });
      const found = findings(() => paymentApiSettingsFrom(test, 'production'));
      expect(found).toEqual([
        NO_PROVIDER,
        expect.objectContaining({ key: 'PAYMENT_PROVIDER_SECRET', code: 'CONFIG_INVALID' }),
        expect.objectContaining({ key: 'PAYMENT_PUBLISHABLE_KEY', code: 'CONFIG_INVALID' }),
      ]);
      expect(found[1]?.message).toContain('is a test-mode key, refused in production');
      expect(findings(() => paymentWorkerSettingsFrom(test, 'production'))).toEqual([
        NO_PROVIDER,
        expect.objectContaining({ key: 'PAYMENT_PROVIDER_SECRET', code: 'CONFIG_INVALID' }),
      ]);
    }
    // without a key too, and unselected still starts
    const empty = config({ PAYMENT_PROVIDER_SECRET: undefined });
    expect(findings(() => paymentWorkerSettingsFrom(empty, 'production'))).toContainEqual(
      NO_PROVIDER,
    );
    const off = config({ PAYMENT_PROVIDER: 'unselected' });
    expect(paymentApiSettingsFrom(off, 'production')).toEqual({ provider: 'unselected' });
    expect(paymentWorkerSettingsFrom(off, 'production')).toEqual({ provider: 'unselected' });
  });

  test('a key of the wrong kind is refused: a secret key where the publishable key goes, and the reverse', () => {
    expect(
      findings(() =>
        paymentApiSettingsFrom(config({ PAYMENT_PUBLISHABLE_KEY: SECRET }), 'development'),
      ),
    ).toEqual([
      expect.objectContaining({ key: 'PAYMENT_PUBLISHABLE_KEY', code: 'CONFIG_INVALID' }),
    ]);
    expect(
      findings(() =>
        paymentApiSettingsFrom(
          config({ PAYMENT_PROVIDER_SECRET: new SecretValue(PUBLISHABLE) }),
          'development',
        ),
      ),
    ).toEqual([
      expect.objectContaining({ key: 'PAYMENT_PROVIDER_SECRET', code: 'CONFIG_INVALID' }),
    ]);
    expect(
      findings(() =>
        paymentApiSettingsFrom(
          config({ PAYMENT_WEBHOOK_SECRET: new SecretValue(SECRET) }),
          'development',
        ),
      ),
    ).toEqual([expect.objectContaining({ key: 'PAYMENT_WEBHOOK_SECRET', code: 'CONFIG_INVALID' })]);
  });
});
