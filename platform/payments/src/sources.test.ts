import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * Source scans of FIX-COM-006 plan D-6, D-7 and D-3 (ADR-0019 PC-7): provider facts are created only
 * by this package's own modules; the test-only builder, the scripted fake and the testing entry are
 * named by no production source of the repository; the webhook normaliser has one production caller,
 * the API's payments webhook route; and no port type names card, bank, tax or secret data. Lexical
 * scans, not proof: the real guards are that the mint is not exported and that the rules accept only
 * a registered fact.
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
const WEBHOOK_READER = /\breadPaymentWebhook\b/;
const MINTING_MODULES = ['facts', 'calls', 'reads', 'webhook-facts', 'testing'].map(
  (name) => `platform/payments/src/${name}.ts`,
);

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
