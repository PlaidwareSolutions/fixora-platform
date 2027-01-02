import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * Source scans of FIX-COM-006 plan D-6, D-7 and D-3 (ADR-0019 PC-7): provider facts are created only
 * by this package's own modules; the test-only builder, the scripted fake and the testing entry are
 * named by no production source of the repository; the webhook normaliser has one production caller,
 * the API's payments webhook route; and no port type names card, bank, tax or secret data. Lexical
 * scans, not proof: the real guards are that the mint is not exported and that the rules accept only
 * a registered fact. Known limits (review m6): a name assembled at run time, a re-export under
 * another name, a dynamic import of a computed specifier, and code outside `apps/`, `domains/`,
 * `platform/` and `packages/` `src/` directories are not seen; a mention in a comment of a test is
 * not production code, but a mention in a comment of production code is reported conservatively by
 * the scans that do not strip comments.
 */
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const own = fileURLToPath(new URL('./', import.meta.url));

function productionSources(): string[] {
  const roots = ['apps', 'domains', 'platform', 'packages'];
  const found: string[] = [];
  for (const root of roots) {
    for (const pkg of readdirSync(`${repository}${root}`, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      const src = `${repository}${root}/${pkg.name}/src`;
      let entries;
      try {
        entries = readdirSync(src, { recursive: true, withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !/\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) continue;
        const path = `${entry.parentPath}/${entry.name}`;
        if (/\.(test|spec)\.[a-z]+$|\.test-support\.ts$/.test(entry.name)) continue;
        if (/\/(test-support|__tests__|node_modules|dist|generated)\//.test(path)) continue;
        found.push(path.slice(repository.length));
      }
    }
  }
  return found;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const sources = productionSources();
const text = (path: string): string => readFileSync(`${repository}${path}`, 'utf8');

const MINT = /\bmintPaymentFact\b/;
const TEST_ONLY =
  /\btestPaymentFact\b|\bcreateScriptedPaymentProvider\b|platform-payments\/testing/;
const WEBHOOK_READER = /\b(readPaymentWebhook|settleCallFromWebhook)\b/;
// PC-7's third source, a person's status read: silent-payouts (G-COM-002-10), and closed-calls, a
// refund whose request was closed (G-COM-005-13)
const MINTING_MODULES = [
  'facts',
  'record',
  'reads',
  'silent-payouts',
  'closed-calls',
  'webhook-facts',
  'testing',
].map((name) => `platform/payments/src/${name}.ts`);

describe('provider facts are created only by the payments package (PC-7)', () => {
  test('the scan sees the repository', () => {
    expect(sources.length).toBeGreaterThan(100);
    for (const path of MINTING_MODULES) expect(sources).toContain(path);
  });

  test('no production source outside the minting modules names mintPaymentFact', () => {
    for (const path of sources) {
      if (MINTING_MODULES.includes(path)) continue;
      expect(text(path), path).not.toMatch(MINT);
    }
  });

  test('the package entry does not export the mint', () => {
    expect(readFileSync(`${own}index.ts`, 'utf8')).not.toMatch(MINT);
  });

  test('no production source names the test-only builder, the scripted fake or the testing entry', () => {
    for (const path of sources) {
      if (path === 'platform/payments/src/testing.ts') continue;
      expect(stripComments(text(path)), path).not.toMatch(TEST_ONLY);
    }
  });

  test('the webhook normaliser has one production caller: the payments webhook route', () => {
    const callers = sources.filter(
      (path) =>
        WEBHOOK_READER.test(stripComments(text(path))) &&
        !path.startsWith('platform/payments/src/'),
    );
    expect(callers).toEqual(['apps/api/src/routes/payments-webhook.ts']);
  });
});

/**
 * FIX-COM-004 Part 3 (ADR-0019 PC-7 amendment of 2026-12-01, condition 4): a fact rebuilt from a
 * stored webhook record has exactly one production caller, Commerce's provider sweep; and the
 * receipt it checks (condition 1) is the one `receiveOnce` of `@fixora/platform-idempotency` writes,
 * held equal by text because this package cannot depend on that one.
 */
const RESTORE = /\brestoreRecordedWebhookFact\b/;
const RESTORE_CALLER = 'domains/commerce/src/application/commands/provider-sweep.ts';

describe('the restore of a recorded webhook fact (PC-7 amendment)', () => {
  test('condition 4: one production caller outside the package, the Commerce provider sweep', () => {
    const callers = sources.filter(
      (path) =>
        RESTORE.test(stripComments(text(path))) && !path.startsWith('platform/payments/src/'),
    );
    expect(callers).toEqual([RESTORE_CALLER]);
    // the caller names it once: one call site
    expect(
      stripComments(text(RESTORE_CALLER)).match(/\brestoreRecordedWebhookFact\(/g),
    ).toHaveLength(1);
  });

  test('condition 1: the receipt read names the table, operation prefix and status receiveOnce writes', () => {
    const idempotency = text('platform/idempotency/src/sql.ts');
    const ours = readFileSync(`${own}sql.ts`, 'utf8');
    const prefixOf = (source: string, name: string): string | undefined =>
      new RegExp(`${name} = '([^']*)'`).exec(source)?.[1];
    expect(prefixOf(ours, 'WEBHOOK_RECEIPT_OPERATION_PREFIX')).toBe(
      prefixOf(idempotency, 'WEBHOOK_OPERATION_PREFIX'),
    );
    expect(idempotency).toMatch(
      /INSERT INTO platform\.idempotency_records \(operation, idempotency_key, request_hash, status, expires_at, accepted_no\) VALUES \(\$1, \$2, \$3, 'completed', /,
    );
    expect(ours).toMatch(
      /FROM platform\.idempotency_records WHERE operation = \$1 AND idempotency_key = \$2 AND status = 'completed'/,
    );
  });
});

/** Review C2 and C5: who may register providers, call them, read them and normalise their webhooks. */
const callersOf = (pattern: RegExp): string[] =>
  sources.filter(
    (path) => pattern.test(stripComments(text(path))) && !path.startsWith('platform/payments/src/'),
  );
const COMPOSITION = /^apps\/[a-z-]+\/src\/(composition\/[^/]+\.ts|bootstrap\.ts|main\.ts)$/;
const REGISTER = /\bregisterPaymentProviders\b/;
const PROVIDER_CALLS =
  /\b(callPaymentProvider|resolvePaymentCall|observeProviderFact|readCaptureProcessingFee|readHold|readChargeDisputes|readChargeRefunds|readAccountPayouts|readPayeeStatus|readPaymentCall|rejoinPaymentFact|readPaymentCallStanding|isPaymentCallInLease|isPaymentCallInRepeatWindow|restoreRecordedWebhookFact|settleFromRecordedEvent|readSilentPayout|readPayoutByList|latestSilentPayoutRead|readUncomparedAnswer|markAnswerCompared|listUncomparedAnswers|listOwnAnswers|readClosedCall|latestClosedCallRead|readNothingTaken|paymentCallRepeatableUntil)\b/;
const STEPS =
  /\b(claimPaymentCall|dispatchPaymentCall|completePaymentCall|readBoundStatus|joinAsk)\b/;
const VERIFY = /\bverifyDelivery\b/;

describe('registered providers, structural calls and verified webhooks (review C2, C5)', () => {
  test('only a deployable composition root registers providers', () => {
    for (const path of callersOf(REGISTER)) expect(path, path).toMatch(COMPOSITION);
  });

  test('only Commerce application code or a composition root calls or reads the provider', () => {
    for (const path of callersOf(PROVIDER_CALLS)) {
      expect(
        COMPOSITION.test(path) || path.startsWith('domains/commerce/src/application/'),
        path,
      ).toBe(true);
    }
  });

  test('the protocol steps are named nowhere outside the package, and not exported from its entries', () => {
    expect(callersOf(STEPS)).toEqual([]);
    for (const entry of ['index.ts', 'facts-entry.ts']) {
      expect(stripComments(readFileSync(`${own}${entry}`, 'utf8')), entry).not.toMatch(STEPS);
      expect(readFileSync(`${own}${entry}`, 'utf8'), entry).not.toMatch(MINT);
    }
  });

  test('the API pipeline is the one production caller of verifyDelivery outside the webhooks package', () => {
    expect(callersOf(VERIFY).filter((path) => !path.startsWith('platform/webhooks/src/'))).toEqual([
      'apps/api/src/http/pipeline.ts',
    ]);
  });

  test('the facts entry imports no SQL, no database and no node built-in', () => {
    // the closure of the entry: only these two modules, and from outside only type-only imports
    const allowedRelative = new Set(['./facts.js', './ports.js']);
    for (const name of ['facts-entry.ts', 'facts.ts', 'ports.ts']) {
      const source = readFileSync(`${own}${name}`, 'utf8');
      for (const m of source.matchAll(/^(import|export)(\s+type)?[^;]*?from\s+'([^']+)'/gms)) {
        const specifier = m[3] ?? '';
        const typeOnly = m[2] !== undefined;
        expect(
          allowedRelative.has(specifier) || (typeOnly && specifier.startsWith('@fixora/')),
          `${name}: ${specifier}`,
        ).toBe(true);
      }
    }
  });

  test('the scans catch their plants', () => {
    expect('registerPaymentProviders({ gateway, payouts })').toMatch(REGISTER);
    expect('apps/api/src/routes/payments.ts').not.toMatch(COMPOSITION);
    expect('apps/api/src/composition/payments.ts').toMatch(COMPOSITION);
    expect('await callPaymentProvider(db, p, c, x)').toMatch(PROVIDER_CALLS);
    expect('dispatchPaymentCall(p, c, x)').toMatch(STEPS);
    expect('verifyDelivery(v, d, c)').toMatch(VERIFY);
  });
});

describe('no card, bank, tax or secret field in a port type (Commerce section 18; plan D-3)', () => {
  const FORBIDDEN =
    /\b(card(Number|Holder)?|pan|cvc|cvv|securityCode|expiryMonth|expiryYear|accountNumber|routingNumber|iban|sortCode|ssn|taxId|tin|ein|secret\w*|password|apiKey|privateKey)\b\s*[?:]/i;

  test('ports.ts, answers.ts and facts.ts declare none', () => {
    for (const name of ['ports.ts', 'answers.ts', 'facts.ts', 'calls.ts']) {
      expect(stripComments(readFileSync(`${own}${name}`, 'utf8')), name).not.toMatch(FORBIDDEN);
    }
  });

  test('the scans catch their plants', () => {
    for (const plant of [
      'cardNumber: string',
      'readonly cvc?: string',
      'taxId: string',
      'secretKey: string',
    ]) {
      expect(plant).toMatch(FORBIDDEN);
    }
    expect("import { testPaymentFact } from '@fixora/platform-payments/testing';").toMatch(
      TEST_ONLY,
    );
    expect("await import('@fixora/platform-payments/testing')").toMatch(TEST_ONLY);
    expect('mintPaymentFact({})').toMatch(MINT);
    expect(stripComments('/* readPaymentWebhook */ const x = 1;')).not.toMatch(WEBHOOK_READER);
  });
});
