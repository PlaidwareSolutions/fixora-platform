import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { stripComments } from '../../domain/state-machines/strip-comments.test-support.js';

/**
 * Source scans of the FIX-COM-002 application layer (plan section 6; the FIX-COM-006 hand-off:
 * "a source scan of this domain's `application/` holds that no call sits inside a
 * `database.transaction` callback"). Lexical, so they see what the text says, not what runs: a call
 * hidden behind an alias would pass. They pin the shape the review reads.
 *
 * 1. Only `commands/advance.ts` names `callPaymentProvider` or `resolvePaymentCall`, and never inside
 *    the parentheses of a `.transaction(` call.
 * 2. The commands that run in the route's request transaction (the ask) name neither, so a provider
 *    is never reached from inside it (ADR-0019 PC-4).
 * 3. No module reaches a port method directly (`.gateway.`, `.payouts.`): every call goes through the
 *    payments package's one orchestrator.
 * 4. No port of another domain is handed a transaction: the cross-domain reads open their own on the
 *    decision pool (ADR-0011 T2, P1; the FIX-SVC-006 hand-off).
 * 5. No shipped module imports a `/testing` entry or names the test fact builder.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(name))
  .map((name) => ({ name, text: stripComments(readFileSync(`${root}${name}`, 'utf8')) }));

// FIX-COM-004 Part 3: the provider sweep's bound read and its re-settlement of a recorded event
// (the payments package's own transaction) are held to the same rule
const PROVIDER_CALLS = /\b(callPaymentProvider|resolvePaymentCall|settleFromRecordedEvent)\s*\(/g;
const PROVIDER_CALLERS: ReadonlySet<string> = new Set([
  'commands/advance.ts',
  'commands/provider-sweep.ts',
]);

/** The index ranges inside the parentheses of every `.transaction(` call. */
function transactionRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(/\.transaction\s*\(/g)) {
    const open = match.index + match[0].length - 1;
    let depth = 0;
    for (let i = open; i < text.length; i += 1) {
      const c = text[i];
      if (c === '(') depth += 1;
      else if (c === ')') {
        depth -= 1;
        if (depth === 0) {
          ranges.push([open, i]);
          break;
        }
      }
    }
  }
  return ranges;
}

function callsInsideTransactions(text: string): string[] {
  const ranges = transactionRanges(text);
  return [...text.matchAll(PROVIDER_CALLS)]
    .filter((m) => ranges.some(([from, to]) => m.index > from && m.index < to))
    .map((m) => m[1] ?? '');
}

