import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  GOVERNED_SETTINGS_PLACEHOLDER,
  assertReleaseSettings,
  placeholderRecommendationCode,
  placeholderSafetyGuidance,
} from './settings.js';

/**
 * Release gate (review fix 8, OD-DIAG-003-01). The placeholder settings are NOT FOR RELEASE. This
 * suite fails if non-test source anywhere in the repository wires the placeholder in, or builds the
 * transition service without `assertReleaseSettings`. Nothing outside this domain composes the
 * service yet, so today the scan finds nothing; it keeps finding nothing until a real value is set.
 */
const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '.git', '.turbo', 'coverage', 'docs']);
const OWN = join(ROOT, 'domains', 'diagnosis-ai');

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, found);
    else if (
      /\.(ts|tsx|mjs|js)$/.test(entry.name) &&
      !/\.test(-support)?\.(ts|tsx)$/.test(entry.name)
    )
      found.push(path);
  }
  return found;
}

describe('release gate: the governed placeholder is not wired into production code', () => {
  const files = sources(ROOT);

  test('the scan sees the repository', () => {
    expect(files.some((f) => f.endsWith('settings.ts'))).toBe(true);
  });

  test('no non-test source other than settings.ts names GOVERNED_SETTINGS_PLACEHOLDER', () => {
    const users = files
      .filter((f) => readFileSync(f, 'utf8').includes('GOVERNED_SETTINGS_PLACEHOLDER'))
      .map((f) => relative(ROOT, f));
    expect(users).toEqual(['domains/diagnosis-ai/src/domain/state-machines/settings.ts']);
  });

  test('no non-test source other than settings.ts names the placeholder guidance reference (D-8)', () => {
    const users = files
      .filter((f) => readFileSync(f, 'utf8').includes('SAFETY_GUIDANCE_PLACEHOLDER'))
      .map((f) => relative(ROOT, f));
    expect(users).toEqual(['domains/diagnosis-ai/src/domain/state-machines/settings.ts']);
  });

  test('no non-test source other than settings.ts and its own module names the placeholder question set (FIX-HO-004 D2)', () => {
    const users = files
      .filter((f) => readFileSync(f, 'utf8').includes('placeholderIntakeQuestionSet'))
      .map((f) => relative(ROOT, f));
    expect(users).toEqual([
      'domains/diagnosis-ai/src/domain/state-machines/settings.ts',
      'domains/diagnosis-ai/src/domain/value-objects/intake-questions.ts',
    ]);
  });

  test('no non-test source other than settings.ts and its own module names the placeholder capture wording (FIX-HO-005)', () => {
    const users = files
      .filter((f) => readFileSync(f, 'utf8').includes('placeholderCaptureWording'))
      .map((f) => relative(ROOT, f));
    expect(users).toEqual([
      'domains/diagnosis-ai/src/domain/state-machines/settings.ts',
      'domains/diagnosis-ai/src/domain/value-objects/capture-requirements.ts',
    ]);
  });

  test('no non-test source other than settings.ts and its own module names the placeholder status wording (FIX-HO-006)', () => {
    const users = files
      .filter((f) => readFileSync(f, 'utf8').includes('placeholderStatusWording'))
      .map((f) => relative(ROOT, f));
    expect(users).toEqual([
      'domains/diagnosis-ai/src/domain/state-machines/settings.ts',
      'domains/diagnosis-ai/src/domain/value-objects/status-wording.ts',
    ]);
  });

  test('no non-test source other than settings.ts and its own module names the placeholder result wording (FIX-HO-007)', () => {
    const users = files
      .filter((f) => readFileSync(f, 'utf8').includes('placeholderResultWording'))
      .map((f) => relative(ROOT, f));
    expect(users).toEqual([
      'domains/diagnosis-ai/src/domain/state-machines/settings.ts',
      'domains/diagnosis-ai/src/domain/value-objects/result-wording.ts',
    ]);
  });

  test('every composition of the transition service calls assertReleaseSettings', () => {
    const composers = files.filter(
      (f) => !f.startsWith(OWN) && readFileSync(f, 'utf8').includes('createTransitionService('),
    );
    for (const file of composers) {
      expect(readFileSync(file, 'utf8'), relative(ROOT, file)).toContain('assertReleaseSettings(');
    }
  });

  test('the domain application composes the transition service beside both release gates', () => {
    const source = readFileSync(join(OWN, 'src', 'contracts', 'application.ts'), 'utf8');
    expect(source).toContain('createTransitionService(');
    expect(source).toContain('assertReleaseSettings(');
    expect(source).toContain('assertReleaseMediaLimits(');
  });

  test('assertReleaseSettings refuses the placeholder and a null evidence limit', () => {
    expect(() => {
      assertReleaseSettings(GOVERNED_SETTINGS_PLACEHOLDER);
    }).toThrow(/not for release/);
    expect(() => {
      assertReleaseSettings({ maxEvidenceReturns: null, maxWaitSeconds: 60 });
    }).toThrow(/not for release/);
    // FIX-DIAG-005 D-8: a release also needs counsel-approved guidance; the placeholder is not that
    expect(() => {
      assertReleaseSettings({ maxEvidenceReturns: 2, maxWaitSeconds: null });
    }).toThrow(/approvedSafetyGuidance/);
    expect(() => {
      assertReleaseSettings({
        maxEvidenceReturns: 2,
        maxWaitSeconds: null,
        approvedSafetyGuidance: [placeholderSafetyGuidance()],
      });
    }).toThrow(/not for release/);
    expect(() => {
      assertReleaseSettings({
        maxEvidenceReturns: 2,
        maxWaitSeconds: null,
        approvedSafetyGuidance: [{ id: 'COUNSEL_APPROVED_TEST', version: 1 }],
      });
    }).not.toThrow();
    expect(() => {
      assertReleaseSettings({ maxEvidenceReturns: -1, maxWaitSeconds: null });
    }).toThrow(TypeError);
    // FIX-DIAG-007 N4: the placeholder code is not a code counsel approved; an empty list is allowed
    // (it approves nothing) and a real code is allowed; a malformed code is a defect
    const governed = {
      maxEvidenceReturns: 2,
      maxWaitSeconds: null,
      approvedSafetyGuidance: [{ id: 'COUNSEL_APPROVED_TEST', version: 1 }],
    };
    expect(() => {
      assertReleaseSettings({
        ...governed,
        approvedRecommendationCodes: [placeholderRecommendationCode()],
      });
    }).toThrow(/placeholder code/);
    expect(() => {
      assertReleaseSettings({ ...governed, approvedRecommendationCodes: [] });
    }).not.toThrow();
    expect(() => {
      assertReleaseSettings({ ...governed, approvedRecommendationCodes: ['COUNSEL_LISTED_CODE'] });
    }).not.toThrow();
    expect(() => {
      assertReleaseSettings({ ...governed, approvedRecommendationCodes: ['not a code'] });
    }).toThrow(TypeError);
  });
});
