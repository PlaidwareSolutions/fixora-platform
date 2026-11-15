import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTEXT_OPERATIONS } from './context';
import { OFFER_ACTION_OPERATIONS } from './offer-actions';
import { OFFER_OPERATIONS } from './offers';

/**
 * FIX-TECH-001 source scans: the app calls only the three self-scoped operations, decides from no
 * role key, holds no policy and stores nothing of the person beyond the session adapter.
 */
const SRC = resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test(?:-support)?\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}
const files = sources(SRC);
const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

/** The text of every `name(...)` call in `text`, parentheses balanced. */
function callSpans(text: string, name: string): string[] {
  const spans: string[] = [];
  const opener = new RegExp(`\\b${name}\\(`, 'g');
  for (const match of text.matchAll(opener)) {
    let depth = 0;
    let end = match.index + match[0].length - 1;
    for (; end < text.length; end += 1) {
      if (text[end] === '(') depth += 1;
      else if (text[end] === ')' && (depth -= 1) === 0) break;
    }
    spans.push(text.slice(match.index, end + 1));
  }
  return spans;
}

describe('FIX-TECH-001 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
  });

  it('calls no operation outside the three self-scoped reads, the invitation acceptance and its registration', () => {
    const named = new Set<string>();
    for (const file of files) {
      for (const match of code(file).matchAll(/\.call\(\s*'([A-Za-z]+)'/g))
        named.add(match[1] ?? '');
    }
    // the only writes: accepting the person's own invitation and, only when the server says the
    // person has no account yet, registering that same person (the invitation acceptance screen)
    expect([...named].sort()).toEqual(
      [
        ...CONTEXT_OPERATIONS,
        ...OFFER_OPERATIONS,
        ...OFFER_ACTION_OPERATIONS,
        'acceptOrganizationInvitation',
        'registerUser',
      ].sort(),
    );
  });

  it('never reads role keys and names no administrator or staff route', () => {
    for (const file of files) {
      const text = code(file);
      expect(text, file).not.toMatch(/role_keys|roleKeys|household_role/);
      expect(text, file).not.toMatch(/\/api\/v1\/(manage|contractors\/\{)/);
    }
  });

  it('FIX-TECH-002: the inbox never accepts or declines and reads no address-like field', () => {
    // only the offer-actions module names the two writes (FIX-TECH-003)
    for (const file of files.filter((f) => !f.endsWith(join('lib', 'offer-actions.ts')))) {
      const text = code(file);
      expect(text, file).not.toMatch(/acceptJobOffer|declineJobOffer/);
    }
    for (const file of [join(SRC, 'lib/offers.ts'), join(SRC, 'components/job-offers.tsx')]) {
      const text = code(file);
      expect(text, file).not.toMatch(
        /street|address_line|latitude|longitude|\bprice|earning|distance|console\./i,
      );
      expect(text, file).not.toMatch(/service_request_id|service_region_id|property_id/);
    }
  });

  it('writes the profile to no storage; only the offer-intent store touches localStorage', () => {
    for (const file of files.filter((f) => !f.endsWith(join('lib', 'pending-intents.ts')))) {
      expect(code(file), file).not.toMatch(/localStorage|indexedDB|document\.cookie/);
    }
  });

  it('FIX-TECH-003: the detail has no free-text field, no address-like field, no cancel or reschedule, and logs nothing', () => {
    const detail = code(join(SRC, 'components/job-offer-detail.tsx'));
    const actions = code(join(SRC, 'lib/offer-actions.ts'));
    const intents = code(join(SRC, 'lib/pending-intents.ts'));
    for (const text of [detail, actions, intents]) {
      expect(text).not.toMatch(
        /street|address_line|latitude|longitude|\bprice|earning|distance|console\./i,
      );
      expect(text).not.toMatch(/cancel[A-Z]|reschedule[A-Z]|counter/i);
    }
    expect(detail).not.toMatch(/<textarea|<input|contentEditable/i);
    // the request id is passed to one call and never put on the screen
    expect(detail).not.toMatch(/\{[^}]*requestId[^}]*\}\s*</);
    // the stored intent holds exactly these fields: no answer, no name, no address
    expect(intents).not.toMatch(/assignment|postal|trade|phone|email|token/i);
  });

  it('keeps the invitation secret out of storage, reports and the router', () => {
    const screen = code(join(SRC, 'components/invitation-acceptance.tsx'));
    const lib = code(join(SRC, 'lib/invitation.ts'));
    for (const text of [screen, lib]) {
      expect(text).not.toMatch(/sessionStorage|localStorage|indexedDB|document\.cookie/);
      expect(text).not.toMatch(/router\.(push|replace)|searchParams|useSearchParams/);
    }
    for (const text of [screen, lib]) {
      expect(text).not.toMatch(/console\./);
      expect(text).not.toMatch(/destinations\./);
      expect(text).not.toMatch(/pushState/);
    }
    // no report call carries the secret: scan each whole call span (balanced parentheses), so a
    // nested call such as report({ x: f(), token }) cannot slip past
    for (const span of callSpans(screen, 'report')) {
      expect(span).not.toMatch(/\b(token|secret)\b/);
    }
  });
});
