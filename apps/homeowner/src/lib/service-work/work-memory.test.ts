import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { CurrentWorkOrder } from './read';
import type { WorkOutcome } from './work-status';
import { createStartedMemory, refreshesWork, startedFor } from './work-memory';

const R = '33333333-3333-4333-8333-333333333333';
const R2 = '44444444-4444-4444-8444-444444444444';
const work = (outcome: WorkOutcome): CurrentWorkOrder => ({
  kind: 'work',
  id: R2,
  outcome,
  earlierIds: [],
  neverStarted: false,
});

describe('FIX-HO-011 review m4: the arrived card never comes back after work began', () => {
  it('first load with nothing known: the Wave 4 view (the fail-closed placeholder)', () => {
    expect(startedFor(createStartedMemory(), R, undefined)).toBe(false);
  });

  it('a server answer decides and is remembered; a later failure, unreadable or unknown answer keeps it', () => {
    const memory = createStartedMemory();
    expect(startedFor(memory, R, work('in_progress'))).toBe(true);
    expect(startedFor(memory, R, undefined)).toBe(true);
    expect(startedFor(memory, R, { kind: 'unreadable' })).toBe(true);
    expect(startedFor(memory, R, work('neutral'))).toBe(true);
    // another request is not affected
    expect(startedFor(memory, R2, undefined)).toBe(false);
  });

  it('a new server answer always wins over the memory', () => {
    const memory = createStartedMemory();
    startedFor(memory, R, work('completed'));
    expect(startedFor(memory, R, work('confirmed'))).toBe(false);
    expect(startedFor(memory, R, undefined)).toBe(false);
    startedFor(memory, R, work('in_progress'));
    expect(startedFor(memory, R, { kind: 'none' })).toBe(false);
  });

  it('clear forgets everything (sign-out)', () => {
    const memory = createStartedMemory();
    startedFor(memory, R, work('in_progress'));
    memory.clear();
    expect(startedFor(memory, R, undefined)).toBe(false);
  });
});

describe('FIX-HO-011 review m3: the request page stops asking once the work order is closed or cancelled', () => {
  it('no read on a tick after a terminal answer; every other answer keeps asking', () => {
    expect(refreshesWork(work('closed'))).toBe(false);
    expect(refreshesWork(work('cancelled'))).toBe(false);
    for (const o of [
      'reviewing',
      'confirmed',
      'in_progress',
      'change_waiting',
      'completed',
      'neutral',
    ] as const)
      expect(refreshesWork(work(o)), o).toBe(true);
    expect(refreshesWork(undefined)).toBe(true);
    expect(refreshesWork({ kind: 'none' })).toBe(true);
    expect(refreshesWork({ kind: 'unreadable' })).toBe(true);
  });

  it('the request page uses both rules, the memory is cleared at sign-out, and nothing is stored', () => {
    const screen = readFileSync(
      resolve(import.meta.dirname, '../../components/tracking/tracking-screens.tsx'),
      'utf8',
    );
    expect(screen).toContain('if (tick > 0 && refreshesWork(work)) retry();');
    expect(screen).toContain('const started = startedFor(STARTED_MEMORY, requestId, work);');
    expect(screen).toMatch(/signed_out'\) STARTED_MEMORY\.clear\(\)/);
    const memory = readFileSync(resolve(import.meta.dirname, 'work-memory.ts'), 'utf8');
    expect(/localStorage|sessionStorage|indexedDB|document\.cookie/.test(memory)).toBe(false);
  });
});
