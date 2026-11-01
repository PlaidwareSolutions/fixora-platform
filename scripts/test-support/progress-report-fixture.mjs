/**
 * Fixture builder for the progress-site tests. It produces the smallest report that satisfies
 * every rule in scripts/progress-site/report-model.mjs while mirroring the real report's shape
 * (title, audience line, "Report identity" table, derived-view paragraph, claims block, the
 * required level-2 sections and one appendix). Tests mutate one aspect and assert the matching
 * stable code. Nothing here is real progress data.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const FIXTURE_SHA = '0123456789abcdef0123456789abcdef01234567';

export const FIXTURE_CLAIMS = Object.freeze({
  main_sha: FIXTURE_SHA,
  catalog_total: '10',
  wave_totals: '0=4,1=6',
  wave_0_done: '2',
  total_done: '2',
  done: 'FIX-REPO-001,FIX-REPO-003',
  in_progress: 'none',
  awaiting_merge: 'none',
  blocked: 'none',
  next: 'FIX-REPO-002',
  last_completed: 'FIX-REPO-003',
});

export function claimsBlock(claims = FIXTURE_CLAIMS) {
  const lines = Object.entries(claims).map(([key, value]) => `${key}: ${value}`);
  return `<!-- progress-metrics\n${lines.join('\n')}\n-->`;
}

export const FIXTURE_IDENTITY = [
  '| Report identity | |',
  '|---|---|',
  '| Last updated | 2026-09-28 |',
  '| Authoritative view | The copy of this file on the `main` branch. It reports **merged** work only. |',
  `| As of \`main\` commit | \`${FIXTURE_SHA}\` |`,
  '| Prepared on | branch `docs/fixture`, created from that same `main` commit |',
  '| Evidence | Requirement files on `main`, git history, the catalog |',
].join('\n');

/** Section Markdown keyed by the report-model section key, in report order. */
export const FIXTURE_SECTIONS = Object.freeze({
  dashboard: [
    '## 1. Executive Development Dashboard',
    '',
    'Statuses use four values only. **DONE** means merged into `main`.',
    '',
    '| Area / Wave | Status | Progress | Current Focus | Next Milestone |',
    '|---|---|---|---|---|',
    '| Architecture & Planning | DONE, baseline | governance on `main` | none | first ADR |',
    '| Wave 0: Platform Foundation | IN PROGRESS | 2 / 4 DONE | tooling merged | FIX-REPO-002 |',
    '| Wave 1: Identity | NOT STARTED | 0 / 6 | none | after Wave 0 |',
  ].join('\n'),
  snapshot: [
    '## 2. Current Development Snapshot',
    '',
    '| Item | Value |',
    '|---|---|',
    '| Current wave | Wave 0, Platform Foundation |',
    '| Last completed requirement | FIX-REPO-003, merged through pull request #2 |',
    '| Current requirement | None actively in implementation |',
    '| Next requirement | FIX-REPO-002, the eight deployable application workspaces |',
    '| Production status | Not deployed |',
    '| Current blockers | None |',
    '| Founder decisions required now | None |',
  ].join('\n'),
  recent: [
    '## 3. Recent and Upcoming Requirements',
    '',
    '| Requirement | What it delivers | Wave | Status | Evidence |',
    '|---|---|---|---|---|',
    '| FIX-REPO-001 | The single code repository | 0 | DONE | merged via pull request #1 on 2026-09-27; implementation record on `main` |',
    '| FIX-REPO-003 | Shared packages | 0 | DONE | merged via pull request #2 on 2026-09-28; implementation record on `main` |',
    '| FIX-REPO-002 | The eight deployable applications | 0 | NOT STARTED | sequence position 03 |',
  ].join('\n'),
  roadmap: [
    '## 9. Full Development Roadmap: Wave 0 through Wave 1',
    '',
    '| Wave | Scope | Requirements | Status | What the business gets |',
    '|---|---|---|---|---|',
    '| 0 | Platform Foundation | 4 | IN PROGRESS, 2 / 4 DONE | The engineering base |',
    '| 1 | Identity | 6 | NOT STARTED, 0 / 6 | Accounts and households |',
  ].join('\n'),
  waveDetail: [
    '## 10. Current Wave Detail: Wave 0, Platform Foundation',
    '',
    '| Seq | Requirement | Title | Status |',
    '|---:|---|---|---|',
    '| 01 | FIX-REPO-001 | Initialize the monorepo | DONE |',
    '| 02 | FIX-REPO-003 | Create shared packages | DONE |',
    '| 03 | FIX-REPO-002 | Create eight deployable app workspaces | NOT STARTED |',
    '| 04 | FIX-REPO-004 | Domain package skeletons | NOT STARTED |',
    '',
    '**Exit gate mapping.** Each exit criterion with the requirements that deliver it.',
    '',
    '| Exit criterion | Requirements |',
    '|---|---|',
    '| One deterministic monorepo | FIX-REPO-001, FIX-REPO-003 |',
    '| Deployables and domains build | FIX-REPO-002, FIX-REPO-004 |',
  ].join('\n'),
  completed: [
    '## 11. Completed Work',
    '',
    '**FIX-REPO-001, initialize the monorepo (merged 2026-09-27, pull request #1).** Established the single repository with a pinned toolchain.',
  ].join('\n'),
  current: ['## 12. Current Development', '', 'No requirement is actively in implementation.'].join(
    '\n',
  ),
  upcoming: [
    '## 13. Upcoming Work',
    '',
    '| Order | Requirement | What it delivers | Why it matters |',
    '|---|---|---|---|',
    '| Next | FIX-REPO-002 | Eight application skeletons | Real build targets |',
  ].join('\n'),
  decisions: [
    '## 14. Key Architecture and Product Decisions',
    '',
    '| Decision | What it means in practice | Source |',
    '|---|---|---|',
    '| One monorepo | Every change is reviewed together | Constitution section 28 |',
  ].join('\n'),
  founderDecisions: [
    '## 15. Founder Decisions Required',
    '',
    '**Summary.** All decisions are open; none blocks current work.',
    '',
    '| ID | Decision | Register timing | Earliest wave affected | Status |',
    '|---|---|---|---|---|',
    '| FD-01 | Launch corridor and initial communities | Required before pilot | Wave 1 | OPEN |',
  ].join('\n'),
  risks: [
    '## 16. Risks, Blockers and Dependencies',
    '',
    '**Blockers.** None.',
    '',
    '**Risks and dependencies, with current handling.**',
    '- **Open vendor selections.** Handling: adapters keep them replaceable.',
    '- **Toolchain transitions.** Handling: controlled dependency updates.',
  ].join('\n'),
  metrics: [
    '## 17. Development Metrics',
    '',
    '| Metric | Value | Source |',
    '|---|---|---|',
    '| Catalog requirements, total | 10 | Master Requirements Catalog |',
    '| Requirements DONE (merged) | 2 | requirement status on `main` |',
  ].join('\n'),
  changeLog: [
    '## 18. Progress Change Log',
    '',
    '| Date | Entry |',
    '|---|---|',
    '| 2026-09-27 | FIX-REPO-001 merged (pull request #1) |',
  ].join('\n'),
  glossary: [
    '## Appendix A. Glossary and Vocabulary Map',
    '',
    '| Term | Meaning for founders |',
    '|---|---|',
    '| ADR | Architecture Decision Record |',
  ].join('\n'),
});

