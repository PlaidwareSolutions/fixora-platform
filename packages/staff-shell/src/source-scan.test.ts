import { describe, expect, it } from 'vitest';

/**
 * Source scans of the shared staff shell (FIX-SEC-005 Part 2b): the rules the two apps' own scans
 * held over this code before it moved here, plus the package's boundary (browser-safe, no vendor, no
 * server package, no configuration read). Lexical and deliberately blunt, as the apps' scans. The
 * sources are read by the test runner's own glob (the package has no Node types: it is browser-safe).
 */
declare global {
  interface ImportMeta {
    glob(
      patterns: string[],
      options: { query: '?raw'; import: 'default'; eager: true },
    ): Record<string, string>;
  }
}

const RAW = import.meta.glob(
  ['./*.ts', './*.tsx', '!./*.test.ts', '!./*.test.tsx', '!./test-support.tsx'],
  { query: '?raw', import: 'default', eager: true },
);

const SOURCES = Object.entries(RAW).map(([path, text]) => ({ path: path.slice(2), text }));

function hits(pattern: RegExp): string[] {
  return SOURCES.filter(({ text }) =>
    pattern.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
  ).map(({ path }) => path);
}

describe('source scans of the shared staff shell', () => {
  it('finds the sources it is meant to scan', () => {
    expect(SOURCES.length).toBeGreaterThan(15);
  });

  it('uses no browser storage and writes no cookie', () => {
    expect(hits(/localStorage|sessionStorage|indexedDB|document\.cookie|cookieStore/)).toEqual([]);
  });

  it('makes no HTTP call of its own: the generated client is the only transport', () => {
    expect(
      hits(/\bfetch\s*\(|XMLHttpRequest|axios|navigator\.sendBeacon|new WebSocket|EventSource/),
    ).toEqual([]);
  });

  it('calls no operation by name: the apps name theirs; only the session-limit wrapper passes calls through', () => {
    const calls = SOURCES.flatMap(({ path, text }) =>
      [...text.matchAll(/\.call\(([\s\S]{0,40})/g)].map(
        (m) => `${path}:${(m[1] ?? '').trim().split(/\s/)[0] ?? ''}`,
      ),
    );
    expect(calls).toEqual(['session-limit.ts:...args);']);
  });

  it('reports no id, code or typed text', () => {
    const reporting = SOURCES.filter(({ text }) => text.includes('reporter.report('));
    expect(reporting.length).toBeGreaterThan(0);
    for (const { path, text } of reporting) {
      for (const call of text.matchAll(/reporter\.report\(\{[\s\S]*?\}\);/g)) {
        // the union of both apps' old rules (management's and operations')
        expect(call[0], path).not.toMatch(
          /user_?[iI]d|email|code[^r]|draft|permissions|review_id|reviewId|caseId|case_id|entry\.|notes|guidance|read_url|assets/,
        );
      }
    }
  });

  it('never renders raw HTML or a server message', () => {
    expect(hits(/dangerouslySetInnerHTML|innerHTML/)).toEqual([]);
    expect(hits(/failure\.message|\.message\b/)).toEqual([]);
  });

  it('puts no credential, token or session value in a URL, a log or a template string', () => {
    expect(hits(/console\.(log|debug|warn|error)/)).toEqual([]);
    expect(hits(/\?(token|session|jwt|code)=/i)).toEqual([]);
    expect(
      hits(/router\.(push|replace)|window\.location\.(href|assign|replace)|location\.search/),
    ).toEqual([]);
  });

  it('holds no role name: who is staff comes from the server, as a permission', () => {
    expect(
      hits(
        /platform_admin|ops_agent|ai_reviewer|finance_operator|market_admin|risk_claims_operator|homeowner/i,
      ),
    ).toEqual([]);
  });

  it('names no vendor and imports no vendor adapter, server package or configuration', () => {
    expect(hits(/stytch/i)).toEqual([]);
    expect(hits(/@fixora\/auth-client\/(stytch|server-session|fixture)/)).toEqual([]);
    expect(hits(/@fixora\/platform-|from 'node:|process\.env/)).toEqual([]);
  });
});
