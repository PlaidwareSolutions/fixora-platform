import { readFileSync, readdirSync } from 'node:fs';

import { describe, expect, test } from 'vitest';

/**
 * FIX-COM-006 Part 2 (plan P2-3 item 4; ADR-0021 SC-1, SC-11; P2-D14): source scans of this package.
 * Comments are stripped first, so a rule may be named in prose.
 */
const own = new URL('./', import.meta.url);
const sources = readdirSync(own)
  .filter(
    (name) =>
      name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.test-support.ts'),
  )
  .map((name) => ({ name, text: readFileSync(new URL(name, own), 'utf8') }));

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const SDK_IMPORT = /from\s+'stripe'|import\('stripe'\)|require\('stripe'\)/;
/** Any SDK call that writes a dispute: update or close (OD-W6-13: no evidence leaves Fixora). */
const DISPUTE_WRITE = /\bdisputes\s*\.\s*(update|close|create)\b|\/v1\/disputes\/[^'"`]*\/close/;

describe('the adapter package sources', () => {
  test('the SDK is imported by the client module only (no Stripe type leaves the package)', () => {
    const importing = sources.filter(({ text }) => SDK_IMPORT.test(text)).map(({ name }) => name);
    expect(importing).toEqual(['transport.ts']);
    // the package entry re-exports no SDK value or type
    const entry = sources.find(({ name }) => name === 'index.ts')?.text ?? '';
    expect(entry).not.toMatch(SDK_IMPORT);
  });

  test('no dispute-writing call exists (SC-11, P2-D14)', () => {
    for (const { name, text } of sources) {
      expect(stripComments(text), name).not.toMatch(DISPUTE_WRITE);
    }
  });

  test('the SDK never retries on its own, and the timeout is the held constant', () => {
    const transport = sources.find(({ name }) => name === 'transport.ts')?.text ?? '';
    expect(stripComments(transport)).toMatch(/maxNetworkRetries:\s*0\b/);
    expect(stripComments(transport)).toMatch(/timeout:\s*STRIPE_REQUEST_TIMEOUT_MS\b/);
  });

  test('no source logs, and no failure carries a cause (SC-8: no Stripe text or id leaves)', () => {
    for (const { name, text } of sources) {
      if (name === 'smoke.ts') continue;
      const code = stripComments(text);
      expect(code, name).not.toMatch(/\bconsole\.|\blogger\b/);
      expect(code, name).not.toMatch(/\bcause\s*:/);
    }
  });

  test('the fee is never computed here: no percentage or rate in the adapter', () => {
    for (const { name, text } of sources) {
      expect(stripComments(text), name).not.toMatch(
        /\b1500\b|\b0\.15\b|\bfeeRate|\bbasisPoints\b|\bapplyRate\b/,
      );
    }
  });

  test('the scans catch their plants', () => {
    expect("import Stripe from 'stripe';").toMatch(SDK_IMPORT);
    expect('stripe.disputes.update(id, { evidence })').toMatch(DISPUTE_WRITE);
    expect('stripe.disputes.close(id)').toMatch(DISPUTE_WRITE);
    expect(stripComments('// stripe.disputes.close(id)')).not.toMatch(DISPUTE_WRITE);
  });
});
