# scripts/progress-site/

Private, read-only co-founder progress website, generated from the authoritative Markdown report.
Repository tooling only: it is **not** one of the eight Fixora product deployables, it lives outside
`apps/`, and it is not one of the 219 numbered requirements.

```text
docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md   (authoritative, on main)
        │  pnpm progress-site:build                 deterministic, zero-dependency
        ▼
scripts/progress-site/dist/                       (generated, git-ignored, never edited)
        │  Cloudflare Workers Builds + pinned wrangler
        ▼
Cloudflare Worker (worker.mjs, serves "/" only)   reads GitHub with a read-only token,
        │  over Workers Static Assets               caches 60 s, fills "Live activity"
        ▼
Cloudflare Access  ──  approved co-founder browser
```

## Source of truth

`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` on `main` is the single source of truth
(Operating Manual section 24). The website is derived presentation: every substantive sentence,
table, status and figure on the page comes from the report at build time, and the "at a glance"
figures are read from the report's own `<!-- progress-metrics -->` evidence block, the block that
`node scripts/progress-metrics.mjs --check` verifies against the checked tree (since 2026-11-29 in
every completing pull request and on `main`). The
only site-authored text is chrome (labels, the derived-view notice, the footer, the not-found page).

Consequences:

- The generated HTML is never committed, never edited by hand and never authoritative.
- Publishing the site changes no requirement status, count or lifecycle state.
- If the report changes, the site changes on the next build; nobody edits HTML.
- If the renderer cannot present something safely, the build fails and the Markdown stays the
  reference. The site never approximates the report.
