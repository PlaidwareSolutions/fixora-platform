import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { ACCOUNT_ERASURE_HELD_ACTION } from './erasure-held-report.js';

/**
 * FIX-OPS-005 D-10 (plan section 4): the audit inventory, held two ways. Every audit action the
 * Operations sources write is listed here, and every listed action is written by a source. The
 * manual action's finishing row is written from its state (`operations.manual-action.<state>`), so
 * its three terminal states are listed. The tests that assert each row's content are named in the
 * plan; a new action without a row here, or a row whose action vanished, fails by name.
 */
const OPERATIONS_AUDIT_ACTIONS: readonly string[] = Object.freeze([
  'operations.case.created',
  'operations.case.signal-recorded',
  'operations.case.viewed',
  'operations.case.assigned',
  'operations.case.escalated',
  'operations.case.note-added',
  'operations.case.resolved',
  'operations.case.closed',
  'operations.manual-action.proposed',
  'operations.manual-action.authorized',
  'operations.manual-action.execution-started',
  'operations.manual-action.succeeded',
  'operations.manual-action.rejected',
  'operations.manual-action.failed',
  'account-erasure.held',
]);

const SOURCE = fileURLToPath(new URL('../..', import.meta.url));

function sources(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (entry.name.endsWith('.ts') && !/\.test(-support)?\.ts$/.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

/** The audit actions a source writes: `action: '...'` literals, state commands and the finishing template. */
function writtenActions(): Set<string> {
  const actions = new Set<string>();
  for (const file of sources(SOURCE)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\baction:\s*'([a-z][a-z0-9.-]+)'/g)) {
      if (m[1] !== undefined) actions.add(m[1]);
    }
    // a state command names its audit action as its second argument: stateCommand('Name', 'action', ...)
    for (const m of text.matchAll(/stateCommand\(\s*'[A-Za-z]+',\s*'([a-z][a-z0-9.-]+)'/g)) {
      if (m[1] !== undefined) actions.add(m[1]);
    }
    if (text.includes('action: `operations.manual-action.${saved.state.toLowerCase()}`')) {
      for (const state of ['succeeded', 'rejected', 'failed']) {
        actions.add(`operations.manual-action.${state}`);
      }
    }
    if (/\baction:\s*ACCOUNT_ERASURE_HELD_ACTION\b/.test(text)) {
      actions.add(ACCOUNT_ERASURE_HELD_ACTION);
    }
  }
  return actions;
}

describe('FIX-OPS-005: the Operations audit inventory', () => {
  test('every audit action the sources write is listed, and every listed action is written', () => {
    expect([...writtenActions()].sort()).toEqual([...OPERATIONS_AUDIT_ACTIONS].sort());
  });
});
