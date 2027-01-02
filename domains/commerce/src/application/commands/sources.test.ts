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
// G-COM-002-6: the payout creation sweep's fee read of a recorded capture, held to the same rule
// G-COM-002-9: the search for a record whose answer was lost, and the confirmation that looks again
// G-COM-002-10: the read of a payout nobody reported on, asked by a person
const PROVIDER_CALLS =
  /\b(callPaymentProvider|resolvePaymentCall|settleFromRecordedEvent|readCaptureProcessingFee|readClosedCall|readSilentPayout|findCreatedRecord|confirmCreatedRecord|readPayeeStatus|askOnboardingAddress|readNothingTaken|readAndStorePayeeStatus|askPayeeStatus|askWhetherActive|isPayeeReadyForHold|readHold)\s*\(/g;
const PROVIDER_CALLERS: ReadonlySet<string> = new Set([
  'commands/advance.ts',
  'commands/provider-sweep.ts',
  // FIX-COM-002 Part 3 (P3-D7): the payout release's advance, run after the person's ask committed
  'commands/payout-advance.ts',
  // G-COM-002-1 (plan D-2): the card entry's two non-money calls, each in no transaction
  'commands/payment-entry.ts',
  // G-COM-002-6: the payout creation sweep reads a recorded capture's fee, in no transaction
  'commands/payout-creation.ts',
  // G-COM-005-9: a staff member's one more read of such a capture, in no transaction
  'commands/capture-check.ts',
  // FIX-COM-002 Part 11 (plan P11-D4): a staff member's onboarding start, one non-money call
  'commands/payee-onboarding.ts',
  // G-COM-002-9, G-COM-002-11 (b): a staff member settles an unclear customer record or payee
  // account through one shared path; its calls move no money
  'commands/record-recovery.ts',
  // G-COM-002-11 (a): a payee's status and another setup address; neither is a recorded call
  'commands/payee-setup-address.ts',
  // G-COM-002-7: whether a company's account is active, asked and stored in no transaction
  'commands/payee-status.ts',
  'commands/payout-evaluation.ts',
  // G-COM-006-1: until when a card hold is kept, read in no transaction
  'commands/hold-looks.ts',
]);

/** Time windows, and the comparisons that docs/implementation/FIX-COM-005-plan.md lists under G-COM-005-39. */
const TIMES_THAT_STAY: readonly string[] = [
  'application/commands/earlier-payouts.ts: askedAt.getTime() - REPORT_CLOCK_TOLERANCE_MS',
  'application/commands/earlier-requests.ts: item.updatedAt < call.answerPossibleUntil',
  'application/commands/earlier-requests.ts: item.updatedAt > request.updatedAt',
  'application/commands/every-hold.ts: item.updatedAt.getTime() >= lastAt',
  'application/commands/not-taken.ts: read.startedAt > call.answerPossibleUntil',
  'application/commands/not-taken.ts: read.startedAt >= until',
  'application/commands/payout-claims.ts: one.askedAt.getTime() - other.askedAt.getTime',
  'application/commands/payout-claims.ts: one.createdAt.getTime() - other.createdAt.getTime',
  'application/commands/payout-commands.ts: request.updatedAt >= answer.savedAt',
  'application/commands/provider-sweep.ts: kept.fact.recordedAt.getTime() >= decision.now.getTime(',
  'application/commands/refund-checks.ts: c.startedAt > call.answerPossibleUntil',
  'application/commands/refund-checks.ts: r.updatedAt < startedAt',
  'application/commands/refund-checks.ts: refund.updatedAt < startedAt',
  'application/commands/refund-cover.ts: a.askedAt.getTime() - b.askedAt.getTime',
  'application/commands/refund-cover.ts: of.askedAt >= found.askedAt',
  'application/commands/refund-cover.ts: other.askedAt < by.askedAt',
  'application/commands/refund-cover.ts: owedSince > askedAt',
  'application/commands/refund-news.ts: settledAt >= own.createdAt',
  'application/commands/saved-answers.ts: answer.savedAt.getTime() < SAVED_ANSWERS_SETTINGS.givingUpMs',
  'application/queries/kept-hold.ts: b.recordedAt.getTime() - a.recordedAt.getTime',
  'application/queries/queries.ts: b.createdAt.getTime() - a.createdAt.getTime',
  'domain/state-machines/dispute-result.ts: report.receivedAt.getTime() < startedAt.getTime(',
  'infrastructure/repositories/customer-reference-repository.ts: ORDER BY asked_at',
  'infrastructure/repositories/intent-repository.ts: ORDER BY asked_at',
  'infrastructure/repositories/intent-repository.ts: ORDER BY asked_at',
  'infrastructure/repositories/intent-repository.ts: ORDER BY i.asked_at',
  'infrastructure/repositories/intent-repository.ts: ORDER BY i.asked_at',
  'infrastructure/repositories/intent-repository.ts: ORDER BY i.resolved_at',
  'infrastructure/repositories/intent-repository.ts: asked_at < $1',
  'infrastructure/repositories/intent-repository.ts: i.asked_at < $1',
  'infrastructure/repositories/intent-repository.ts: i.resolved_at < $2',
  'infrastructure/repositories/intent-repository.ts: i.resolved_at >= $1',
  'infrastructure/repositories/intent-repository.ts: max(t.confirmed_at',
  'infrastructure/repositories/kept-hold-repository.ts: ORDER BY confirmed_at',
  'infrastructure/repositories/kept-hold-repository.ts: max(r.confirmed_at',
  'infrastructure/repositories/operation-repository.ts: ORDER BY recorded_at',
  'infrastructure/repositories/operation-repository.ts: recorded_at <= $1',
  'infrastructure/repositories/operation-repository.ts: recorded_at <= $1',
  'infrastructure/repositories/payee-onboarding-repository.ts: ORDER BY asked_at',
  'infrastructure/repositories/payee-status-repository.ts: ORDER BY asked_at',
  'infrastructure/repositories/payee-status-repository.ts: ORDER BY i.detected_at',
  'infrastructure/repositories/payee-status-repository.ts: asked_at > clock_timestamp(',
  'infrastructure/repositories/payment-repository.ts: ORDER BY c.confirmed_at',
  'infrastructure/repositories/payment-repository.ts: ORDER BY created_at',
  'infrastructure/repositories/payment-repository.ts: ORDER BY created_at',
  'infrastructure/repositories/payment-repository.ts: ORDER BY created_at',
  'infrastructure/repositories/payment-repository.ts: ORDER BY recorded_at',
  'infrastructure/repositories/payout-comparison-repository.ts: max(c.started_at',
  'infrastructure/repositories/payout-comparison-repository.ts: max(c.started_at',
  'infrastructure/repositories/payout-comparison-repository.ts: r.asked_at < $3',
  'infrastructure/repositories/payout-comparison-repository.ts: r.asked_at > l.last_whole',
  'infrastructure/repositories/payout-release-repository.ts: ORDER BY r.asked_at',
  'infrastructure/repositories/payout-release-repository.ts: ORDER BY r.resolved_at',
  'infrastructure/repositories/payout-release-repository.ts: ORDER BY r.resolved_at',
  'infrastructure/repositories/payout-release-repository.ts: f.recorded_at < $1',
  'infrastructure/repositories/payout-release-repository.ts: i.detected_at >= r.resolved_at',
  'infrastructure/repositories/payout-release-repository.ts: r.resolved_at < $1',
  'infrastructure/repositories/payout-repository.ts: ORDER BY created_at',
  'infrastructure/repositories/payout-repository.ts: ORDER BY p.created_at',
  'infrastructure/repositories/payout-repository.ts: ORDER BY recorded_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY detected_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY detected_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY detected_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY f.created_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY f.created_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY f.recorded_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY i.detected_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY known.created_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY o.detected_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY r.asked_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY r.created_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY r.recorded_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY r.recorded_at',
  'infrastructure/repositories/records-repositories.ts: ORDER BY r.recorded_at',
  'infrastructure/repositories/records-repositories.ts: f.recorded_at < $1',
  'infrastructure/repositories/records-repositories.ts: f.recorded_at < $1',
  'infrastructure/repositories/records-repositories.ts: f.recorded_at <= i.detected_at',
  'infrastructure/repositories/records-repositories.ts: held.requested_at <= i.resolved_at',
  'infrastructure/repositories/records-repositories.ts: max(item.updated_at',
  'infrastructure/repositories/unreadable-event-repository.ts: ORDER BY created_at',
  'infrastructure/repositories/unreadable-event-repository.ts: ORDER BY i.detected_at',
  'infrastructure/repositories/unreadable-event-repository.ts: ORDER BY u.created_at',
  'infrastructure/repositories/unreadable-event-repository.ts: ORDER BY u.created_at',
  'payments: silent-payouts.ts: read.started_at < from',
  'payments: sql.ts: ORDER BY a.saved_at',
  'payments: sql.ts: ORDER BY a.saved_at',
  'payments: sql.ts: ORDER BY a.saved_at',
  'payments: sql.ts: ORDER BY created_at',
  'payments: sql.ts: a.saved_at <= $2',
  'payments: sql.ts: a.saved_at <= $2',
  'payments: sql.ts: clock_timestamp() < created_at',
  // G-PROD-006-5: whether a call is younger than the 30 days that receipts are kept, so only how long ago it was
  'payments: sql.ts: created_at > (now(',
  'payments: sql.ts: created_at > clock_timestamp(',
];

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

  // G-COM-005-44: the key of a hold never reaches Commerce; the one key that it hands on is that of a card entry
  test('only the card entry names a key for the browser', () => {
    const named = sources
      .filter(({ text }) => /clientToken|client_secret|clientSecret/.test(text))
      .map(({ name }) => name);
    expect(named).toEqual(['commands/payment-entry.ts']);
  });

  test('no cross-domain port is handed a transaction', () => {
    const portCalls =
      /\.(approvedScope|partiesOfRequest|organizationsOf|evaluate|preview|valuesOf)\s*\(([^)]*)\)/g;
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
    expect(advance.text).toMatch(
      /prepared\.kind === 'CALL' && providers !== undefined && !onlyReads\)/,
    );
    expect(advance.text).toMatch(/options\.read === true && providers !== undefined\)/);
  });
  // FIX-COM-004 re-review N-1: no call is sent without the work-order check right before it
  test('the one send site is preceded by the chargeability check, which reads the record and the state', () => {
    const sends = sources.flatMap(({ name, text }) =>
      [...text.matchAll(/\bcallPaymentProvider\s*\(/g)].map(() => name),
    );
    // FIX-COM-002 Part 3 (P3-D7): the payout release's advance is the second send site, held below
    // G-COM-002-1: the card entry sends two calls that move no money and need no chargeability
    // check; held below to exactly those two operations
    // FIX-COM-002 Part 11: the onboarding start sends one call that moves no money; held below
    expect(sends).toEqual([
      'commands/advance.ts',
      'commands/payee-onboarding.ts',
      'commands/payment-entry.ts',
      'commands/payment-entry.ts',
      'commands/payout-advance.ts',
      'commands/record-recovery.ts',
    ]);
    // G-COM-002-9, G-COM-002-11 (b): the shared staff repeat sends what its two commands name: one
    // operation each, and neither moves money
    for (const [name, operation] of [
      ['commands/customer-record.ts', 'createCustomerReference'],
      ['commands/payee-account.ts', 'onboardPayee'],
    ] as const) {
      const command = sources.find((s) => s.name === name);
      if (command === undefined) throw new Error(`scan missed ${name}`);
      expect([...command.text.matchAll(/\boperation: '(\w+)'/g)].map((m) => m[1])).toEqual([
        operation,
      ]);
    }
    const onboarding = sources.find((s) => s.name === 'commands/payee-onboarding.ts');
    if (onboarding === undefined) throw new Error('scan missed payee-onboarding.ts');
    expect(
      [
        ...onboarding.text.matchAll(
          /callPaymentProvider\(\s*database,\s*providers,\s*\{\s*operation: '(\w+)'/g,
        ),
      ].map((m) => m[1]),
    ).toEqual(['onboardPayee']);
    const entry = sources.find((s) => s.name === 'commands/payment-entry.ts');
    if (entry === undefined) throw new Error('scan missed payment-entry.ts');
    expect(
      [
        ...entry.text.matchAll(
          /callPaymentProvider\(\s*database,\s*providers,\s*\{\s*operation: '(\w+)'/g,
        ),
      ].map((m) => m[1]),
    ).toEqual(['createCustomerReference', 'createPaymentEntry']);
    const advance = sources.find((s) => s.name === 'commands/advance.ts');
    if (advance === undefined) throw new Error('scan missed advance.ts');
    // G-COM-002-23: only a refund is sent without it, because it gives money back; G-COM-004-1: a
    // release asks the opposite, that the job ended. ADR-0023 RH-12: a replaced hold is freed whatever became of
    // the job, because the new one covers it
    expect(advance.text).toMatch(
      /const \{ operation \} = prepared\.request;\s*const withheld =\s*operation === 'refund' \|\| prepared\.freesReplaced\s*\? undefined\s*: operation === 'releaseAuthorization'\s*\? await withholdIfJobNotEnded\([^;]*\)\s*: await withholdIfNotChargeable\([^;]*\);\s*if \(withheld !== undefined\) return withheld;\s*\}\s*if \(replayed !== undefined\) \{\s*outcome = replayed;\s*\} else if \(prepared\.kind === 'CALL' && providers !== undefined && !onlyReads\) \{\s*const stillOpen = intentStillOpen\([^;]*\);\s*const sent = await callPaymentProvider\(/,
    );
    // FIX-COM-005 (plans R-9 and F-8): a refund's claim waits for dispute reports being saved, before every other lock (G-COM-002-26); then the claim checks the intent, then the time since the first try (G-COM-005-25), then the earlier charges, then
    // that a refund is of no disputed payment and not sent by whoever dealt with a dispute of it (G-COM-002-26, G-COM-005-34), then the refunds this one replaces; G-COM-005-40: that no record of money given back another way waits; G-COM-002-23: that all refunds fit in the charge; G-COM-002-14: and that no earlier hold, raise or refund is in the way, nor was one doubted since this refund was asked for; G-COM-005-13: that every earlier refund was checked
    expect(advance.text).toMatch(
      /beforeSend: async \(tx\) => \{\s*if \(prepared\.request\.operation === 'refund'\) \{\s*await runtime\.reconciliation\.lockDisputeReports\(tx, 'SEND'\);\s*\}\s*await stillOpen\(tx\);\s*await requireRepeatWindow\(runtime, tx, operationId\);\s*await noChargeSinceFirstTry\(runtime, tx, operationId\);\s*await earlierAttemptsStillDeclined\(runtime, tx, operationId\);\s*const stop = await disputeStopsRefund\(runtime, tx, operationId, sentAgainBy\);\s*if \(stop !== undefined\) throw new RefundRetryBlocked\(stop\);\s*if \(!\(await replacedRefundsStillFailed\(runtime, tx, operationId\)\)\) \{\s*throw new RefundRetryBlocked\('REPLACED_REFUND_IN_DOUBT'\);\s*\}\s*if \(!\(await noOutsideRecordOfRefund\(runtime, tx, operationId\)\)\) \{\s*throw new RefundRetryBlocked\('OUTSIDE_RECORD_WAITING'\);\s*\}\s*if \(!\(await refundsFitTheCharge\(runtime, tx, operationId\)\)\) \{\s*throw new RefundRetryBlocked\('EXCEEDS_CHARGE'\);\s*\}\s*await withholdBehindEarlierRequest\(runtime, tx, operationId\);\s*const about = await refundNewsSinceAsked\(runtime, tx, operationId\);\s*if \(about !== undefined\) throw new RefundRetryBlocked\('NEWS_SINCE_ASKED', about\);\s*await withholdBehindUncheckedRefund\(runtime, tx, operationId\);\s*await requireReleaseStillSafe\(runtime, tx, operationId\);\s*\}/,
    );
    const check = advance.text.slice(
      advance.text.indexOf('async function withholdIfNotChargeable('),
      advance.text.indexOf('export interface AdvanceOptions'),
    );
    expect(check).toMatch(/readPaymentCall\(tx, operationId\)/);
    // G-COM-002-22: the work order's state and the job's assignment, in the one place that knows both
    expect(check).toMatch(/await mayStillAskFor\(runtime, workOrderId\)/);
    // PR #579 HIGH review, finding 1: the payout send re-reads the rule and the facts right before it
    const payout = sources.find((s) => s.name === 'commands/payout-advance.ts');
    if (payout === undefined) throw new Error('scan missed payout-advance.ts');
    expect(payout.text).toMatch(
      /const withheld = await withholdIfNotEligible\([^;]*\);\s*if \(withheld !== undefined\) return withheld;\s*outcome = await callPaymentProvider\(/,
    );
    const recheck = payout.text.slice(
      payout.text.indexOf('async function withholdIfNotEligible('),
      payout.text.indexOf('export async function advancePayoutRelease('),
    );
    expect(recheck).toMatch(/readPaymentCall\(tx, operationId\)/);
    expect(recheck).toMatch(/releaseRuleOf\(runtime, payout/);
    expect(recheck).toMatch(/eligibilityFactsOf\(runtime, tx, payout\)/);
    expect(recheck).toMatch(/evaluatePayoutEligibility\(/);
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

describe('G-COM-005-39: what came first is counted, and not read from a clock', () => {
  const TIME =
    '(?:asked|created|updated|started|stored|closed|read|saved|confirmed|recorded|received|kept|notTaken|settled|detected|resolved)(?:At|_at)';
  const COMPARED = new RegExp(
    `[\\w.]*\\b${TIME}(?:\\.getTime\\(\\))?\\s*[<>]=?\\s*[\\w.$(]+|[\\w.]+(?:\\(\\))?\\s*[<>]=?\\s*[\\w.]*\\b${TIME}\\b|(?:max\\(|ORDER BY )[\\w.]*\\b${TIME}\\b|[\\w.]*\\b${TIME}(?:\\.getTime\\(\\))?\\s*-\\s*[\\w.]+`,
    'g',
  );
  const comparedIn = (text: string) => [...text.matchAll(COMPARED)].map(([found]) => found);
  const base = fileURLToPath(new URL('../../', import.meta.url));
  const found = [
    ['', base],
    ['payments: ', `${base}../../../platform/payments/src/`],
  ]
    .flatMap(([where = '', dir = '']) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter(
          (name) =>
            name.endsWith('.ts') && !/(\.(test|test-support)|(^|\/)testing)\.ts$/.test(name),
        )
        .flatMap((name) =>
          comparedIn(stripComments(readFileSync(`${dir}${name}`, 'utf8'))).map(
            (one) => `${where}${name}: ${one}`,
          ),
        ),
    )
    .sort();

  test('the probe is real: a report beside a read is found, in code and in SQL', () => {
    expect(comparedIn('return read.readAt > receivedAt;')).toHaveLength(1);
    expect(comparedIn('reported !== null && reported > read.startedAt')).toHaveLength(1);
    expect(comparedIn('AND f.created_at >= $3')).toHaveLength(1);
    expect(comparedIn('SELECT max(k.created_at) FROM')).toHaveLength(1);
    expect(comparedIn('ORDER BY c.started_at DESC LIMIT 1')).toHaveLength(1);
    expect(comparedIn('ORDER BY r.asked_at, r.created_at, r.id')).toHaveLength(1);
    expect(comparedIn('(a, b) => a.askedAt.getTime() - b.askedAt.getTime()')).toHaveLength(1);
    expect(comparedIn('report.storedOrder >= read.readOrder')).toEqual([]);
  });

  test('no new comparison of these times: which of two things came first is asked of their orders', () => {
    // each of these asks how long ago something was, or is named in the plan as one that stays a time
    expect(found).toEqual(TIMES_THAT_STAY);
  });
});

describe('G-COM-005-56: what is read once is only the regular check of payouts, and the staff page of a payment', () => {
  const uses = (name: string): string[] =>
    sources.flatMap(({ name: module, text }) =>
      [...text.matchAll(new RegExp(`(?<!function )\\b${name}\\b(?!\\.js)`, 'g'))].map(() => module),
    );

  test('no send, release, retry or confirmation reads through it', () => {
    // the import and the one use, in `showUndecidedRequest`, which only the sweep calls
    // and the import and the one use for the staff page, which only the query `getPaymentAsStaff` calls
    expect(uses('readOnce').sort()).toEqual([
      'commands/payout-outcome.ts',
      'commands/payout-outcome.ts',
      'queries/one-moment.ts',
      'queries/one-moment.ts',
    ]);
    expect(new Set(uses('staffPaymentFactsNow'))).toEqual(
      new Set(['queries/one-moment.ts', 'queries/queries.ts']),
    );
    // each read has a memory of its own; the look whether something moved, and the lock, never go through it
    expect(sources.find(({ name }) => name === 'queries/one-moment.ts')?.text).toMatch(
      /read: \(\) => readStaffPaymentFacts\(runtime, readOnce\(tx\), paymentId\),\s*alsoStands: async \(facts\) =>\s*itemsOf\(await runtime\.reconciliation\.listReconciliationItemsForPayment\(tx, paymentId\)\)/,
    );
    expect(new Set(uses('showUndecidedRequest'))).toEqual(new Set(['commands/payout-sweep.ts']));
    const outcome = sources.find(({ name }) => name === 'commands/payout-outcome.ts')?.text ?? '';
    const shows = outcome.slice(outcome.indexOf('export async function showUndecidedRequest('));
    // the locks come first; what it reads goes to the two questions; the alert is opened by the transaction itself
    expect(shows).toMatch(
      /await lockReleaseRequests\(runtime, tx, .*const reading = readOnce\(tx\);\s*if \(\s*!\(await isPayoutContested\(runtime, reading, payout, intent\)\) &&\s*!\(await isOutcomeUndecided\(runtime, reading, payout, intent\)\)\s*\) \{\s*return undefined;\s*\}\s*await openItemForRelease\(runtime, tx, /s,
    );
    expect(shows.match(/\breading\b/g)).toHaveLength(3);
  });
});

describe('FIX-COM-005 box 4: how many people close an item of a payment is decided in one place', () => {
  const askers = (name: string): string[] =>
    sources
      .filter(({ text }) => new RegExp(`(?<!function )\\b${name}\\s*\\(`).test(text))
      .map((module) => module.name)
      .sort();

  test('the command that closes it and the page of staff ask the same question', () => {
    expect(askers('twoNeededToClose')).toEqual(['commands/reconcile.ts', 'queries/alert-view.ts']);
    expect(askers('twoNeededFor')).toEqual(['commands/payout-outcome.ts']);
    expect(askers('meaningOfItem')).toEqual(['commands/alert-settlement.ts']);
  });
});

describe('G-COM-002-33: whether a refund was paid is answered in one place', () => {
  const askers = (name: string): string[] =>
    sources
      .filter(({ text }) => new RegExp(`(?<!function )\\b${name}\\s*\\(`).test(text))
      .map((module) => module.name);

  test('only refund-record.ts reads what the provider\u2019s record or a report says about a refund', () => {
    // a request may be ended as never arrived only if nothing at all was ever said of it (G-COM-002-16), which
    // is asked for every kind of request
    const everyKind = ['commands/not-taken.ts', 'commands/refund-record.ts'];
    expect(askers('closedCallDoubts').sort()).toEqual(everyKind);
    expect(askers('wasRefundReported')).toEqual(['commands/refund-record.ts']);
    expect(askers('closedCallLastShown').sort()).toEqual(everyKind);
    // whether a hold was shown as charged is asked in one place too, for every request about it
    expect(askers('closedCallShowedCharge')).toEqual(['commands/holds.ts']);
    // the other one asks whether an unclear report is there at all
    expect(askers('hasReportedRefund').sort()).toEqual([
      'commands/earlier-requests.ts',
      'commands/refund-record.ts',
    ]);
  });

  test('everybody who may give the money back again asks it', () => {
    expect(askers('wasRefundSaidPaid').sort()).toEqual([
      'commands/earlier-requests.ts',
      'commands/not-taken.ts',
      // a refund that was pending and then shown as failed is owed again (G-COM-002-16)
      'commands/reconcile.ts',
      'commands/refund-attempts.ts',
      'commands/refund-checks.ts',
      'commands/refund-found.ts',
      'commands/refund-unpaid.ts',
      'commands/refund-withdraw.ts',
    ]);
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
      // never a person's question or order: an order may send a call the provider did not take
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

describe('FIX-COM-002 Part 3 (P3-D7, P3-D8): a payout is released only by a person, and asked only once recorded', () => {
  const find = (name: string) => {
    const found = sources.find((s) => s.name === name);
    if (found === undefined) throw new Error(`scan missed ${name}`);
    return found;
  };

  test('only the person-initiated ReleasePayout names requestPayoutRelease; no job, sweep or consumer does', () => {
    const naming = sources
      .filter(({ text }) => /\brequestPayoutRelease\s*\(/.test(text))
      .map(({ name }) => name)
      .sort();
    expect(naming).toEqual(['commands/payout-commands.ts']);
    const command = find('commands/payout-commands.ts');
    // the ask carries a person: the user actor of the route, never a system actor
    expect(command.text).toMatch(
      /requestPayoutRelease\(payout, \{\s*facts,\s*rule,\s*now: runtime\.clock\(\),\s*actor: personOf\(actor\),\s*\}\)/,
    );
    expect(command.text).toMatch(/const actor = userActor\(input\.actor, name\);/);
    // the advance names only the provider's answers, never the ask
    for (const name of [
      'commands/payout-advance.ts',
      'commands/sweep.ts',
      'commands/provider-sweep.ts',
    ]) {
      expect(find(name).text, name).not.toMatch(/requestPayoutRelease|releasePayoutCommand/);
    }
  });

  test('FIX-COM-002 Part 10: only the person-initiated RetryFailedPayout names retryPayoutRelease; no job, sweep or consumer does', () => {
    const naming = sources
      .filter(({ text }) => /\bretryPayoutRelease\s*\(/.test(text))
      .map(({ name }) => name)
      .sort();
    expect(naming).toEqual(['commands/payout-commands.ts']);
    const command = find('commands/payout-commands.ts');
    expect(command.text).toMatch(
      /retryPayoutRelease\(payout, \{\s*facts,\s*rule,\s*now: runtime\.clock\(\),\s*actor: personOf\(actor\),\s*\}\)/,
    );
    // the retry and the release share one ask, which takes the route's user actor
    expect(command.text).toMatch(
      /export async function retryFailedPayoutCommand\([^)]*\): Promise<PayoutCommandResult> \{\s*return askRelease\(runtime, tx, input, RETRY\);/,
    );
    const callers = sources
      .filter(({ text }) => /\bretryFailedPayoutCommand\b/.test(text))
      .map(({ name }) => name)
      .sort();
    expect(callers).toEqual(['commands/payout-commands.ts']);
  });

  // the commands of FIX-COM-005 that move money again are pressed by a person; nothing else names them
  const naming = (pattern: RegExp) =>
    sources
      .filter(({ text }) => pattern.test(text))
      .map(({ name }) => name)
      .sort();

  test('FIX-COM-005: only the person-initiated RetryDeclinedCapture names retryDeclinedCapture; no job, sweep, report or advance does', () => {
    expect(naming(/\bretryDeclinedCapture\s*\(/)).toEqual(['commands/payment-commands.ts']);
    expect(naming(/\bretryDeclinedCaptureCommand\b/)).toEqual(['commands/payment-commands.ts']);
    expect(find('commands/payment-commands.ts').text).toMatch(
      /retryDeclinedCapture\(payment, \{\s*actor: personOf\(actor\),/,
    );
  });

  test('G-COM-005-9: only the person-initiated StartPayoutAgain names startPayoutAgain; no job, sweep, report or advance does', () => {
    expect(naming(/\bstartPayoutAgain\s*\(/)).toEqual(['commands/payout-commands.ts']);
    expect(naming(/\bstartPayoutAgainCommand\b/)).toEqual(['commands/payout-commands.ts']);
    expect(find('commands/payout-commands.ts').text).toMatch(
      /startPayoutAgain\(payout, \{\s*facts,\s*rule,\s*now: runtime\.clock\(\),\s*actor: personOf\(actor\),\s*\}\)/,
    );
  });

  test('FIX-COM-005: only the person-initiated RetryDeclinedRefund replaces a refund; no job, sweep, report or advance does', () => {
    expect(naming(/\bretryDeclinedRefund\s*\(/)).toEqual(['commands/refund-retry.ts']);
    // G-COM-005-13: a refund also fails when a person withdraws one that was never sent
    // G-COM-002-23: and one that counted again, once a read of the provider's record that a person asked
    // for shows it as not paid. It fails, and nothing is sent
    expect(naming(/\bfailRefund\s*\(/)).toEqual([
      'commands/refund-attempts.ts',
      'commands/refund-retry.ts',
      'commands/refund-withdraw.ts',
    ]);
    expect(naming(/\bfailCountedRefundAgain\b/)).toEqual([
      'commands/advance.ts',
      'commands/refund-attempts.ts',
    ]);
    expect(
      find('commands/advance.ts').text.match(/failCountedRefundAgain\(runtime, tx, /g),
    ).toHaveLength(1);
    expect(find('commands/advance.ts').text).toMatch(
      /read\.finding === 'DECLINED' &&\s*\(await failCountedRefundAgain\(/,
    );
    expect(find('commands/refund-withdraw.ts').text).toMatch(
      /withdrawUnsentRefund\(payment, \{\s*actor: personOf\(actor\),/,
    );
    expect(find('commands/refund-retry.ts').text).toMatch(
      /retryDeclinedRefund\(payment, \{\s*actor: personOf\(actor\),/,
    );
  });

  test('the release records its intent in the ask transaction and names no provider call', () => {
    const command = find('commands/payout-commands.ts');
    expect(command.text).not.toMatch(/callPaymentProvider|resolvePaymentCall/);
    const ask = command.text.slice(
      command.text.indexOf('export async function releasePayoutCommand('),
    );
    // the ask runs in the route's request transaction and opens none of its own
    expect(ask).not.toMatch(/\.transaction\s*\(/);
    expect(ask.indexOf('recordReleaseIntent(')).toBeGreaterThan(0);
    expect(ask).toMatch(/followUp: Object\.freeze\(\{ operationId: intent\.operationId \}\)/);
  });

  test('the payout send rebuilds its request from a recorded, unresolved intent, and a replay never re-sends', () => {
    const advance = find('commands/payout-advance.ts');
    expect([...advance.text.matchAll(/\bcallPaymentProvider\s*\(/g)]).toHaveLength(1);
    expect(advance.text).toMatch(
      /const prepared = await database\.transaction\(\(tx\) => prepare\(runtime, tx, operationId\)\);\s*if \(prepared\.kind === 'RESOLVED'\) return/,
    );
    const prepare = advance.text.slice(
      advance.text.indexOf('async function prepare('),
      advance.text.indexOf('export async function advancePayoutRelease('),
    );
    expect(prepare).toMatch(/loadReleaseIntent\(tx, operationId\)/);
    expect(prepare).toMatch(/if \(intent\.resolution !== null\) return/);
    expect(advance.text).toMatch(
      /if \(recorded\?\.status === 'NOT_APPLIED'\) \{[^}]*outcome = Object\.freeze\(\{ kind: 'RESULT', result: recorded, replayed: true/,
    );
  });
});