- The "Live activity" section is GitHub fact (open pull requests, CI results, recent commits, and
  whether `main` has moved past the report's evidence commit), read at request time by the
  deployment's Worker. It is labelled non-authoritative, never shows a requirement lifecycle
  status, changes no claim, and the page is served unchanged whenever it cannot be produced.

## Commands

| Command                                                                       | What it does                                                                                                      |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `pnpm progress-site:build`                                                    | Renders the report into `scripts/progress-site/dist/` (`--out`, `--root`, `--report`, `--json`)                   |
| `pnpm progress-site:test`                                                     | Runs this directory's test suite with Node's built-in runner (also part of `pnpm test`)                           |
| `pnpm progress-site:dry-run`                                                  | `wrangler deploy --dry-run` with the pinned Wrangler; bundles `worker.mjs`, validates the config, deploys nothing |
| `node scripts/progress-site/now.mjs --pr <n> --step <step> --detail "<text>"` | Sets the "Now" status block in an open pull request's description (see "The Now tile")                            |

The build needs only Node.js (22 or later; the repository pins 24.21.0) and reads exactly one input
file. It uses no third-party package, no git command, no environment variable, no network request
and no clock, so the same report always produces the same bytes. To preview locally, build and open
`scripts/progress-site/dist/index.html` in a browser (the not-found page references its stylesheet
by absolute path, so it renders unstyled from `file://`; that is expected).

## Output

`dist/` holds exactly four files: `index.html` (the whole report as one page), `site.css`,
`404.html` and `_headers`. It is ignored by git through the repository-wide `dist/` pattern and
excluded from ESLint, Prettier and the workspace validator the same way. Do not add it to the
repository; it is regenerated on every build.

## What the page contains

**The status view comes first** (owner request of 2026-11-01: high-level status in one view, the
details below). Under a compact masthead (title, last updated, evidence commit, a link to "About
this report") a full-width **Status** section holds: a one-line summary (current wave, merged over
total, exit criteria met, next requirement, whether anything is blocked); the **live row**: three
compact live tiles filled by the Worker from the same GitHub snapshot as the details (**waiting on
you** with up to three items, **momentum and CI on main** in one tile, with the moving or stalled
verdict against `STALL_AFTER_MS` and the latest run on `main` as two badges, and **report**
freshness against `main`) and, last, the static **delivery timeline**, two cells wide from tablet
width so its trend reads clearly (owner requests of 2026-11-01); the headline figures from the
claims block and the derived visuals in one row: a combined **Progress** tile, two cells wide from
tablet width (owner request of 2026-11-07), holding the wave's progress, its exit gate and the whole
plan, each a section with its own label and bar; a combined
tile of **next up** (the last merge and any work in progress), the **founder decisions** (the
first ones needed) and the static **hosting spend** (owner request of 2026-11-08), a Blocked tile
only when something is blocked and, last, the **Now** tile, three cells wide at tablet width and two on desktop, only while an
open pull request carries a status block (see "The Now tile" below; layout by owner requests of
2026-11-02 and 2026-11-07);
then one cell per roadmap wave. The summary, the progress tile and the exit gate tile follow the wave
the Current Wave Detail ledger covers: while it has work left they show the first wave with work
left; once every one of its requirements is merged and the next wave has no ledger yet, they keep
describing the completed wave ("complete", its gate all met) and name the next step. So the
ledger must move as soon as the next wave is the one under way: the reconciliation makes section 6
that wave's ledger and exit gate and moves the finished wave to Appendix E, or the site keeps
showing the finished wave. The next step is the report's
optional `next_step` claim, plain text of at most 200 characters (the build fails closed otherwise),
or, without it, the next wave's plan for the founder's approval; they never claim the next wave
starts by itself. Under the wave row come the links to the details (layout by owner request of 2026-11-01). The build writes two more
placeholders, each with the same evidence-commit attribute: one for the live tiles
(`id="live-status"`; without the Worker it shows a short note) and one for the Now tile at the
end of the status tiles row (`id="live-now"`, carrying the `hidden` attribute, so without the Worker, or without a
status block, nothing shows there). The rest of the view is complete without either. The live row
is a `<div class="status-live-row">` grid holding the `live-status` slot and then the delivery
timeline. The Worker replaces only the slot, so the timeline is never part of a Worker fragment:
it is built from the report and shows the same with the Worker, without it, and when live data is
unavailable. The slot section and its tile wrapper use `display: contents`, so the three live tiles
and the timeline are cells of one grid; a note in the slot (the placeholder note, or the
"unavailable" line) spans the row above the timeline, and the live "Live from GitHub" note spans
the row below all the tiles.

The details follow, beside the contents navigation. A "Live activity" section comes first among
them. The build writes only a placeholder for it (a heading, a note and the report's evidence commit as a data attribute); the
deployed Worker replaces the placeholder with six panels read from GitHub: **waiting on you**
(open pull requests labelled `needs-owner` or with a review requested from someone, oldest first,
with a link to the founder decision runway; the engineering lead labels every pull request that
needs the owner, such as governance, ADR or spend approvals, `needs-owner`), **momentum** (how
long ago the newest commit, pull-request update or CI run happened, on any branch, and the oldest
open pull request; `STALL_AFTER_MS` in `live-model.mjs` is the stall threshold, four hours by
the owner's decision of 2026-10-31, so the panel shows "moving" or "stalled" against it),
**report freshness**
(whether `main` matches the evidence commit or is N commits ahead, so a pending reconciliation is
visible), **CI on main** (the latest workflow run on `main`), **in-flight work** (open pull
requests with their requirement ID, branch, draft flag, latest review, CI result and last commit)
and **recent activity** (the last fifteen merges, commits, pull-request events and CI runs, newest
first). Every item links into the Fixora repository and nothing else. Nothing in the section is a
requirement lifecycle status, and the note above it says so.

Then the "Progress charts" section (four of the derived figures below; the delivery timeline sits
in the status view); then every level-2 section
of the report in order (snapshot as cards, founder decisions, dashboard, recent and next
requirements, roadmap, current wave ledger, decisions, risks, metrics, change log and the
appendices); and last "About this report", with the "Report identity" rows (last updated,
authoritative view, evidence commit, evidence) and the report's audience and derived-view
statements. A contents navigation
links every section. Status cells (`DONE`, `IN PROGRESS`, `NOT STARTED`, `BLOCKED`, `OPEN`) become
badges that keep their text; progress cells of the form `n / m` gain a bar.

Five figures are derived from the report's own tables at build time; the "Progress charts"
section holds four of them and the delivery timeline ends the live row of the status view.
**What each wave delivers** shows every wave of the roadmap table with its scope, merged over total
requirements and the "What the business gets" text, the current wave outlined; a wave reads
"delivered" only when every one of its requirements is merged. The **exit gate** lists the current wave's exit criteria from the `Exit criterion | Requirements`
table of the Current Wave Detail section; a criterion is met when every requirement mapped to it
is DONE in the sequence table, otherwise it shows how many are merged and links the ones still to
merge. Criteria that check the whole wave rather than one requirement (a final smoke check, for
example) may follow the table as a list introduced by a paragraph starting "Checked at the
wave's final reconciliation"; the figure shows that paragraph and list after the table, the
summary and the exit gate tile give their number, and they are never counted as met. The **founder decision runway** lists the open decisions of the Founder Decisions Required
table, nearest first: for each, the number of requirements still to merge before the wave in its
"Earliest wave affected" column begins, summed from the roadmap table's per-wave `N / M` counts
(cross-checked against the claims block); a decision whose wave is the current one reads "needed
now", and one with no wave named stays last. The **execution sequence board** lists every requirement of the current wave in order, from the
`Seq | Requirement | Title | Status | Evidence` ledger of the Current Wave Detail section (the wave number is
read from that heading), with its status badge, a link to its requirement file and the claims
block's `next` requirement flagged. The **delivery timeline** (the last tile of the status view's live
row, labelled "Delivery timeline" and two cells wide from tablet width, owner requests of
2026-11-01; whole plan since 2026-11-02) shows the merged count over the whole catalog
(`catalog_total`, every wave), a wide inline SVG step sparkline of cumulative merges and, under it,
the first and last dates. The merges come from every wave ledger in the report: the current wave's
in Current Wave Detail and each completed wave's, kept with its evidence in the completed-work
appendix. For every DONE row, the date in `merged via pull request #N on YYYY-MM-DD` is the merge
date (since 2026-11-29 a requirement completed in its own pull request carries
`completed by pull request #N on YYYY-MM-DD` instead, the date it set DONE; exactly one of the two); same-day merges form one step; the DONE rows across all ledgers must be exactly the claims
block's `done` list; the sparkline runs from the first merge to the "Last updated" date and from 0
to the merged count, so the line always ends at the top of the chart (owner request of 2026-11-02);
the tile value states that count against the catalog total. A completed wave's ledger must therefore keep its dated evidence when it
moves to the appendix.
Its text is HTML, never SVG text, so it stays legible at tile size, and the SVG keeps its aspect
ratio at the tile's width so it cannot overflow. The SVG carries an accessible title and
description, each step a hover title, and a visually hidden list repeats every step in text. Every plotted value traces to a report row and is cross-checked against the claims block,
and the build fails rather than approximates. Mentions of `pull request #N` in evidence,
change-log and snapshot cells, and the evidence commit, link to the repository.

**What moved, and how fast** (owner request of 2026-12-02): a status-view panel derived from the delivery
timeline alone, so it needs no new report table and no clock: the requirements merged in the seven days
up to the report's Last updated date, the merged count of each of the last four seven-day periods, and a
straight-line estimate of the remaining requirements from the slowest and fastest of those periods. The
estimate is labelled as not a commitment; it ignores scope changes, gates and owner items.
**Open items by owner** (owner request of 2026-12-02): an optional panel in the status view, above
the wave exits, read from the snapshot's `### Open items by owner` table (`Owner | Item | Blocks | Since | Needed by`).
Owner is `Owner`, `Build` or `Counsel`, Since is a calendar date; the panel lists the owner's items first and
oldest first, with a count per owner. A report without the sub-heading has no panel; once present, a malformed
table fails the build with a `SITE_OWNER_ITEMS_*` code.

Accessibility: semantic landmarks, a skip link, one heading hierarchy, keyboard-reachable
navigation and table regions, captions and scoped column headers on every table, visible focus,
system fonts, a dark palette through `prefers-color-scheme`, a print stylesheet, and no client-side
JavaScript at all.

### Hosting spend

The owner asked on 2026-11-01 to see the hosting spend on the progress report. The report carries
an optional second machine-readable block, placed after the claims block, which
`node scripts/railway/spend.mjs --write docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` refreshes
from Railway at every delivery together with the "Hosting spend" row of report section 1:

```text
<!-- hosting-spend
provider: Railway
project: Fixora Development and Fixora Staging
budget_dollars: 50
enforcement: monitored
status: not-provisioned
spent_dollars: none
projected_dollars: none
period_start: none
period_end: none
read_at: none
-->
```

`project` names every project of the one monitored budget (FIX-DEP-002 D9: Fixora Development and
Fixora Staging share it, and the figures are their sum; the report row splits it by project).
`status` is `not-provisioned`, `within-budget`, `projected-over` or `over-budget`. Dollars carry
exactly two decimal places or read `none`; `budget_dollars` is a positive whole number or a
two-place decimal; `enforcement` is `monitored` (the budget is watched, never a hard stop);
`period_start` and `period_end` are the UTC dates of the billing period; `read_at` is
`YYYY-MM-DDTHH:MMZ`. While not provisioned every reading is `none`; otherwise the spend, the period
and the read time are required and the projection may be `none` (fewer than 24 hours observed). The
model recomputes the status from the figures (over budget when spent reaches the budget, projected
over when the projection exceeds it, otherwise within budget) and rejects a block that disagrees.
Key order is free; every key is required.

`report-model.mjs` reads the block into `model.spend` (`null` when the block is absent, so older
reports and fixtures keep building). The status view then shows a **Hosting spend** section, the last
section of the combined next-up and founder-decisions tile (owner requests of 2026-11-01 and
2026-11-08): "Not yet provisioned" with the budget, or the spend against the budget
with a bar, the billing period, the projection ("too early to project" without one) and the read
time in UTC. When the spend is projected over or over the budget the tile adds a "Projected over
budget" or "Over budget" badge and the bar turns amber or red (`bar-warn`, `bar-over`); the badge
text carries the meaning. The bar stops at the budget while its label keeps the real figure. The
build only reads the block; it never calls Railway, and `progress-metrics --check` never sees the
block, because its claims parser stops at the claims block's own `-->`.

### The Now tile

The owner asked on 2026-11-01 to see what the engineering lead is doing right now, not only
merges and CI. The engineering lead opens the draft pull request when work on a requirement begins
and keeps one machine-readable block in its description current at every step change (research
started, a workflow finished, CI failed, a merge), using the helper below. GitHub hides HTML
comments in the rendered description; the pull-request list the Worker already reads returns the
raw body, so the tile needs no extra request, access or secret.

```text
<!-- fixora-now
step: research
detail: 2 of 3 research agents done; plan draft and critique follow
updated: 2026-11-01T15:10Z
waiting: <only with step waiting: the question the owner must answer>
log: 2026-11-01T14:52Z research | research started
log: 2026-11-01T15:10Z plan | plan draft started
-->
```

- The opening marker stands alone at the start of its line (not indented, quoted or after other
  text, and not inside a fenced code block) and the block is closed by `-->`; one block per
  description. `step`, `detail` and `updated` are required, once each; `log` lines are optional,
  at most five, newest last, each `time step | text`. No other key is allowed.
- `step` is one of the track `research`, `plan`, `implement`, `checks`, `review`, `fixes`,
  `ready`, `merge`, `reconcile`, or `waiting` (blocked on the owner), which needs a `waiting` line
  with the question; no other step may carry one.
- Times are UTC `YYYY-MM-DDTHH:MMZ` and must name a real minute. The Worker refuses a block with
  a time more than ten minutes (`NOW_FUTURE_MAX_MS`) ahead of the request time, so a future time
  can neither win the selection nor hide staleness; the helper always writes the current time.
- `detail`, `waiting` and log texts are short plain text: 1 to 200 characters, no control or
  direction characters, no comment marker, and nothing the page's output guard would refuse once
  escaped (an absolute URL outside the repository, a handler-shaped word such as `onload=`, an
  `href=` or `src=`, a credential or an email address). A block the page could not show is
  therefore refused as a whole instead of rejecting the status fragment.

`live-now.mjs` is the one implementation of the format: the Worker and the helper import it, so
they cannot drift. Among the open pull requests the Worker shows the valid block with the newest
`updated` time (ties: the more recently updated pull request, then the higher number). The tile
fills its own slot (`id="live-now"`) under the status view's wave row, across the full width: the requirement ID (from the pull request
title or branch) and the step, the detail, "Updated N min ago on #N" linked to the pull request,
the step track (past steps carry a check mark and hidden "finished" text, the current one an
outline, `aria-current="step"` and hidden "current step" text, later ones are muted and dashed),
and the log lines with their times, newest first. While `waiting`, the value reads "Waiting on
you", the question stands out in its own line and the track marks the newest track step the log
records; when the log records none, no step is current and a "Paused" note above the track says
why. When `updated` is older than `STALL_AFTER_MS` (four hours, the same limit as the momentum
tile) a "stale" badge adds "No update for more than 4 hours, the agreed limit." (the momentum
tile's wording). Everything is escaped and the only link is the pull request's repository URL.

Without any block there is no tile and the slot stays hidden. A malformed block is never shown:
the tile is absent and a line in its slot names the pull request and the code (table below); the
other tiles and the page are unaffected. If the rendered tile ever failed the output guard, the
slot would show `LIVE_FRAGMENT_REJECTED` instead; without a token or a GitHub snapshot the slot
stays hidden, because the live status above already names the code. Do not paste a literal example block into a pull request description: it
would be read as that pull request's status.

The helper (zero dependencies, `gh` must be authenticated):

```sh
node scripts/progress-site/now.mjs --pr <n> --step <step> --detail "<text>" \
  [--waiting "<question>"] [--log "<text>"]
```

It validates everything before any `gh` call, reads the description with
`gh pr view <n> -R PlaidwareSolutions/fixora-platform --json body`, replaces the block in place
(or appends one; duplicates are removed, and a malformed block is replaced with a note; an
unclosed block is refused with `LIVE_NOW_UNCLOSED`, because where it ends cannot be known), sets
`updated` to now to the minute, appends a log line (its text `--log`, else the question while
waiting, else the detail), keeps the newest five, parses the result back and writes it with
`gh pr edit <n> -R PlaidwareSolutions/fixora-platform --body-file -` on stdin. A failed `gh` call
prints the first line of its stderr (for example an authentication or not-found message), never the
description. Exit codes: 0 updated, 1 a `gh` call failed, 2 usage error or refusal (nothing
edited).

## Report Markdown renderer

`markdown.mjs` is a **Fixora progress-report Markdown renderer**, not a general Markdown
implementation. It supports exactly the grammar the report uses plus two inexpensive additions:

| Supported                                      | Notes                                                    |
| ---------------------------------------------- | -------------------------------------------------------- |
| `#` to `####` headings                         | one `#` title, `##` sections                             |
| paragraphs, `**strong**`, `` `code` ``         | `& < > "` are always escaped                             |
| `\| a \| b \|` pipe tables                     | header, delimiter row with alignment, `\|` literal pipe  |
| `- item` bullet lists, `1. item` ordered lists | one level, tight; a list may directly follow a paragraph |
| `---` thematic break                           | must not sit directly under text (setext heading)        |
| ` ``` ` fenced code blocks                     | addition: the report does not use them yet               |
| `<!-- ... -->` comments at column 0            | consumed as data (the claims block); never emitted       |

Everything else (links, images, raw HTML, autolinks, blockquotes, nested lists, loose lists,
`*emphasis*`, `_emphasis_`, entities, backslash escapes, hard line breaks, strikethrough, `*`
bullets, deeper headings, indented code, setext headings) fails the build with
`SITE_UNSUPPORTED_MARKDOWN` and the source line. Extend the grammar only when the report needs it,
with a test for the new construct and for its failure mode.

## Failure behaviour

The build writes nothing unless every check passes. Findings print as
`progress-site FAIL <CODE> [line N] message`; exit code 1 means findings, 2 means a usage error.

| Code                           | Cause                                                                                                            | Fix                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `SITE_REPORT_MISSING`          | the report is not at `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`                                           | restore the report or pass `--report`                                               |
| `SITE_UNSUPPORTED_MARKDOWN`    | a construct outside the renderer grammar                                                                         | rewrite the line, or extend the renderer with tests                                 |
| `SITE_TABLE_MALFORMED`         | a pipe table with inconsistent cells or a bad delimiter row                                                      | fix the table at the reported line                                                  |
| `SITE_TITLE_MISSING`           | the report does not start with a `#` title                                                                       | keep the level-1 title first                                                        |
| `SITE_STRUCTURE_INVALID`       | a second `#` title, a sub-heading before any section, a duplicated required section                              | keep one title and one instance of each section                                     |
| `SITE_CLAIMS_BLOCK_MISSING`    | no `<!-- progress-metrics -->` block                                                                             | keep the claims block (Operating Manual section 24)                                 |
| `SITE_CLAIMS_KEY_MISSING`      | a required claims key is absent                                                                                  | restore the key                                                                     |
| `SITE_CLAIMS_VALUE_INVALID`    | a claims value is malformed or internally inconsistent                                                           | reconcile the report with `node scripts/progress-metrics.mjs`                       |
| `SITE_SPEND_DUPLICATE`         | more than one `<!-- hosting-spend -->` block, or a key repeated inside it                                        | keep one block with each key once                                                   |
| `SITE_SPEND_KEY_MISSING`       | the hosting-spend block lacks a key or leaves one empty                                                          | restore the key; rerun `node scripts/railway/spend.mjs --write`                     |
| `SITE_SPEND_KEY_UNKNOWN`       | a hosting-spend line is not one of the ten keys in `key: value` form                                             | remove the line                                                                     |
| `SITE_SPEND_VALUE_INVALID`     | a hosting-spend value breaks a format or state rule, or the status disagrees with the figures                    | rerun `node scripts/railway/spend.mjs --write`; never edit the figures by hand      |
| `SITE_SECTION_MISSING`         | a level-2 section the site relies on was renamed or removed                                                      | restore the heading, or update `REPORT_SECTIONS` in `report-model.mjs` deliberately |
| `SITE_IDENTITY_TABLE_MISSING`  | the "Report identity" table is missing or not two columns                                                        | restore the table                                                                   |
| `SITE_IDENTITY_ROW_MISSING`    | a required identity row is missing                                                                               | restore the row                                                                     |
| `SITE_SNAPSHOT_TABLE_MISSING`  | the snapshot section has no two-column table                                                                     | restore the `Item / Value` table                                                    |
| `SITE_BOARD_TABLE_MISSING`     | the Current Wave Detail heading names no wave, or the section has no Seq/Requirement/Status table                | restore the heading and the sequence table                                          |
| `SITE_BOARD_ROW_INVALID`       | a sequence row lacks a numeric Seq, a requirement ID or one of the four statuses                                 | fix the row at the reported line                                                    |
| `SITE_BOARD_SEQUENCE_INVALID`  | sequence numbers are not 1..N in order, or a requirement ID repeats                                              | renumber or deduplicate the rows                                                    |
| `SITE_BOARD_CLAIMS_MISMATCH`   | the sequence table disagrees with the claims block (count, DONE, IN PROGRESS, BLOCKED)                           | reconcile the table and the claims block with `node scripts/progress-metrics.mjs`   |
| `SITE_TIMELINE_TABLE_MISSING`  | the Current Wave Detail ledger has no Evidence column beside Seq, Requirement and Status                         | restore the Evidence column                                                         |
| `SITE_EVIDENCE_DATE_MISSING`   | a DONE row has no `merged via` or `completed by pull request #N on YYYY-MM-DD`                                   | add the merge date to the Evidence cell                                             |
| `SITE_EVIDENCE_DATE_INVALID`   | a merge date is not a calendar date or is after "Last updated", a row names two, or "Last updated" is not a date | fix the date at the reported line                                                   |
| `SITE_TIMELINE_INCOMPLETE`     | the DONE rows of the wave ledgers do not match the claims block                                                  | list every DONE requirement exactly once, in its wave's ledger                      |
| `SITE_ROADMAP_TABLE_MISSING`   | the roadmap section has no Wave/Requirements/Status table                                                        | restore the table                                                                   |
| `SITE_ROADMAP_ROW_INVALID`     | a roadmap row lacks a wave number, a count or an `N / M` status matching the count                               | fix the row at the reported line                                                    |
| `SITE_ROADMAP_MISMATCH`        | the roadmap's waves, totals or merged counts disagree with the claims block                                      | reconcile the roadmap with `node scripts/progress-metrics.mjs`                      |
| `SITE_DECISIONS_TABLE_MISSING` | the Founder Decisions Required section has no ID/Decision/Earliest wave affected/Status table                    | restore the table                                                                   |
| `SITE_DECISIONS_ROW_INVALID`   | a decision row lacks an `FD-N` id or an upper-case status, or names a wave the roadmap does not have             | fix the row at the reported line                                                    |
| `SITE_GATE_TABLE_MISSING`      | the Current Wave Detail section has no `Exit criterion                                                           | Requirements` table                                                                 | restore the exit-gate mapping |
| `SITE_GATE_ROW_INVALID`        | an exit criterion is empty or names a requirement outside the sequence table                                     | fix the row at the reported line                                                    |
| `SITE_GATE_COVERAGE`           | a sequence requirement is mapped to no exit criterion, or to more than one                                       | map every requirement exactly once                                                  |
| `SITE_GATE_WAVE_END_INVALID`   | the "Checked at the wave's final reconciliation" paragraph is not followed directly by a list                    | list the whole-wave criteria right after that paragraph                             |
| `SITE_SOURCE_UNSAFE`           | the report contains an email address or a credential-like string                                                 | remove it from the report; the site never publishes it                              |
| `SITE_OUTPUT_UNSAFE`           | generated output would load or run something, or lost a header                                                   | fix the renderer, stylesheet or `static/` file                                      |
| `SITE_STATIC_FILE_MISSING`     | `site.css`, `static/404.html` or `static/_headers` is missing                                                    | restore the file                                                                    |
| `SITE_OUTPUT_DIR_UNSAFE`       | the output directory holds files this build does not own                                                         | use an empty directory or the default `dist/`                                       |

The build deliberately does **not** run `progress-metrics --check`: that check compares the report
with the current tip of `main` and is expected to fail between a merge and the next reconciliation
(report Appendix H), which must not stop the site from publishing the report as it stands.

The derived visuals add two structural requirements on top of the sections above, recorded in
Operating Manual section 24: the Current Wave Detail section must keep the complete
`Seq | Requirement | Title | Status | Evidence` ledger for the wave named in its heading, in order,
with the four statuses only, and every DONE row's Evidence cell must carry one `merged via pull
request #N on YYYY-MM-DD` entry dated on or before "Last updated". The Recent and Next Requirements
section is required but holds only the newest merges and the next requirements, so the visuals
never read it. The exit gate and the runway add three more, which reconciliations must keep:
the Current Wave Detail section keeps its `Exit criterion | Requirements` table with every
sequence requirement mapped exactly once (when the next wave's detail replaces this one, its exit
criteria from that wave's execution sequence come with it); the roadmap keeps an `N / M` count per
wave; and the Founder Decisions Required table keeps its "Earliest wave affected" column.

### Runtime codes (shown inside the "Live activity" section)

The Worker never fails the page. When it cannot produce live facts, the section shows one line
with a stable code and the report below is unaffected. Only the HTTP status is ever dynamic; no
response body or token text is shown.

| Code                                            | Cause                                                              | Fix                                                                   |
| ----------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `LIVE_TOKEN_MISSING`                            | the `GITHUB_TOKEN` secret is not set on the Worker                 | add the secret in the Cloudflare dashboard (see Workers Builds below) |
| `LIVE_GITHUB_HTTP_401`                          | the token expired or was revoked                                   | create a new fine-grained token and replace the secret                |
| `LIVE_GITHUB_HTTP_403`, `LIVE_GITHUB_HTTP_404`  | the token lacks a permission or cannot see the repository          | check the token's repository access and read permissions              |
| `LIVE_GITHUB_RATE_LIMITED`                      | the token's hourly request budget is exhausted                     | wait; the Worker asks GitHub at most once a minute per isolate        |
| `LIVE_GITHUB_TIMEOUT`, `LIVE_GITHUB_NETWORK`    | GitHub did not answer in time or at all                            | transient; reload after a minute                                      |
| `LIVE_GITHUB_INVALID_JSON`, `LIVE_GITHUB_SHAPE` | GitHub answered with something the Worker does not understand      | transient or an API change; check the Worker against the REST version |
| `LIVE_EVIDENCE_SHA_UNKNOWN`                     | the report's evidence commit is not on GitHub (rewritten history)  | reconcile the report against the current `main`                       |
| `LIVE_FRAGMENT_REJECTED`                        | the rendered section failed the output guard (hostile GitHub text) | inspect recent pull-request titles, branch names and commit subjects  |
| `LIVE_INTERNAL`                                 | an unexpected failure inside the Worker                            | check the Worker logs in the Cloudflare dashboard                     |

The "Now" tile adds its own codes. They appear in a line in the Now slot at the end of the status tiles row, name
the pull request whose block cannot be read, and affect nothing else.

| Code                          | Cause                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------- |
| `LIVE_NOW_DUPLICATE`          | the description holds more than one block                                             |
| `LIVE_NOW_UNCLOSED`           | the block has no closing `-->` (the helper refuses it: close or remove it by hand)    |
| `LIVE_NOW_LINE_INVALID`       | a line is not `key: value`, a key is unknown or repeated, or a log line is malformed  |
| `LIVE_NOW_KEY_MISSING`        | `step`, `detail` or `updated` is missing                                              |
| `LIVE_NOW_STEP_UNKNOWN`       | a step (of the block or a log line) is not one of the ten steps                       |
| `LIVE_NOW_TIME_INVALID`       | a time is not `YYYY-MM-DDTHH:MMZ`, names no real minute, or is over 10 min ahead      |
| `LIVE_NOW_TEXT_INVALID`       | a text is empty, longer than 200 characters, or holds something the page may not show |
| `LIVE_NOW_WAITING_MISSING`    | `step: waiting` without a `waiting` line                                              |
| `LIVE_NOW_WAITING_UNEXPECTED` | a `waiting` line with another step                                                    |
| `LIVE_NOW_LOG_LIMIT`          | more than five log lines                                                              |

Fix any of them by running the helper again for that pull request: it replaces the block. An
unclosed block is the exception: add its `-->` or delete it in the description first.

A section showing the build's placeholder text ("This copy was served without it") means the Worker
did not run for the request: check `run_worker_first` in `wrangler.jsonc` and the deploy logs.

## Security and privacy

The site will sit behind Cloudflare Access, but the repository assumes the output could be exposed
by mistake:

- The build reads only the report; HTML comments (including the claims block) are never emitted.
- An input guard refuses email addresses, private keys, Cloudflare, GitHub, AWS, payment and chat
  tokens, bearer tokens, credential assignments and long hexadecimal strings in the report.
- An output guard refuses scripts, frames, forms, media, inline styles and event handlers,
  protocol-relative URLs, numeric character references, meta refresh, comments and any `<link>`
  other than the local stylesheet; CSS may not `@import` or `url()`. The only absolute URLs
  allowed are links into `https://github.com/PlaidwareSolutions/fixora-platform/` (pull requests,
  commits, branches, workflow runs, requirement files); every `href` must point at the page, the
  site or that repository. The constant lives in `repository.mjs` and is never read from git or
  the environment. Links carry `rel="noopener"` and the page sends no referrer.
- The page carries `noindex, nofollow, noarchive` and a Content Security Policy in a meta tag; the
  `_headers` file repeats the policy at the edge with `frame-ancestors 'none'`, `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Robots-Tag` and
  `Cache-Control: no-store`. The build fails if a required header line disappears.
- No cookies, forms, analytics, telemetry, external fonts, stylesheets, scripts or assets.
- The Worker runs for `/` only and composes the page on the server; there is still no client-side
  JavaScript. The GitHub token is a Cloudflare secret, never in the repository, the configuration
  or the page; it travels only in the `Authorization` header to `api.github.com`. Everything
  GitHub returns is untrusted: text is stripped of control characters, bounded and HTML-escaped,
  links are rebuilt from validated identifiers (GitHub's own `html_url` values are ignored), and
  the rendered section must pass the same output guard as the built page before it is injected.
  Any failure serves the untouched page.
- **No authentication is built into the site and none may be added.** Cloudflare Access owns
  authentication and authorisation; a hostname, identity provider and policy are attached in the
  Cloudflare dashboard after the repository change is merged, and they never appear here.

Repository tests prove the content of `_headers` and of the page. They cannot prove what the edge
returns: verify response headers after deployment (see below).

## Email and Telegram alerts

The owner decided on 2026-10-31 to be told by email, at several addresses, and by Telegram, when
development needs them. The Worker's cron trigger (`triggers.crons`, every thirty minutes) calls `scheduled` in
`worker.mjs`, which runs `alerts.mjs`. Each run reads the same GitHub lists as the live panel
(commits on `main`, open and closed pull requests, workflow runs: four requests) and, when either
rule is due, sends one plain-text email per recipient and one plain-text Telegram message per chat:

| Rule           | First email                                                                                       | Reminder                      |
| -------------- | ------------------------------------------------------------------------------------------------- | ----------------------------- |
| Waiting on you | the run after a pull request opens labelled `needs-owner` or with a review requested from someone | every 24 hours while it waits |
| Stalled        | the run after four hours pass with no commit, pull-request update or CI run (`STALL_AFTER_MS`)    | every 24 hours while it lasts |

Every email lists everything currently waiting on the owner (oldest first, each with its pull
request link and how long it has waited) and the momentum line, so one email is a full picture.
Decisions are stateless: a run looks only at the half-hour window ending at its scheduled time, so
each crossing lands in exactly one run and no storage is needed. Two limits follow from that: a
label or review request added to a pull request after it was opened is first reported at its next
24-hour mark rather than at once, and a cron run that Cloudflare skips loses that window's alert.
Nothing is sent when nothing is due; there is no daily all-clear.

The alerts are facts about GitHub, like the live panel: they carry no lifecycle status, link only
into the repository, and contain no token. Subjects are built from fixed words and numbers only,
GitHub text appears only in the body after `cleanText`, and the sender and recipients come from
secrets, so no address is in the repository. Telegram messages are the subject plus the email body,
sent without `parse_mode` so no title can inject markup, cut to 4,000 characters. The only host
the alerts call besides GitHub is `api.telegram.org`. Each channel is independent: a channel whose
secrets are all unset is off, and a misconfigured or failing channel never stops the other.

**Owner setup (one time).** Email Routing and cron triggers are part of Cloudflare's free plan.

1. **Choose a sending domain without disturbing existing mail.** In the Cloudflare dashboard open
   the `plaidware.com` zone, then **Email**, **Email Routing**. If `plaidware.com` already receives
   mail through another provider, do not enable Email Routing on the apex domain: it replaces the
   domain's MX records. Add a subdomain instead (Email Routing, **Settings**, **Subdomains**, for
   example `alerts.plaidware.com`), which adds DNS records for that subdomain only.
2. **Verify every recipient.** Under **Destination addresses**, add each address that should get
   alerts; each recipient clicks the verification link Cloudflare sends. The binding sends only to
   verified destination addresses.
3. **Set two secrets** from the repository root with the pinned Wrangler:

   ```text
   pnpm exec wrangler secret put ALERT_FROM --config scripts/progress-site/wrangler.jsonc
   pnpm exec wrangler secret put ALERT_TO --config scripts/progress-site/wrangler.jsonc
   ```

   `ALERT_FROM` is one sender address on the domain or subdomain from step 1 (for example
   `progress` at that subdomain). `ALERT_TO` is the recipients separated by commas, at most ten.

4. **Check it.** `pnpm exec wrangler tail --config scripts/progress-site/wrangler.jsonc` shows one
   line per run, `progress-site alerts: <code> (email <code> <n>, telegram <code> <n>)`; the
   Worker's Settings, Triggers page lists past cron events. Labelling a new pull request
   `needs-owner` produces an alert within thirty minutes.

**Telegram setup (one time, free).**

1. In Telegram, open a chat with **@BotFather**, send `/newbot`, and give it a name and a username
   ending in `bot`. BotFather replies with the bot token. Treat it like a password.
2. Create a Telegram group (for example "Fixora alerts"), add everyone who should get alerts, and
   add the bot. One group means one chat ID for everybody. A bot can message a person directly only
   after that person has opened the bot and pressed **Start**.
3. Send any message in the group, then find the group's chat ID: open
   `https://api.telegram.org/bot<token>/getUpdates` in a browser and read `"chat":{"id":...}`. Group
   IDs are negative numbers, for example `-1001234567890`.
4. Set two secrets the same way as above:

   ```text
   pnpm exec wrangler secret put TELEGRAM_BOT_TOKEN --config scripts/progress-site/wrangler.jsonc
   pnpm exec wrangler secret put TELEGRAM_CHAT_IDS --config scripts/progress-site/wrangler.jsonc
   ```

   `TELEGRAM_CHAT_IDS` takes one or more chat IDs (or `@channelname`) separated by commas, at most
   ten.

| Code                                  | Meaning                                                                | Fix                                                          |
| ------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `ALERT_SENT`                          | every recipient's message was accepted                                 | none                                                         |
| `ALERT_NOTHING_DUE`                   | no rule was due in this window                                         | none                                                         |
| `ALERT_NOT_CONFIGURED`                | `ALERT_FROM` or `ALERT_TO` is not set                                  | set both secrets (step 3)                                    |
| `ALERT_ADDRESS_INVALID`               | a secret holds something that is not a plain address                   | reset the secret with bare addresses separated by commas     |
| `ALERT_TOO_MANY_RECIPIENTS`           | more than ten recipients                                               | shorten `ALERT_TO`                                           |
| `ALERT_BINDING_MISSING`               | the `ALERT_EMAIL` binding is absent from the deployment                | redeploy from `main`; check `send_email` in `wrangler.jsonc` |
| `ALERT_SEND_FAILED`                   | at least one recipient was refused; the others were still sent         | verify that address in Email Routing; check `ALERT_FROM`     |
| `LIVE_TOKEN_MISSING`, `LIVE_GITHUB_*` | GitHub could not be read; same meaning as in the live section          | see the runtime codes table above                            |
| `ALERT_INTERNAL`                      | an unexpected failure                                                  | check the Worker logs                                        |
| `off`                                 | that channel's secrets are not set                                     | none, unless the channel is wanted                           |
| `TELEGRAM_NOT_CONFIGURED`             | only one of the two Telegram secrets is set                            | set both Telegram secrets                                    |
| `TELEGRAM_TOKEN_INVALID`              | the token is not in BotFather's format                                 | copy the token from BotFather again                          |
| `TELEGRAM_CHAT_INVALID`               | a chat entry is not a numeric ID or `@channelname`                     | reset `TELEGRAM_CHAT_IDS`                                    |
| `TELEGRAM_HTTP_<status>`              | Telegram refused a message (403: the bot was removed or never started) | re-add the bot to the group, or press Start in the bot chat  |
| `TELEGRAM_NETWORK`                    | Telegram did not answer in time                                        | transient                                                    |

## Cloudflare target: Workers Static Assets

`wrangler.jsonc` describes a **Worker with static assets** named `fixora-progress-site`: the script
`worker.mjs` runs for `/` only (`assets.run_worker_first: ["/"]`) and reads the built page through
the `ASSETS` binding; `/site.css`, the not-found page and every unknown path are answered by the
asset layer without the script. A cron trigger every thirty minutes and the `ALERT_EMAIL`
send-email binding run the email alerts (see "Email alerts"). There are no variables, no other
bindings, no addresses, no account identifier, no routes and no domain in the file; the secrets
`GITHUB_TOKEN`, `ALERT_FROM`, `ALERT_TO`, `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_IDS` are set
with Wrangler and never named there. It sets `workers_dev: false` and `preview_urls: false`, so a deploy
exposes nothing until a hostname and Cloudflare Access are attached deliberately. The Worker
exists for the one need static assets cannot meet, live GitHub facts, and was added under owner
review on 2026-10-31; any further Worker behaviour requires the same review.

Wrangler is pinned in the pnpm catalog (`pnpm-workspace.yaml`) and declared as a root
`devDependency`, so local dry runs and the Cloudflare deploy use the same reviewed version instead
of whatever `npx wrangler` resolves to on the day. Its transitive dependencies `esbuild` and
`workerd` ship post-install scripts; `allowBuilds` marks them disallowed, so `pnpm install` runs no
third-party install scripts. `esbuild` still bundles `worker.mjs` without its script because the
platform binary ships as an optional dependency, and `workerd` is needed only for a local
`wrangler dev`, which nothing here relies on: the Worker is tested with an injected fetch, clock
and assets binding under Node's test runner.

### Eventual Workers Builds configuration (applied manually after merge)

| Setting                    | Value                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Git repository             | this repository                                                                                                                       |
| Production branch          | `main`                                                                                                                                |
| Root directory             | `/` (repository root, so the pinned Wrangler in `node_modules` is used)                                                               |
| Build command              | `pnpm progress-site:build`                                                                                                            |
| Deploy command             | `pnpm exec wrangler deploy --config scripts/progress-site/wrangler.jsonc`                                                             |
| Build watch paths, include | `docs/progress/*`, `scripts/progress-site/*`, `scripts/progress-metrics.mjs`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` |
| Build variable             | `NODE_VERSION` = the version in `.nvmrc` (the repository is `engineStrict`)                                                           |
| Non-production branches    | no deploy                                                                                                                             |

**Worker secret.** The live section needs one secret on the Worker, `GITHUB_TOKEN`: a GitHub
fine-grained personal access token whose resource owner is `PlaidwareSolutions`, whose repository
access is `fixora-platform` only, and whose repository permissions are read-only **Actions**,
**Contents**, **Metadata** and **Pull requests**, nothing else. The owner creates it and sets it
with the pinned Wrangler from the repository root, after a one-time `pnpm exec wrangler login`:

```text
pnpm exec wrangler secret put GITHUB_TOKEN --config scripts/progress-site/wrangler.jsonc
```

Wrangler prompts for the value, stores it as a write-only runtime secret and rolls out a new
deployment; the value never appears on screen or in the repository. The dashboard route (Workers &
Pages, `fixora-progress-site`, Settings, **Runtime** variables and secrets, type Secret) is
equivalent when it is offered; it may wrongly report "a Worker that only has static assets" while
its metadata lags behind the first deployment that carried `worker.mjs`. The **Builds** section
has its own "Variables and secrets" box: that is the build environment, not the Worker, and the
token must never go there (it would be stored and shown in plain text). Secrets persist across
`wrangler deploy`; no `vars` exist. Until the secret is set the section reads
`LIVE_TOKEN_MISSING` and the rest of the page is unaffected. Note the token's expiry date: an
expired token shows as `LIVE_GITHUB_HTTP_401`.

Workers Builds installs dependencies with pnpm from the lockfile; the `packageManager` field and
`.npmrc` make pnpm switch itself to the pinned version. After the first successful deploy, attach
the hostname and the Access policy in the dashboard (Workers & Pages, then Access). **Do not enable
the `workers.dev` hostname or preview URLs, and do not share any hostname, until Cloudflare Access
protects it.** Enabling either later is a deliberate change to `wrangler.jsonc` after Access is in
place.

### How a report change reaches the site

1. The report is updated on a branch and merged to `main` (Operating Manual section 24).
2. Workers Builds sees a change under a watched path and runs the build and deploy commands.
3. The build renders the report as it is on `main`; a build failure means the report needs
   attention (see failure codes) and the previous deployment stays live.
4. Approved co-founders open the protected hostname and see the new report. Nothing is cached
   (`Cache-Control: no-store`).
5. On every view of `/` the Worker fills the "Live activity" section from GitHub, refreshing its
   facts at most once a minute per isolate; the page's own content never changes between builds.

### Post-deployment verification (every deploy that changes headers or configuration)

- The hostname prompts for Cloudflare Access before any content is served; the `workers.dev`
  hostname and preview URLs are off (Worker settings, Domains & Routes).
- Response headers on `/` include the Content Security Policy, `X-Content-Type-Options`,
  `X-Frame-Options`, `Referrer-Policy`, `X-Robots-Tag` and `Cache-Control` as in `_headers`.
- An unknown path returns the generated not-found page with status 404.
- The page shows the report's "Last updated" date and evidence commit for the merged report.
- The "Live activity" section is first in the page and in the contents list, shows its four
  panels and the "Fetched N s ago" note, and its freshness panel agrees with GitHub (compare the
  masthead's evidence commit with the tip of `main`). Before the secret exists it shows
  `LIVE_TOKEN_MISSING` and nothing else changes.
- `/site.css` returns the stylesheet, `/index.html` redirects to `/`, and an unknown path still
  returns the not-found page with status 404.
- The page source contains no `<script`, no token-shaped string, no email address, and every
  `https://` link starts with `https://github.com/PlaidwareSolutions/fixora-platform/`.
- A reload within a minute shows the same GitHub facts with updated relative times; after a minute
  new facts appear.

## Troubleshooting

| Symptom                                                     | Likely cause and fix                                                                          |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `progress-site FAIL SITE_...`                               | see the failure table above; the line number points at the report                             |
| `pnpm install` fails with `ERR_PNPM_IGNORED_BUILDS`         | a new dependency with build scripts appeared; review it and list it under `allowBuilds`       |
| Cloudflare build fails on the Node.js version               | set `NODE_VERSION` to the `.nvmrc` value; the repository is `engineStrict`                    |
| Cloudflare build uses the wrong pnpm                        | set `PNPM_VERSION` to the `packageManager` version in `package.json`                          |
| `pnpm exec wrangler --version` differs from the catalog pin | run `pnpm install --frozen-lockfile`                                                          |
| dry run reports `Read 0 files`                              | run `pnpm progress-site:build` first; `dist/` is generated, not committed                     |
| the site is reachable without a login prompt                | stop sharing the hostname; attach or repair the Cloudflare Access policy before anything else |
| a report merge did not rebuild the site                     | check the build watch paths and the production branch in Workers Builds                       |
| the not-found page is unstyled when opened locally          | expected: it references `/site.css` by absolute path for deep URLs on the deployed site       |
| dark mode looks wrong                                       | the palette follows `prefers-color-scheme`; both palettes are defined in `site.css`           |
| the "Live activity" section shows a `LIVE_*` code           | see the runtime codes table above                                                             |
| the "Live activity" section shows the placeholder note      | the Worker did not run for `/`: check `run_worker_first` in `wrangler.jsonc` and deploy logs  |
| the live section lags GitHub by a minute                    | expected: facts are refreshed at most once a minute per isolate                               |

## Files

| File                  | Role                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------- |
| `build.mjs`           | command-line entry: read, validate, render, guard, write                                                |
| `report-model.mjs`    | structural model of the report, its hosting-spend block and their stable failure codes                  |
| `markdown.mjs`        | the report Markdown renderer                                                                            |
| `render.mjs`          | page assembly: masthead, status view, charts, navigation, sections, about, badges, bars, links          |
| `derive.mjs`          | the sequence board and the delivery timeline derived from the report's tables, with their failure codes |
| `render-visuals.mjs`  | board and timeline markup (inline SVG sparkline) and the repository link helpers                        |
| `output-guard.mjs`    | fail-closed input and output guard, shared with the Worker at request time                              |
| `repository.mjs`      | the repository URL constant and the validated link builders                                             |
| `live-slot.mjs`       | the live placeholders (status, Now, activity) the build writes and the Worker replaces                  |
| `worker.mjs`          | the Worker entry: composes `/`, serves the untouched page on any failure, runs the cron alerts          |
| `alerts.mjs`          | alert rules, email and Telegram messages, and the cron run (Worker only)                                |
| `live-github.mjs`     | GitHub REST client and snapshot fetcher (Worker only)                                                   |
| `live-model.mjs`      | snapshot to view model: text cleaning, CI and review mapping, the feed                                  |
| `live-render.mjs`     | view model to the injected HTML fragment (Worker only)                                                  |
| `live-now.mjs`        | the "Now" status block format: parse, validate, format, update and select (Worker and helper)           |
| `now.mjs`             | command-line helper that sets the "Now" block in a pull request description through `gh`                |
| `live-memo.mjs`       | one-minute memo of settled loads with negative caching; pending loads are never shared between requests |
| `site.css`, `static/` | the stylesheet, the not-found page and the response headers file                                        |
| `wrangler.jsonc`      | Worker and static assets configuration                                                                  |
| `*.test.mjs`          | tests (`pnpm progress-site:test`); fixtures in `scripts/test-support/`                                  |
