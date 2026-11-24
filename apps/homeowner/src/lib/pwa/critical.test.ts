import type { ApiClient, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createReporter } from '../reporting';
import { isCriticalPath, observeFirstTask, observeVersion } from './critical';

/** FIX-HO-018 test matrix T-CR-*: critical workflows, the refused build, the first task. */

describe('isCriticalPath', () => {
  it('holds capture and upload and the forms that keep work in memory (T-CR-1)', () => {
    for (const path of [
      '/diagnose/capture',
      '/diagnose/capture/',
      '/diagnose/intake',
      '/diagnose/book',
      '/property/onboard',
      '/property/onboard/equipment',
      '/sign-up',
      '/reset-password',
      '/account/passkeys',
      '/account/privacy',
      '/auth/callback',
    ]) {
      expect(isCriticalPath(path), path).toBe(true);
    }
  });

  it('does not hold the calm pages where an update or install may be offered', () => {
    for (const path of [
      '/',
      '/home',
      '/property',
      '/diagnose',
      '/diagnose/status',
      '/diagnose/result',
      '/diagnose/request',
      '/property/onboard/done',
      '/support',
      '/diagnose/captureX',
    ]) {
      expect(isCriticalPath(path), path).toBe(false);
    }
  });
});

function fakeApi(result: ApiResult<unknown>): ApiClient {
  return { call: () => Promise.resolve(result) } as unknown as ApiClient;
}

describe('observeVersion', () => {
  it('raises the required update on CLIENT_VERSION_UNSUPPORTED and still returns the failure (T-CR-2)', async () => {
    let raised = 0;
    const failure = {
      ok: false as const,
      failure: {
        kind: 'api' as const,
        status: 400,
        code: 'CLIENT_VERSION_UNSUPPORTED',
        message: 'm',
        retryable: false,
        details: {},
        correlationId: 'c',
      },
    };
    const api = observeVersion(fakeApi(failure), () => {
      raised += 1;
    });
    expect(await api.call('getCurrentUserContext', {})).toBe(failure);
    expect(raised).toBe(1);
  });

  it('ignores every other answer', async () => {
    let raised = 0;
    const onRaise = () => {
      raised += 1;
    };
    await observeVersion(
      fakeApi({ ok: true, status: 200, data: {}, replayed: false, correlationId: 'c' }),
      onRaise,
    ).call('getCurrentUserContext', {});
    await observeVersion(
      fakeApi({ ok: false, failure: { kind: 'network', correlationId: 'c' } }),
      onRaise,
    ).call('getCurrentUserContext', {});
    expect(raised).toBe(0);
  });
});

describe('observeFirstTask', () => {
  it('passes every report through and signals only the three server-confirmed first tasks (T-CR-3)', () => {
    const sent: string[] = [];
    let tasks = 0;
    const reporter = observeFirstTask(
      createReporter((report) => sent.push(report.name)),
      () => {
        tasks += 1;
      },
    );
    for (const name of [
      'sign_in_completed',
      'property_onboarding_started',
      'upload_started',
      'booking_offer_viewed',
    ]) {
      reporter.report({ kind: 'funnel', name, route: '/x' });
    }
    expect(tasks).toBe(0);
    reporter.report({ kind: 'error', name: 'capture_submitted', route: '/x' });
    expect(tasks).toBe(0);
    for (const name of ['property_created_viewed', 'capture_submitted', 'booking_request_sent']) {
      reporter.report({ kind: 'funnel', name, route: '/x' });
    }
    expect(tasks).toBe(3);
    expect(sent).toHaveLength(8);
  });
});
