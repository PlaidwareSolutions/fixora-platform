import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { CaseAgeSection } from '../../components/cases/case-age';
import { render, scriptedProvider, testServices } from '../test-services';
import type { CaseDeps } from './case-api';
import { type CaseAge, ageText, readCaseAge } from './case-age';

/**
 * The case's age (FIX-OPSW-013; AC-1, AC-2): the read's path, the server's seconds as words, the
 * section showing the server's measure only, and no goal, band or mark anywhere in the code.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const AGE: CaseAge = {
  case_id: CASE_ID,
  state: 'OPEN',
  opened_at: '2026-12-01T09:00:00.000Z',
  measured_at: '2026-12-01T12:30:10.000Z',
  age_seconds: 12_610,
};

describe('readCaseAge (D-1)', () => {
  it('reads the case age from the staff route and maps a refusal by its code', async () => {
    const parts = testServices(scriptedProvider());
    await parts.session.restore();
    const seen: string[] = [];
    const responses = [
      new Response(JSON.stringify({ data: AGE, meta: { request_id: KEY, correlation_id: KEY } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      new Response(
        JSON.stringify({
          error: {
            code: 'OPERATIONS_CASE_NOT_FOUND',
            message: 'SERVER PROSE',
            retryable: false,
            details: {},
          },
        }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      ),
    ];
    const api = createApiClient({
      baseUrl: 'https://api.example.test',
      client: { app: 'operations-web', version: 't', buildId: 't' },
      credential: () => 'credential.for.test',
      fetch: (url, init) => {
        seen.push(
          `${init?.method ?? 'GET'} ${typeof url === 'string' ? url : url instanceof URL ? url.href : url.url}`,
        );
        const next = responses.shift();
        if (next === undefined) throw new Error('no scripted response');
        return Promise.resolve(next);
      },
    });
    const deps: CaseDeps = {
      api,
      session: parts.session,
      drafts: createDraftStore(() => 1),
      sleep: () => Promise.resolve(),
    };
    expect(await readCaseAge(deps, CASE_ID)).toEqual({ ok: true, data: AGE, replayed: false });
    expect(seen[0]).toBe(
      `GET https://api.example.test/api/v1/manage/ops/cases/${CASE_ID}/sla-status`,
    );
    const refused = await readCaseAge(deps, CASE_ID);
    if (refused.ok) throw new Error('expected a refusal');
    expect(refused.refusal.id).toBe('case_not_found');
    expect(JSON.stringify(refused.refusal)).not.toContain('SERVER PROSE');
  });
});

describe('ageText (D-2)', () => {
  it.each([
    [0, 'Under a minute'],
    [59, 'Under a minute'],
    [60, '1 minute'],
    [119, '1 minute'],
    [3_599, '59 minutes'],
    [3_600, '1 hour'],
    [7_199, '1 hour'],
    [12_610, '3 hours'],
    [172_799, '47 hours'],
    [172_800, '2 days'],
    [864_000, '10 days'],
    [Number.MAX_SAFE_INTEGER, '104249991374 days'],
  ])('%d seconds is "%s"', (seconds, text) => {
    expect(ageText(seconds)).toBe(text);
  });

  it('shows no age for a value that is not whole seconds from zero up', () => {
    expect(ageText(-1)).toBe('Unknown');
    expect(ageText(1.5)).toBe('Unknown');
    expect(ageText(Number.NaN)).toBe('Unknown');
    expect(ageText(Number.POSITIVE_INFINITY)).toBe('Unknown');
  });
});

describe('CaseAgeSection (AC-1, AC-2)', () => {
  const html = (age: CaseAge) =>
    render(
      testServices(scriptedProvider()).services,
      <CaseAgeSection
        age={{
          state: { phase: 'ready', data: age },
          refresh: () => undefined,
          busy: false,
          offline: false,
        }}
      />,
    );

  it('shows the server’s age and the time the server measured it, with no control', () => {
    const out = html(AGE);
    expect(out).toContain('<dd data-testid="case-age">3 hours</dd>');
    expect(out).toContain('Dec 1, 2026, 6:30 AM CST');
    expect(out).not.toMatch(/<button|<form|<a |<input/);
  });

  it('follows the server’s seconds, not the two times (nothing is worked out here)', () => {
    // the server's count wins even when the two times would give another answer
    expect(html({ ...AGE, age_seconds: 7_200 })).toContain(
      '<dd data-testid="case-age">2 hours</dd>',
    );
  });

  it('a young and a very old case render the same but for the age words (no mark from the age)', () => {
    const young = html({ ...AGE, age_seconds: 60 });
    const old = html({ ...AGE, age_seconds: 10_000_000 });
    expect(young).toContain('>1 minute<');
    expect(old).toContain('>115 days<');
    expect(old.replace('>115 days<', '>1 minute<')).toBe(young);
  });

  it('names the time since opening, not a wait (a closed case is counted too)', () => {
    const out = html({ ...AGE, state: 'CLOSED' });
    expect(out).toContain('Time since opened');
    expect(out).not.toMatch(/Waiting|Open for/);
  });

  it('loading, a failed read and a stale answer each say so, with no control', () => {
    const base = { refresh: () => undefined, busy: false, offline: false };
    const refusal = { id: 'forbidden', effect: 'keep', reference: 'r' } as const;
    const services = testServices(scriptedProvider()).services;
    const loading = render(
      services,
      <CaseAgeSection age={{ ...base, busy: true, state: { phase: 'loading' } }} />,
    );
    expect(loading).toContain('Reading the time since opened.');
    expect(loading).toContain('aria-busy="true"');
    expect(loading).not.toContain('data-testid="case-age"');
    const failed = render(
      services,
      <CaseAgeSection age={{ ...base, state: { phase: 'failed', refusal } }} />,
    );
    expect(failed).not.toContain('data-testid="case-age"');
    expect(failed).toContain('role="alert"');
    const stale = render(
      services,
      <CaseAgeSection age={{ ...base, state: { phase: 'ready', data: AGE, stale: refusal } }} />,
    );
    expect(stale).toContain('<dd data-testid="case-age">3 hours</dd>');
    expect(stale).toContain('role="alert"');
    for (const out of [loading, failed, stale]) {
      expect(out).not.toMatch(/<button|<form|<a |<input/);
    }
  });

  it('no goal, band, colour or mark of lateness in the age code (OD-W8-05 B)', () => {
    const root = join(import.meta.dirname, '..', '..');
    for (const file of ['lib/cases/case-age.ts', 'components/cases/case-age.tsx']) {
      const code = readFileSync(join(root, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
      expect(code, file).not.toMatch(/overdue|at[ _-]risk|\bSLA\b|threshold|breach/i);
      expect(code, file).not.toMatch(/\b(red|amber|green|yellow)\b/i);
      expect(code, file).not.toMatch(/Date\.now|new Date\(\)/);
      // the server's count is used once, as the words' input, and nowhere else
      const uses = code.match(/age_seconds/g) ?? [];
      const asWords = code.match(/ageText\(state\.data\.age_seconds\)/g) ?? [];
      expect(uses.length, file).toBe(asWords.length);
      expect(code, file).not.toMatch(/className=\{/);
    }
  });
});
