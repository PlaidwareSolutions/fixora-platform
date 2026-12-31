import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-CON-001 D-2/D-5: the identity, organization and role are never kept in the browser by this app
 * and every server read goes through the generated client. A source scan, as the homeowner screens do.
 */
const ROOT = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) &&
      !/\.test\.(ts|tsx)$/.test(name) &&
      name !== 'test-services.tsx'
      ? [path]
      : [];
  });
}

describe('the contractor app source', () => {
  const files = sources(ROOT).map((path) => ({ path, text: readFileSync(path, 'utf8') }));

  it('finds its source', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('writes no organization, role or identity to browser storage or cookies', () => {
    for (const { path, text } of files) {
      expect(text, path).not.toMatch(/localStorage|document\.cookie|indexedDB/);
    }
    // the tab storage that exists is handed to the auth client only (the session and the deep link)
    const users = files
      .filter(({ text }) => text.includes('sessionStorage'))
      .map(({ path }) => path);
    expect(users.map((path) => path.slice(ROOT.length + 1))).toEqual(['lib/app-context.tsx']);
  });

  it('is a tripwire for quoted five-digit literals; the assurance is that every choice comes from the answer of the server (FIX-CON-007, FD-01 statement 6)', () => {
    for (const { path, text } of files) {
      // a five-digit code in quotes or a ZIP-shaped literal would be a hardcoded list
      expect(text, path).not.toMatch(/['"`][0-9]{5}['"`]/);
    }
  });

  it('calls the server only through the generated client, and decodes no credential', () => {
    for (const { path, text } of files) {
      expect(text, path).not.toMatch(/\bfetch\(|atob\(|jwt|JSON\.parse\(/i);
    }
  });

  it('only the uploader opens a connection to storage (FIX-CON-005)', () => {
    const openers = files.filter(({ text }) => text.includes('XMLHttpRequest'));
    expect(openers.map(({ path }) => path.slice(ROOT.length + 1))).toEqual(['lib/uploader.ts']);
  });

  it('holds no payout action and calls no payout command (FIX-CON-010 D-11; specification sections 11 and 23)', () => {
    for (const { path, text } of files) {
      expect(text, path).not.toMatch(
        /releasePayout|evaluatePayoutEligibility|createPayment|capturePayment|refundPayment|authorizePayment|reconcilePayment|resolveReconciliationItem|Request payout/,
      );
    }
    // the Commerce reads of the app: the payout report, in one file
    const readers = files.filter(({ text }) => text.includes("'listContractorPayoutsV2'"));
    expect(readers.map(({ path }) => path.slice(ROOT.length + 1))).toEqual([
      'components/payouts.tsx',
      'lib/payouts.ts',
    ]);
    // and how far the company's payment setup is (FIX-CON-013): shown on the payouts page and in the to-do list
    const setup = files.filter(({ text }) => text.includes("'getOwnPayeeSetup'"));
    expect(setup.map(({ path }) => path.slice(ROOT.length + 1)).sort()).toEqual([
      'components/payment-setup.tsx',
      'components/to-do.tsx',
    ]);
    for (const { path, text } of files) {
      expect(text, path).not.toMatch(/startPayeeOnboarding|renewPayeeOnboardingAddress/);
    }
    // Part 2: one file asks for the provider's address, and it never prints or reports one
    const starters = files.filter(({ text }) =>
      /'(startOwnPayeeSetup|renewOwnPayeeSetupAddress)'/.test(text),
    );
    expect(starters.map(({ path }) => path.slice(ROOT.length + 1))).toEqual([
      'components/payment-setup.tsx',
    ]);
    expect(starters[0]?.text).not.toMatch(/console\.|reporter|href=\{page|\{page\}/);
  });

  it('holds no control to verify, reject or override a credential, and calls no staff route (FIX-CON-005: a contractor administrator cannot override eligibility)', () => {
    for (const { path, text } of files) {
      expect(text, path).not.toMatch(
        /verifyCredential|startCredentialVerification|rejectCredential|createManualOverride|approveTechnician|activateTechnician|confirmPaymentReadiness|\/manage\//,
      );
    }
  });
});
