import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CASE_SIGNALS } from '@fixora/domain-operations/application';
import { describe, expect, test } from 'vitest';

import { VS_009_SOURCES, VS_009_SUITES, sourcesProvedBy } from './test-support/vs-009-sources.js';

describe('FIX-VS-009: every source of an Operations case has a proof or was handed on', () => {
  test('the table holds exactly the sources of the code list: a new source needs a proof', () => {
    expect(Object.keys(VS_009_SOURCES).sort()).toEqual(CASE_SIGNALS.map((s) => s.consumer).sort());
  });

  test('only the payment and claim sources are handed on; every other source is proved by a suite that exists', () => {
    const handedOn = CASE_SIGNALS.filter((s) => {
      const proof = VS_009_SOURCES[s.consumer];
      return proof !== undefined && 'handedOnTo' in proof;
    });
    expect(new Set(handedOn.map((s) => s.caseKind))).toEqual(
      new Set(['PAYMENT', 'COMPLAINT_CLAIM']),
    );
    expect(
      CASE_SIGNALS.filter((s) => ['PAYMENT', 'COMPLAINT_CLAIM'].includes(s.caseKind)),
    ).toHaveLength(handedOn.length);
    for (const suite of Object.values(VS_009_SUITES)) {
      expect(sourcesProvedBy(suite).length, suite).toBeGreaterThan(0);
      expect(existsSync(fileURLToPath(new URL(suite, import.meta.url))), suite).toBe(true);
    }
  });
});
