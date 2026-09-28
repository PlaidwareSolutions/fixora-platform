# scripts/progress-site/

Private, read-only co-founder progress website, generated from the authoritative Markdown report.
Repository tooling only: it is **not** one of the eight Fixora product deployables, it lives outside
`apps/`, and it is not one of the 208 numbered requirements.

```text
docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md   (authoritative, on main)
        │  pnpm progress-site:build                 deterministic, zero-dependency
        ▼
scripts/progress-site/dist/                       (generated, git-ignored, never edited)
        │  Cloudflare Workers Builds + pinned wrangler
        ▼
Cloudflare Workers Static Assets  ──  Cloudflare Access  ──  approved co-founder browser
```

## Source of truth

`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` on `main` is the single source of truth
(Operating Manual section 24). The website is derived presentation: every substantive sentence,
table, status and figure on the page comes from the report at build time, and the "at a glance"
figures are read from the report's own `<!-- progress-metrics -->` evidence block, the block that
`node scripts/progress-metrics.mjs --check` verifies against `main` at every reconciliation. The
only site-authored text is chrome (labels, the derived-view notice, the footer, the not-found page).

Consequences:

- The generated HTML is never committed, never edited by hand and never authoritative.
- Publishing the site changes no requirement status, count or lifecycle state.
- If the report changes, the site changes on the next build; nobody edits HTML.
- If the renderer cannot present something safely, the build fails and the Markdown stays the
  reference. The site never approximates the report.

## Commands

| Command                      | What it does                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm progress-site:build`   | Renders the report into `scripts/progress-site/dist/` (`--out`, `--root`, `--report`, `--json`) |
| `pnpm progress-site:test`    | Runs this directory's test suite with Node's built-in runner (also part of `pnpm test`)         |
| `pnpm progress-site:dry-run` | `wrangler deploy --dry-run` with the pinned Wrangler; validates the config, deploys nothing     |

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

Masthead with the report title and its "Report identity" rows (last updated, authoritative view,
evidence commit, evidence); an "at a glance" strip (Wave 0 progress, overall progress, completed
requirements, in implementation, blocked, next requirement, last completed, evidence commit);
the report's audience and derived-view statements; then every level-2 section of the report in
order, including the executive dashboard, current snapshot (as cards), roadmap, current wave
detail, completed work, current development, upcoming work, architecture and product decisions,
founder decisions, risks and blockers, metrics, change log and appendices. A contents navigation
links every section. Status cells (`DONE`, `IN PROGRESS`, `NOT STARTED`, `BLOCKED`, `OPEN`) become
badges that keep their text; progress cells of the form `n / m` gain a bar.

Accessibility: semantic landmarks, a skip link, one heading hierarchy, keyboard-reachable
navigation and table regions, captions and scoped column headers on every table, visible focus,
system fonts, a dark palette through `prefers-color-scheme`, a print stylesheet, and no client-side
JavaScript at all.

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

| Code                          | Cause                                                                               | Fix                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `SITE_REPORT_MISSING`         | the report is not at `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`              | restore the report or pass `--report`                                               |
| `SITE_UNSUPPORTED_MARKDOWN`   | a construct outside the renderer grammar                                            | rewrite the line, or extend the renderer with tests                                 |
| `SITE_TABLE_MALFORMED`        | a pipe table with inconsistent cells or a bad delimiter row                         | fix the table at the reported line                                                  |
| `SITE_TITLE_MISSING`          | the report does not start with a `#` title                                          | keep the level-1 title first                                                        |
| `SITE_STRUCTURE_INVALID`      | a second `#` title, a sub-heading before any section, a duplicated required section | keep one title and one instance of each section                                     |
| `SITE_CLAIMS_BLOCK_MISSING`   | no `<!-- progress-metrics -->` block                                                | keep the claims block (Operating Manual section 24)                                 |
| `SITE_CLAIMS_KEY_MISSING`     | a required claims key is absent                                                     | restore the key                                                                     |
| `SITE_CLAIMS_VALUE_INVALID`   | a claims value is malformed or internally inconsistent                              | reconcile the report with `node scripts/progress-metrics.mjs`                       |
| `SITE_SECTION_MISSING`        | a level-2 section the site relies on was renamed or removed                         | restore the heading, or update `REPORT_SECTIONS` in `report-model.mjs` deliberately |
| `SITE_IDENTITY_TABLE_MISSING` | the "Report identity" table is missing or not two columns                           | restore the table                                                                   |
| `SITE_IDENTITY_ROW_MISSING`   | a required identity row is missing                                                  | restore the row                                                                     |
| `SITE_SNAPSHOT_TABLE_MISSING` | the snapshot section has no two-column table                                        | restore the `Item / Value` table                                                    |
| `SITE_SOURCE_UNSAFE`          | the report contains an email address or a credential-like string                    | remove it from the report; the site never publishes it                              |
| `SITE_OUTPUT_UNSAFE`          | generated output would load or run something, or lost a header                      | fix the renderer, stylesheet or `static/` file                                      |
| `SITE_STATIC_FILE_MISSING`    | `site.css`, `static/404.html` or `static/_headers` is missing                       | restore the file                                                                    |
| `SITE_OUTPUT_DIR_UNSAFE`      | the output directory holds files this build does not own                            | use an empty directory or the default `dist/`                                       |

