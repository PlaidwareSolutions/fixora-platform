import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { scanVisibleWording } from '../lib/visible-wording.js';

/**
 * The apps read like the finished product (owner decision 2026-12-26, placeholder wording). A text a
 * person can see never says "not for release", "PLACEHOLDER", "Test version", a decision number or
 * the like; a draft ends with "(Placeholder)". What protects people is elsewhere and is not touched
 * by this: `NOT_FOR_RELEASE`, the release assertions and `scripts/release-gates`.
 */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** The one place that says "Test version" (rule 6): the sign-in page and "About this app". */
const TEST_VERSION_HOME = 'packages/staff-shell/src/about-this-app.tsx';

/** Settings and their descriptions, the service worker's source and the reasons of its cache rules. */
const NOT_VISIBLE =
  /(?:^|\/)(?:config|public-config|settings|server-config|pwa\/sw-script|offline\/mutations)\.ts$/;

/**
 * Known files whose old marks are being replaced on the homeowner's and technician's own branches.
 * It only gets shorter: a file that no longer needs its line fails here until the line is deleted.
 */
const KNOWN: readonly string[] = [
  'apps/homeowner/src/app/onboarding/terms/page.tsx',
  'apps/homeowner/src/app/support/page.tsx',
  'apps/homeowner/src/components/capture/capture-views.tsx',
  'apps/homeowner/src/components/diagnose/diagnose-views.tsx',
  'apps/homeowner/src/components/service-work/scope-change-view.tsx',
  'apps/homeowner/src/lib/onboarding-property/waitlist-copy.ts',
  'apps/homeowner/src/lib/payment/status.ts',
  'apps/homeowner/src/lib/privacy/copy.ts',
  'apps/homeowner/src/lib/records/words.ts',
  'apps/homeowner/src/lib/service-work/completion-actions.ts',
  'apps/homeowner/src/lib/service-work/feedback.ts',
  'apps/technician/src/lib/price-entry.ts',
];

/** Server sentences outside an error `message` that a person reads. */
const SERVER_WORDING = [
  'domains/diagnosis-ai/src/domain/value-objects/intake-questions.ts',
  'domains/diagnosis-ai/src/domain/value-objects/capture-requirements.ts',
  'domains/diagnosis-ai/src/domain/value-objects/result-wording.ts',
  'domains/diagnosis-ai/src/domain/value-objects/status-wording.ts',
  'domains/engagement/src/domain/value-objects/promotional-switch.ts',
];

const packagesIn = (group: string): string[] =>
  readdirSync(join(ROOT, group), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${group}/${entry.name}/src`)
    .filter((path) => existsSync(join(ROOT, path)));

const SKIP = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', 'test-support']);

function sources(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) sources(path, found);
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$|test-support|test-services|(?:^|\/)fixtures?\./.test(entry.name)
    ) {
      found.push(relative(ROOT, join(ROOT, path)).split(sep).join('/'));
    }
  }
  return found;
}

const scan = (file: string, onlyMessages = false): string[] =>
  scanVisibleWording(file, readFileSync(join(ROOT, file), 'utf8'), { onlyMessages }).map(
    (finding) => `${file}:${String(finding.line)} says "${finding.words}": ${finding.text}`,
  );

const CLIENTS = ['homeowner', 'technician', 'contractor', 'operations', 'management'];
const clientFiles = [
  ...CLIENTS.flatMap((app) => sources(`apps/${app}/src`)),
  ...sources('packages/staff-shell/src'),
].filter((file) => !NOT_VISIBLE.test(file));

describe('text a person can see', () => {
  it('the scan sees all five apps and the shared staff screens', () => {
    for (const app of CLIENTS) {
      expect(clientFiles.filter((file) => file.startsWith(`apps/${app}/`)).length).toBeGreaterThan(
        20,
      );
    }
    expect(clientFiles).toContain(TEST_VERSION_HOME);
  });

  it('reads as the finished product in every app', () => {
    const findings = clientFiles
      .filter((file) => !KNOWN.includes(file) && file !== TEST_VERSION_HOME)
      .flatMap((file) => scan(file));
    expect(findings, findings.join('\n')).toEqual([]);
  });

  it('the known files are homeowner and technician files, and each still needs its line', () => {
    for (const file of KNOWN) {
      expect(file).toMatch(/^apps\/(?:homeowner|technician)\//);
      expect(scan(file), `${file} is clean: delete its line from KNOWN`).not.toEqual([]);
    }
  });

  it('"Test version" is written in one place, once', () => {
    expect(scan(TEST_VERSION_HOME)).toHaveLength(1);
  });

  it('the server wording and every server error message read as the finished product', () => {
    const server = [
      ...[...packagesIn('domains'), ...packagesIn('platform')].flatMap((path) => sources(path)),
      ...sources('apps/api/src'),
    ].filter((file) => !NOT_VISIBLE.test(file));
    expect(server.length).toBeGreaterThan(500);
    for (const file of SERVER_WORDING) expect(server).toContain(file);
    const findings = server.flatMap((file) => scan(file, !SERVER_WORDING.includes(file)));
    expect(findings, findings.join('\n')).toEqual([]);
  });
});