describe('FIX-COM-002: the application layer reaches the provider only outside a transaction', () => {
  test('the scan sees the application modules', () => {
    const names = sources.map((s) => s.name).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        'commands/advance.ts',
        'commands/payment-commands.ts',
        'commands/reconcile.ts',
        'queries/queries.ts',
      ]),
    );
  });

  test('only the advance and the provider sweep name the provider orchestrator, and never inside a .transaction( callback', () => {
    for (const { name, text } of sources) {
      const named = [...text.matchAll(PROVIDER_CALLS)].length > 0;
      expect(named, name).toBe(PROVIDER_CALLERS.has(name));
      expect(callsInsideTransactions(text), name).toEqual([]);
    }
  });

  test('the probe is real: a call inside a transaction callback is found', () => {
    expect(
      callsInsideTransactions(
        'await db.transaction(async (tx) => { await callPaymentProvider(db, p, c, x); });',
      ),
    ).toEqual(['callPaymentProvider']);
    expect(
      callsInsideTransactions(
        'const a = await db.transaction((tx) => read(tx)); await callPaymentProvider(db, p, c, x);',
      ),
    ).toEqual([]);
  });

  test('no module reaches a port method directly', () => {
    for (const { name, text } of sources) {
      expect(/\.(gateway|payouts)\./.test(text), name).toBe(false);
    }
  });

  test('no cross-domain port is handed a transaction', () => {
    const portCalls =
      /\.(approvedScope|partiesOfRequest|organizationsOf|evaluate|valuesOf)\s*\(([^)]*)\)/g;
    for (const { name, text } of sources) {
      for (const match of text.matchAll(portCalls)) {
        expect(/\btx\b/.test(match[2] ?? ''), `${name}: ${match[0]}`).toBe(false);
      }
    }
  });

  test('no shipped module imports a /testing entry or names the test fact builder', () => {
    for (const { name, text } of sources) {
      expect(/from '[^']*\/testing'/.test(text), name).toBe(false);
      expect(
        /testPaymentFact|createScriptedPaymentProvider|registerPaymentProviders/.test(text),
        name,
      ).toBe(false);
    }
  });
  // FIX-COM-004 review MINOR-2: the sweep can never reach the provider
  test('the sweep names no provider call, advances record-only, and the record-only advance holds no provider', () => {
    const sweep = sources.find((s) => s.name === 'commands/sweep.ts');
    const advance = sources.find((s) => s.name === 'commands/advance.ts');
    if (sweep === undefined || advance === undefined) throw new Error('scan missed a module');
    expect(sweep.text).not.toMatch(/callPaymentProvider|resolvePaymentCall|providers/);
    expect(sweep.text).toMatch(/advancePaymentIntent\([^)]*\{\s*recordOnly: true,/);
    // the providers of a record-only advance are undefined, and every provider call needs them
    expect(advance.text).toMatch(
      /const providers = recordOnly \? undefined : requireProviders\(runtime\);/,
    );
    const calls = [
      ...advance.text.matchAll(/(callPaymentProvider|resolvePaymentCall)\(database, providers,/g),
    ];
    expect(calls).toHaveLength(2);
    expect(advance.text).toMatch(/prepared\.kind === 'CALL' && providers !== undefined\)/);
    expect(advance.text).toMatch(/options\.read === true && providers !== undefined\)/);
  });
  // FIX-COM-004 re-review N-1: no call is sent without the work-order check right before it
  test('the one send site is preceded by the chargeability check, which reads the record and the state', () => {
    const sends = sources.flatMap(({ name, text }) =>
      [...text.matchAll(/\bcallPaymentProvider\s*\(/g)].map(() => name),
    );
    expect(sends).toEqual(['commands/advance.ts']);
    const advance = sources.find((s) => s.name === 'commands/advance.ts');
    if (advance === undefined) throw new Error('scan missed advance.ts');
    expect(advance.text).toMatch(
      /const withheld = await withholdIfNotChargeable\([^;]*\);\s*if \(withheld !== undefined\) return withheld;\s*outcome = await callPaymentProvider\(/,
    );
    const check = advance.text.slice(
      advance.text.indexOf('async function withholdIfNotChargeable('),
      advance.text.indexOf('export interface AdvanceOptions'),
    );
    expect(check).toMatch(/readPaymentCall\(tx, operationId\)/);
    expect(check).toMatch(/approvedScopeOf\(runtime, workOrderId\)/);
    expect(check).toMatch(/WORK_ORDER_STATES_REFUSING_CHARGE\.has/);
  });
  // FIX-COM-004 Part 2 (P2-D4; FIX-COM-006 second review B1): the recorder runs in the receipt's
  // transaction only: it opens none, calls no provider and reads no port of another domain
  test('the webhook recorder opens no transaction, calls no provider and reaches no other domain', () => {
    const recorder = sources.find((s) => s.name === 'commands/provider-webhook.ts');
    if (recorder === undefined) throw new Error('scan missed provider-webhook.ts');
    expect(recorder.text).not.toMatch(/\.transaction\s*\(/);
    expect(recorder.text).not.toMatch(/requireDatabase|runtime\.database/);
    expect(recorder.text).not.toMatch(
      /callPaymentProvider|resolvePaymentCall|observeProviderFact|requireProviders|\.gateway\.|\.payouts\./,
    );
    expect(recorder.text).not.toMatch(
      /approvedScopeOf|runtime\.(approvedScope|parties|memberships|policy)/,
    );
  });
});

describe('FIX-COM-004 Part 3: the provider sweep never sends a call', () => {
  const sweep = sources.find((s) => s.name === 'commands/provider-sweep.ts');

  test('it names no send, and every advance it runs is record-only under its own actor', () => {
    if (sweep === undefined) throw new Error('provider-sweep.ts not found');
    expect(sweep.text).not.toMatch(/\bcallPaymentProvider\b/);
    const advances = [...sweep.text.matchAll(/advancePaymentIntent\(([^)]*)\)/g)];
    expect(advances.length).toBeGreaterThan(0);
    for (const advance of advances) {
      expect(advance[1]).toMatch(/\{\s*recordOnly: true, actor: RUN\.actor\s*\}/);
      // never a person's READ, which may send a call the provider did not take
      expect(advance[1]).not.toMatch(/\bread\b/);
    }
  });

  test('the provider calls and the re-settlement are guarded against a surrounding transaction', () => {
    if (sweep === undefined) throw new Error('provider-sweep.ts not found');
    expect(sweep.text).toMatch(
      /outsideAnyTransaction\('settleFromRecordedEvent'\);\s*settlement = await settleFromRecordedEvent\(/,
    );
    expect(sweep.text).toMatch(
      /outsideAnyTransaction\('resolvePaymentCall'\);\s*try \{\s*const resolved = await resolvePaymentCall\(/,
    );
  });
});