The build deliberately does **not** run `progress-metrics --check`: that check compares the report
with the current tip of `main` and is expected to fail between a merge and the next reconciliation
(report Appendix C), which must not stop the site from publishing the report as it stands.

## Security and privacy

The site will sit behind Cloudflare Access, but the repository assumes the output could be exposed
by mistake:

- The build reads only the report; HTML comments (including the claims block) are never emitted.
- An input guard refuses email addresses, private keys, Cloudflare, GitHub, AWS, payment and chat
  tokens, bearer tokens, credential assignments and long hexadecimal strings in the report.
- An output guard refuses scripts, frames, forms, media, inline styles and event handlers,
  absolute or protocol-relative URLs, meta refresh, comments and any `<link>` other than the local
  stylesheet; CSS may not `@import` or `url()`.
- The page carries `noindex, nofollow, noarchive` and a Content Security Policy in a meta tag; the
  `_headers` file repeats the policy at the edge with `frame-ancestors 'none'`, `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Robots-Tag` and
  `Cache-Control: no-store`. The build fails if a required header line disappears.
- No cookies, forms, analytics, telemetry, external fonts, stylesheets, scripts or assets.
- **No authentication is built into the site and none may be added.** Cloudflare Access owns
  authentication and authorisation; a hostname, identity provider and policy are attached in the
  Cloudflare dashboard after the repository change is merged, and they never appear here.

Repository tests prove the content of `_headers` and of the page. They cannot prove what the edge
returns: verify response headers after deployment (see below).

## Cloudflare target: Workers Static Assets

`wrangler.jsonc` describes an **assets-only Worker** named `fixora-progress-site`: no `main`
script, no bindings, no variables, no secrets, no account identifier, no routes, no domain. It sets
`workers_dev: false` and `preview_urls: false`, so a deploy exposes nothing until a hostname and
Cloudflare Access are attached deliberately. A Worker script would only be justified by a need
static assets cannot meet; none exists, and adding one requires human review.

Wrangler is pinned in the pnpm catalog (`pnpm-workspace.yaml`) and declared as a root
`devDependency`, so local dry runs and the Cloudflare deploy use the same reviewed version instead
of whatever `npx wrangler` resolves to on the day. Its transitive dependencies `esbuild` and
`workerd` ship post-install scripts that the assets-only flow does not need; `allowBuilds` marks
them disallowed, so `pnpm install` runs no third-party install scripts.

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

### Post-deployment verification (every deploy that changes headers or configuration)

- The hostname prompts for Cloudflare Access before any content is served; the `workers.dev`
  hostname and preview URLs are off (Worker settings, Domains & Routes).
- Response headers on `/` include the Content Security Policy, `X-Content-Type-Options`,
  `X-Frame-Options`, `Referrer-Policy`, `X-Robots-Tag` and `Cache-Control` as in `_headers`.
- An unknown path returns the generated not-found page with status 404.
- The page shows the report's "Last updated" date and evidence commit for the merged report.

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

## Files

| File                  | Role                                                                           |
| --------------------- | ------------------------------------------------------------------------------ |
| `build.mjs`           | command-line entry: read, validate, render, guard, write                       |
| `report-model.mjs`    | structural model of the report and its stable failure codes                    |
| `markdown.mjs`        | the report Markdown renderer                                                   |
| `render.mjs`          | page assembly: masthead, at-a-glance strip, navigation, sections, badges, bars |
| `output-guard.mjs`    | fail-closed input and output guard                                             |
| `site.css`, `static/` | the stylesheet, the not-found page and the response headers file               |
| `wrangler.jsonc`      | assets-only Worker configuration                                               |
| `*.test.mjs`          | tests (`pnpm progress-site:test`); fixture in `scripts/test-support/`          |
