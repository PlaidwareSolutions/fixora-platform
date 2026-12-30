import { describe, expect, it } from 'vitest';

import type { TimelineEntry, TimelinePage } from '../../lib/cases/timeline';
import type { CaseTimeline } from '../../lib/cases/use-case-data';
import { render, scriptedProvider, testServices } from '../../lib/test-services';
import { TimelineSection } from './timeline-section';

/**
 * The timeline section (FIX-OPSW-004 D-2, D-4; AC-1, AC-2), rendered to static markup: it shows only
 * the entries the server returned, as kinds, times, producers and identifiers, and holds no control
 * but "Show later entries", which changes nothing.
 */
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const SUBJECT = '00000301-0000-4000-8000-000000000000';

const entry = (n: number, type: string, producer: string): TimelineEntry => ({
  entry_id: `0000000${String(n)}-0000-4000-8000-000000000000`,
  event_id: `abcdef0${String(n)}-0000-4000-8000-000000000000`,
  event_type: type,
  event_version: 2,
  producer,
  subject_type: 'SERVICE_REQUEST',
  subject_id: SUBJECT,
  occurred_at: '2026-12-01T09:00:00.000Z',
});

const page = (entries: TimelineEntry[], nextAfter: string | null = null): TimelinePage => ({
  case_id: CASE_ID,
  subject_type: 'SERVICE_REQUEST',
  subject_id: SUBJECT,
  entries,
  next_after: nextAfter,
});

const timelineOf = (p: TimelinePage, over: Partial<CaseTimeline> = {}): CaseTimeline => ({
  read: {
    state: { phase: 'ready', data: p },
    refresh: () => undefined,
    busy: false,
    offline: false,
  },
  entries: p.entries,
  hasMore: p.next_after !== null,
  loadingMore: false,
  moreRefusal: undefined,
  showMore: () => undefined,
  ...over,
});

const html = (t: CaseTimeline): string =>
  render(testServices(scriptedProvider()).services, <TimelineSection timeline={t} />);

describe('TimelineSection', () => {
  it('shows each returned entry as kind, version, producer, time and identifiers, in the order sent', () => {
    const out = html(
      timelineOf(
        page([
          entry(1, 'fixora.diagnosis_ai.diagnostic_case_created', 'diagnosis-ai'),
          entry(2, 'fixora.service_execution.work_order_completed', 'service-execution'),
        ]),
      ),
    );
    expect(out).toContain('Diagnostic case created');
    expect(out).toContain('Event from Diagnosis AI');
    expect(out).toContain('<code>fixora.service_execution.work_order_completed</code> version 2');
    // the codes are one press away, never in the line a person reads
    expect(out).toMatch(/<details class="support"><summary>Details for support<\/summary>/);
    expect(out).toContain('abcdef01');
    expect(out.indexOf('Diagnostic case created')).toBeLessThan(
      out.indexOf('Work order completed'),
    );
    expect((out.match(/data-entry=/g) ?? []).length).toBe(2);
  });

  it('holds no form, link or action button (AC-1: the timeline never enables an action)', () => {
    const out = html(timelineOf(page([entry(1, 'fixora.x.y_happened', 'commerce')])));
    expect(out).not.toMatch(/<form|<a |<button|<input|<select/);
  });

  it('offers only "Show later entries" when the server says more follow, off while reading or offline', () => {
    const more = timelineOf(page([entry(1, 'fixora.x.y', 'commerce')], 'cursor'));
    const out = html(more);
    expect(out.match(/<button/g)?.length).toBe(1);
    expect(out).toContain('Show later entries');
    expect(out).not.toContain('disabled');
    expect(html({ ...more, read: { ...more.read, offline: true } })).toContain('disabled');
    expect(html({ ...more, loadingMore: true })).toContain('Reading later entries');
  });

  it('says when nothing is recorded, and shows a refused read in its own words', () => {
    expect(html(timelineOf(page([])))).toContain('data-testid="timeline-empty"');
    const refused = html(
      timelineOf(page([]), {
        read: {
          state: {
            phase: 'failed',
            refusal: { id: 'case_not_found', effect: 'refetch', reference: 'ref-1' },
          },
          refresh: () => undefined,
          busy: false,
          offline: false,
        },
      }),
    );
    expect(refused).toContain('data-refusal="case_not_found"');
    expect(refused).not.toContain('data-entry=');
  });
});
