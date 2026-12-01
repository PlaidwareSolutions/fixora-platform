import { describe, expect, it } from 'vitest';

import {
  FUNNEL_EVENTS,
  type ClientReport,
  type ReportStamp,
  appStamp,
  createReporter,
} from './reporting';
import { TELEMETRY_EVENTS } from './telemetry/events';

const JOB = '2b8f7a4e-0000-4000-8000-000000000001';
const CORRELATION = '22222222-2222-4222-8222-222222222222';

function collect(stamp?: () => ReportStamp) {
  const seen: ClientReport[] = [];
  const reporter = createReporter((report) => seen.push(report), stamp);
  return { seen, reporter };
}

describe('the client reporter (FIX-TECH-001 D9, made strict by FIX-TECH-019 D-3 to D-6)', () => {
  it('passes a report of the allowed fields', () => {
    const { seen, reporter } = collect();
    reporter.report({
      kind: 'error',
      name: 'load_failed',
      route: '/home',
      state: 'unexpected',
      correlationId: CORRELATION,
    });
    expect(seen).toEqual([
      {
        kind: 'error',
        name: 'load_failed',
        route: '/home',
        state: 'unexpected',
        correlationId: CORRELATION,
      },
    ]);
  });

  it.each([
    { token: 'x' },
    { authorization: 'Bearer x' },
    { email: 'person@example.test' },
    { subject: 'provider-subject' },
    { sessionId: 'x' },
    { idempotencyKey: 'x' },
    { password: 'x' },
    { technicianId: 'abcdef12' },
    { marketId: 'acd061c7-60c3-4619-b6e2-c138cbb34abe' },
    { route: 'person@example.test' },
    { name: 'a b c' },
    // FIX-TECH-019: a name outside the catalog, the wrong kind, a stamped field passed by a caller
    { name: 'made_up_event' },
    { name: 'load_failed' },
    { app: 'technician' },
    { build: 'b1' },
    { network: 'online' },
    { correlationId: 'not-a-uuid' },
    { operation: 'notAnOperation' },
    { code: '29.7604' },
    { state: 'Leaking pipe' },
  ])('drops a report carrying %j', (extra) => {
    const { seen, reporter } = collect();
    reporter.report({ kind: 'funnel', name: 'sign_in_started', route: '/sign-in', ...extra });
    expect(seen).toEqual([]);
  });

  it('turns every route into its page template: no job id ever leaves in a route (D-4)', () => {
    const { seen, reporter } = collect();
    reporter.report({ kind: 'funnel', name: 'findings_viewed', route: `/jobs/${JOB}/findings` });
    reporter.report({
      kind: 'funnel',
      name: 'findings_viewed',
      route: '/jobs/[requestId]/findings',
    });
    reporter.report({ kind: 'funnel', name: 'jobs_viewed', route: '/no/such/page' });
    expect(seen.map((r) => r.route)).toEqual([
      '/jobs/[requestId]/findings',
      '/jobs/[requestId]/findings',
      'unmatched',
    ]);
    expect(JSON.stringify(seen)).not.toContain(JOB);
  });

  it('accepts the literal "unmatched" as a route, so currentRoute() labels instead of dropping (review minor 5)', () => {
    const { seen, reporter } = collect();
    reporter.report({ kind: 'funnel', name: 'offline_entered', route: 'unmatched' });
    expect(seen.map((r) => r.route)).toEqual(['unmatched']);
    // and only the exact literal: nothing can ride on it (second review, minor 3)
    for (const route of [
      'unmatched MARIA',
      'unmatchedZIP_77406',
      'unmatched/29.7604',
      'unmatched/',
      'UNMATCHED',
      ' unmatched',
    ]) {
      reporter.report({ kind: 'funnel', name: 'offline_entered', route });
    }
    expect(seen.map((r) => r.route)).toEqual(['unmatched']);
  });

  it('drops an event that carries an optional field outside its catalog row (review minor 3)', () => {
    const { seen, reporter } = collect();
    // findings_viewed carries no optional field; offline_entered no code; load_failed no operation
    reporter.report({ kind: 'funnel', name: 'findings_viewed', route: '/sync', state: 'offline' });
    reporter.report({ kind: 'funnel', name: 'offline_entered', route: '/sync', code: 'network' });
    reporter.report({
      kind: 'error',
      name: 'load_failed',
      route: '/sync',
      operation: 'getTechnicianFindings',
    });
    expect(seen).toEqual([]);
    reporter.report({ kind: 'error', name: 'load_failed', route: '/sync', state: 'offline' });
    expect(seen).toHaveLength(1);
  });

  it('workflow_abandoned carries exactly one closed stage, and no other event may carry a stage (Part 2 D-2, R6)', () => {
    const { seen, reporter } = collect();
    const route = `/jobs/${JOB}/findings`;
    const base = { kind: 'funnel', name: 'workflow_abandoned', route } as const;
    // no stage, another app code, a server code, a stage-shaped word, a state, a correlation id
    reporter.report(base);
    reporter.report({ ...base, code: 'network' });
    reporter.report({ ...base, code: 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE' });
    reporter.report({ ...base, code: 'words_typed' });
    reporter.report({ ...base, code: 'entry_unsent', state: 'offline' });
    reporter.report({ ...base, code: 'entry_unsent', correlationId: CORRELATION });
    reporter.report({ ...base, kind: 'error', code: 'entry_unsent' });
    // a stage on another event that carries codes
    reporter.report({ kind: 'error', name: 'runtime_error', route, code: 'confirm_open' });
    reporter.report({ kind: 'error', name: 'api_failed', route, code: 'photo_unsent' });
    expect(seen).toEqual([]);
    for (const code of ['entry_unsent', 'photo_unsent', 'confirm_open']) {
      reporter.report({ ...base, code });
    }
    expect(seen).toEqual(
      ['entry_unsent', 'photo_unsent', 'confirm_open'].map((code) => ({
        kind: 'funnel',
        name: 'workflow_abandoned',
        route: '/jobs/[requestId]/findings',
        code,
      })),
    );
  });

  it('stamps the app, the build id and the network state (D-6)', () => {
    const { seen, reporter } = collect(() => ({
      app: 'technician',
      build: 'bAbc123',
      network: 'offline',
    }));
    reporter.report({ kind: 'funnel', name: 'sync_center_viewed', route: '/sync' });
    expect(seen).toEqual([
      {
        kind: 'funnel',
        name: 'sync_center_viewed',
        route: '/sync',
        app: 'technician',
        build: 'bAbc123',
        network: 'offline',
      },
    ]);
    expect(appStamp('not a build')().build).toBe('unknown');
    expect(appStamp('bAbc-123')().build).toBe('bAbc-123');
  });

  it('never lets a broken sink reach the screen', () => {
    const reporter = createReporter(() => {
      throw new Error('sink down');
    });
    expect(() => {
      reporter.report({ kind: 'funnel', name: 'sync_center_viewed', route: '/sync' });
    }).not.toThrow();
  });

  it('lists the funnel events once each: the catalog funnel names', () => {
    expect(new Set(FUNNEL_EVENTS).size).toBe(FUNNEL_EVENTS.length);
    expect([...FUNNEL_EVENTS]).toEqual(
      Object.entries(TELEMETRY_EVENTS)
        .filter(([, e]) => e.kind === 'funnel')
        .map(([n]) => n),
    );
    expect(FUNNEL_EVENTS).toContain('pwa_update_available');
    expect(FUNNEL_EVENTS).not.toContain('load_failed');
  });
});