/**
 * Builds a fixture report. Options:
 *   title      first line (default a level-1 heading; null omits it)
 *   claims     claims object (default FIXTURE_CLAIMS; null omits the block)
 *   identity   Markdown for the identity table (null omits it)
 *   sections   overrides by key (a string replaces that section; null omits it)
 *   preamble   extra Markdown placed after the identity table
 *   append     extra Markdown placed at the very end
 */
export function makeReport({
  title = '# Fixture Development Plan and Progress Report',
  claims = FIXTURE_CLAIMS,
  identity = FIXTURE_IDENTITY,
  sections = {},
  preamble = '',
  append = '',
} = {}) {
  const parts = [];
  if (title !== null) parts.push(title);
  parts.push('**Audience:** fixture founders. Nothing here is real.');
  if (identity !== null) parts.push(identity);
  parts.push('This report is a **derived management view**; the authoritative document wins.');
  if (preamble) parts.push(preamble);
  if (claims !== null) parts.push(claimsBlock(claims));
  parts.push('---');
  for (const [key, markdown] of Object.entries(FIXTURE_SECTIONS)) {
    const override = Object.hasOwn(sections, key) ? sections[key] : markdown;
    if (override !== null) parts.push(override);
  }
  if (append) parts.push(append);
  return `${parts.join('\n\n')}\n`;
}

/** Writes a fixture report into a temporary repository layout and returns its paths. */
export function writeReportFixture(options = {}, text = makeReport(options)) {
  const root = mkdtempSync(join(tmpdir(), 'fixora-site-'));
  const report = join(root, 'docs', 'progress', 'COFOUNDER_DEVELOPMENT_PROGRESS.md');
  mkdirSync(dirname(report), { recursive: true });
  writeFileSync(report, text);
  return { root, report };
}
