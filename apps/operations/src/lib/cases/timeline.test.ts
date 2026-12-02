import { createApiClient } from '@fixora/api-client';
import { createDraftStore } from '@fixora/staff-shell';
import { describe, expect, it } from 'vitest';

import { scriptedProvider, testServices } from '../test-services';
import type { CaseDeps } from './case-api';
import {
  PRODUCER_LABEL,
  TIMELINE_PAGE_SIZE,
  type TimelineEntry,
  appendPage,
  eventLabel,
  producerLabel,
  readTimeline,
} from './timeline';

/**
 * The timeline read through the real `@fixora/api-client` and session controller over a recording
 * `fetch` (FIX-OPSW-004 D-1, D-2): the path and query the server receives, and the refusal mapping.
 * Then the presentation helpers: labels never replace the type, and paging keeps each entry once.
 */
const KEY = '55555555-5555-4555-8555-555555555555';
const META = { request_id: KEY, correlation_id: KEY };
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const BASE = 'https://api.example.test/api/v1/manage';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function setup(responses: Response[]) {
  const parts = testServices(scriptedProvider());
  await parts.session.restore();
  const seen: { method: string; url: string }[] = [];
  const api = createApiClient({
    baseUrl: 'https://api.example.test',
    client: { app: 'operations-web', version: 't', buildId: 't' },
    credential: () => 'credential.for.test',
    fetch: (url, init) => {
      seen.push({
        method: init?.method ?? 'GET',
        url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      });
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
  return { deps, seen };
}

const entry = (n: number): TimelineEntry => ({
  entry_id: `0000000${String(n)}-0000-4000-8000-000000000000`,
  event_id: `0000001${String(n)}-0000-4000-8000-000000000000`,
  event_type: 'fixora.service_execution.work_order_completed',
  event_version: 1,
  producer: 'service-execution',
  subject_type: 'SERVICE_REQUEST',
  subject_id: '00000301-0000-4000-8000-000000000000',
  occurred_at: `2026-12-01T09:0${String(n)}:00.000Z`,
});

describe('readTimeline (D-1, D-2)', () => {
  it('reads the first page with the page size and no cursor', async () => {
    const page = {
      case_id: CASE_ID,
      subject_type: 'SERVICE_REQUEST',
      subject_id: entry(1).subject_id,
      entries: [entry(1)],
      next_after: null,
    };
    const { deps, seen } = await setup([json(200, { data: page, meta: META })]);
    const result = await readTimeline(deps, CASE_ID);
    expect(result).toEqual({ ok: true, data: page, replayed: false });
    expect(seen).toEqual([
      {
        method: 'GET',
        url: `${BASE}/ops/cases/${CASE_ID}/timeline?limit=${String(TIMELINE_PAGE_SIZE)}`,
      },
    ]);
  });

  it('reads a later page after the last entry shown', async () => {
    const after = entry(2).entry_id;
    const page = {
      case_id: CASE_ID,
      subject_type: 'SERVICE_REQUEST',
      subject_id: entry(1).subject_id,
      entries: [],
      next_after: null,
    };
    const { deps, seen } = await setup([json(200, { data: page, meta: META })]);
    await readTimeline(deps, CASE_ID, after);
    const url = new URL(seen[0]?.url ?? '');
    expect(url.pathname).toBe(`/api/v1/manage/ops/cases/${CASE_ID}/timeline`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      after,
      limit: String(TIMELINE_PAGE_SIZE),
    });
  });

  it('maps a missing case to its own refusal and never shows the server prose', async () => {
    const { deps } = await setup([
      json(404, {
        error: {
          code: 'OPERATIONS_CASE_NOT_FOUND',
          message: 'SERVER PROSE',
          retryable: false,
          details: {},
        },
      }),
    ]);
    const result = await readTimeline(deps, CASE_ID);
    if (result.ok) throw new Error('expected a refusal');
    expect(result.refusal.id).toBe('case_not_found');
    expect(JSON.stringify(result.refusal)).not.toContain('SERVER PROSE');
  });
});

describe('the timeline presentation (D-2)', () => {
  it('names an event from its type, and keeps an unreadable type as sent', () => {
    expect(eventLabel('fixora.service_execution.work_order_completed')).toBe(
      'Work order completed',
    );
    expect(eventLabel('fixora.diagnosis_ai.diagnostic_case_created')).toBe(
      'Diagnostic case created',
    );
    expect(eventLabel('fixora.x.')).toBe('fixora.x.');
  });

  it('names every registered producer, and shows an unknown producer as sent', async () => {
    const { readFile } = await import('node:fs/promises');
    const registry = JSON.parse(
      await readFile(
        new URL('../../../../../contracts/events/registry.json', import.meta.url),
        'utf8',
      ),
    ) as { events: { owner: string }[] };
    const owners = [...new Set(registry.events.map((e) => e.owner))].sort();
    expect(owners.filter((o) => PRODUCER_LABEL[o] === undefined)).toEqual([]);
    expect(producerLabel('a-new-domain')).toBe('a-new-domain');
  });

  it('appends a later page in order and keeps each entry once', () => {
    const shown = [entry(1), entry(2)];
    expect(appendPage(shown, [entry(2), entry(3)]).map((e) => e.entry_id)).toEqual(
      [entry(1), entry(2), entry(3)].map((e) => e.entry_id),
    );
  });
});

describe('the later pages of a timeline (D-3; review M-1, L-4, L-5)', () => {
  const base = {
    case_id: CASE_ID,
    subject_type: 'SERVICE_REQUEST',
    subject_id: entry(1).subject_id,
    entries: [entry(1), entry(2)],
    next_after: entry(2).entry_id,
  };

  it('shows later pages only with the read of the first page they followed', async () => {
    const { visibleLater } = await import('./use-case-data');
    const later = {
      base,
      entries: [entry(1), entry(2), entry(3)],
      nextAfter: null,
      refusal: undefined,
    };
    expect(visibleLater(later, base)).toBe(later);
    // a new read of the first page is a new object, even when its content is the same
    expect(visibleLater(later, { ...base })).toBeUndefined();
    expect(visibleLater(later, undefined)).toBeUndefined();
  });

  it('appends an answered page, and reads the first page again on an empty page or a refetch refusal', async () => {
    const { afterLaterPage } = await import('./use-case-data');
    const cursor = entry(2).entry_id;
    const answered = afterLaterPage(base, base.entries, cursor, {
      ok: true,
      replayed: false,
      data: { ...base, entries: [entry(3)], next_after: null },
    });
    expect(answered.refetch).toBe(false);
    expect(answered.later.entries.map((e) => e.entry_id)).toEqual(
      [1, 2, 3].map((n) => entry(n).entry_id),
    );
    expect(answered.later.nextAfter).toBeNull();

    const gone = afterLaterPage(base, base.entries, cursor, {
      ok: true,
      replayed: false,
      data: { ...base, entries: [], next_after: null },
    });
    expect(gone.refetch).toBe(true);
    expect(gone.later.nextAfter).toBe(cursor);

    const missing = afterLaterPage(base, base.entries, cursor, {
      ok: false,
      refusal: { id: 'case_not_found', effect: 'refetch', reference: 'r' },
    });
    expect(missing.refetch).toBe(true);
    expect(missing.later.refusal?.id).toBe('case_not_found');
    expect(missing.later.entries).toBe(base.entries);

    const down = afterLaterPage(base, base.entries, cursor, {
      ok: false,
      refusal: { id: 'unavailable', effect: 'retry', reference: 'r' },
    });
    expect(down.refetch).toBe(false);
    expect(down.later.nextAfter).toBe(cursor);
  });
});
