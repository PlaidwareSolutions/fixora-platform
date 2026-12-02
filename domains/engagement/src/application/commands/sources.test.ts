import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { stripComments } from '../../domain/state-machines/strip-comments.test-support.js';

/**
 * FIX-ENG-002 plan D-18 (the FIX-ENG-003 review m3 hand-off; invariant 1): the code that builds the
 * consent and preference facts of a send imports ONLY Customer & Identity's port (declared here, in
 * Engagement's vocabulary) and the domain's own types and errors, never the Engagement preference
 * projection, and no application source reaches another domain's package or the projection.
 */
// the whole application layer, from its root
const root = fileURLToPath(new URL('../', import.meta.url));
const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts') && !/\.test(-support)?\.ts$/.test(name))
  .map((name) => ({ name, code: stripComments(readFileSync(`${root}${name}`, 'utf8')) }));
const specifiers = (code: string): string[] =>
  [...code.matchAll(/(?:from|import)\s*\(?\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1] ?? '');

/** The fact builder may import exactly these. */
const FACT_BUILDER_IMPORTS = [
  '@fixora/platform-errors',
  // review m9: the type of the logger it writes one closed line to on a port failure
  '@fixora/platform-observability',
  '../../domain/value-objects/log-context.js',
  '../../domain/aggregates/model.js',
  '../../domain/errors/engagement-application-errors.js',
  '../../domain/state-machines/delivery-rules.js',
  '../ports/contact-facts.js',
].sort();

describe('D-18: the fact builder reads Customer & Identity through its port only', () => {
  test('the whole application layer is scanned', () => {
    expect(sources.map((s) => s.name)).toContain('commands/delivery-facts.ts');
    expect(sources.length).toBeGreaterThanOrEqual(9);
  });

  test('the fact builder imports only the port, the domain types and errors, and the platform errors', () => {
    const builder = sources.find((s) => s.name === 'commands/delivery-facts.ts');
    expect([...new Set(specifiers(builder?.code ?? ''))].sort()).toEqual(FACT_BUILDER_IMPORTS);
  });

  test('no application source names the preference projection or another domain', () => {
    for (const { name, code } of sources) {
      expect(code, name).not.toMatch(
        /preference-projection|preferenceProjection|PreferenceProjection/,
      );
      for (const specifier of specifiers(code)) {
        expect(specifier, name).not.toMatch(/^@fixora\/domain-/);
      }
    }
  });

  test('the consent and preference facts are built in the fact builder alone', () => {
    for (const { name, code } of sources) {
      if (name === 'commands/delivery-facts.ts') continue;
      expect(code, name).not.toMatch(/source:\s*'CUSTOMER_IDENTITY'/);
      expect(code, name).not.toMatch(/\.contactFacts\(/);
    }
  });

  test('the scan sees what it must (plants)', () => {
    expect(
      specifiers(
        "import { x } from '../../infrastructure/repositories/preference-projection-repository.js';",
      ),
    ).toEqual(['../../infrastructure/repositories/preference-projection-repository.js']);
    expect(specifiers("const m = await import('@fixora/domain-customer-identity');")).toEqual([
      '@fixora/domain-customer-identity',
    ]);
    expect(stripComments("/* source: 'CUSTOMER_IDENTITY' */ const a = 1;")).not.toMatch(
      /CUSTOMER_IDENTITY/,
    );
  });

  test('FIX-ENG-004: the projection is written by its consumer alone and read by no application source', () => {
    for (const { name, code } of sources) {
      expect(code, name).not.toMatch(/listPreferences/);
      // the writer's one type declaration (runtime.ts) and its one call (consumers.ts)
      if (name !== 'commands/consumers.ts' && name !== 'commands/runtime.ts') {
        expect(code, name).not.toMatch(/projectPreference\(/);
      }
    }
    expect(sources.find((s) => s.name === 'commands/consumers.ts')?.code).toMatch(
      /projection\.projectPreference\(/,
    );
  });

  test('FIX-ENG-006 D-12: the one narrowing read of a preference change is made by switch-on-basis.ts alone, after the live answer', () => {
    for (const { name, code } of sources) {
      if (name === 'commands/switch-on-basis.ts' || name === 'commands/runtime.ts') continue;
      expect(code, name).not.toMatch(/preferenceChangedAt/);
    }
    const basis = sources.find((s) => s.name === 'commands/switch-on-basis.ts')?.code ?? '';
    // it only ever sets the preference to "not set": no `enabled: true` is written anywhere in it
    expect(basis).toMatch(/enabled: null/);
    expect(basis).not.toMatch(/enabled:\s*true/);
    // and it runs on the fact the fact builder returned, after it
    const commands =
      sources.find((s) => s.name === 'commands/notification-commands.ts')?.code ?? '';
    expect(commands.indexOf('readContactFacts(')).toBeLessThan(
      commands.indexOf('honouredPreference('),
    );
  });

  test('FIX-ENG-007 D-10 (B16): the one refusing read of a later opt-in is made by unsubscribe.ts alone, and it can only refuse', () => {
    for (const { name, code } of sources) {
      if (name === 'commands/unsubscribe.ts' || name === 'commands/runtime.ts') continue;
      expect(code, name).not.toMatch(/marketingEnabledSince/);
    }
    const unsubscribe = sources.find((s) => s.name === 'commands/unsubscribe.ts')?.code ?? '';
    // its one use is a guard that refuses: it never decides to send or to suppress
    expect(unsubscribe.match(/marketingEnabledSince/g)).toHaveLength(1);
    expect(unsubscribe).toMatch(
      /if \(await runtime\.marketingEnabledSince\([^)]*\)\) \{\s*return refuse\(runtime\);/,
    );
    // and the MAC is verified before the first statement
    expect(unsubscribe.indexOf('verifyUnsubscribeToken(')).toBeLessThan(
      unsubscribe.indexOf('loadNotification('),
    );
  });
});
