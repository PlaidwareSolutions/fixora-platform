/**
 * Page assembly for the progress site (governance tooling, see README.md).
 *
 * Turns the report model into one static, script-free HTML document: masthead with the report
 * identity, the live-activity placeholder the deployed Worker fills in, an "at a glance" strip
 * read from the claims block, the section navigation, and every level-2 section of the report in
 * document order. All substantive text comes from the report; the only site-authored text is
 * chrome (labels, the derived-view notice, the footer). Table cells whose column is a status or
 * progress column gain a badge or a progress bar; the text is always kept, so colour never
 * carries meaning alone.
 */
import { LIVE_ID, renderLiveSlot } from './live-slot.mjs';
import { escapeHtml, renderInline, renderToken } from './markdown.mjs';
import { ALLOWED_LINK_TAGS } from './output-guard.mjs';
import {
  STATUS_CLASSES,
  externalLink,
  linkCommitSpans,
  linkPullRequests,
  renderDecisionRunway,
  renderDeliveryTimeline,
  renderExitGate,
  renderFeatureDelivery,
  renderSequenceBoard,
} from './render-visuals.mjs';
import { commitUrl } from './repository.mjs';
import { REPORT_PATH, plainText } from './report-model.mjs';

export const SITE_TITLE = 'Fixora Development Progress';
export const GLANCE_ID = 'at-a-glance';
/** Mirrors `_headers`; `frame-ancestors` is omitted because browsers ignore it in a meta tag. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'";

const STATUS_PATTERN = /^(DONE|IN PROGRESS|NOT STARTED|BLOCKED|OPEN)(?![A-Za-z])([\s\S]*)$/;
const PROGRESS_PATTERN = /^(\d+)\s*\/\s*(\d+)(?![\d/])([\s\S]*)$/;

function meter(value, max, extraClass = '') {
  const classes = extraClass ? `bar ${extraClass}` : 'bar';
  return `<progress class="${classes}" value="${value}" max="${max}" aria-label="${value} of ${max}"></progress>`;
}

/**
 * Table-cell hook: badges in status columns, bars in progress columns, pull-request links in
 * evidence and change-log entry columns, otherwise unchanged.
 */
export function decorateCell({ text, html, header, line }) {
  const column = plainText(header).toLowerCase();
  const value = text.trim();
  if (/\bstatus\b/.test(column)) {
    const match = STATUS_PATTERN.exec(value);
    if (match) {
      const badge = `<span class="badge badge-${STATUS_CLASSES[match[1]]}">${match[1]}</span>`;
      const rest = match[2].replace(/^,\s*/, ' ');
      return rest.trim() ? `${badge}${renderInline(rest, line)}` : badge;
    }
  }
  if (/\bprogress\b/.test(column)) {
    const match = PROGRESS_PATTERN.exec(value);
    if (match) {
      const current = Number(match[1]);
      const total = Number(match[2]);
      if (total > 0 && current <= total) {
        return `<span class="progress-cell">${meter(current, total)}<span class="progress-text">${html}</span></span>`;
      }
    }
  }
  if (/\bevidence\b|\bentry\b/.test(column)) return linkPullRequests(html);
  return html;
}

const chip = (id) => `<code class="req">${escapeHtml(id)}</code>`;
const chips = (ids) => (ids.length ? `<p class="chips">${ids.join(' ')}</p>` : '');

function tile({ label, value, hint, bar = '', extra = '', hero = false }) {
  return [
    `<div class="tile${hero ? ' tile-hero' : ''}">`,
    `<p class="tile-label">${label}</p>`,
    `<p class="tile-value">${value}</p>`,
    bar,
    extra,
    hint ? `<p class="tile-hint">${hint}</p>` : '',
    '</div>',
  ]
    .filter(Boolean)
    .join('\n');
}

function renderGlance(model) {
  const { claims, visuals } = model;
  const wave0Total = claims.waveTotals[0];
  const implementing = [...claims.inProgress, ...claims.awaitingMerge];
  const tiles = [
    tile({
      hero: true,
      label: 'Wave 0 progress',
      value: `<span class="hero-number">${claims.wave0Done}</span> <span class="hero-of">of ${wave0Total}</span>`,
      bar: meter(claims.wave0Done, wave0Total, 'bar-hero'),
      hint: 'Wave 0 requirements merged into main; no estimates or percentages',
    }),
    tile({
      label: 'Overall progress',
      value: `${claims.totalDone} of ${claims.catalogTotal}`,
      bar: meter(claims.totalDone, claims.catalogTotal),
      hint: 'Merged requirements across the whole catalog',
    }),
    tile({
      label: 'Completed requirements',
      value: String(claims.done.length),
      extra: chips(claims.done.map(chip)),
      hint: 'DONE: merged into main with a reachable implementation commit',
    }),
    tile({
      label: 'In implementation',
      value: implementing.length ? String(implementing.length) : 'None',
      extra: chips([
        ...claims.inProgress.map(chip),
        ...claims.awaitingMerge.map(
          (id) => `${chip(id)} <span class="chip-note">awaiting merge</span>`,
        ),
      ]),
      hint: implementing.length
        ? 'IN PROGRESS, including work finished on a branch but not yet merged'
        : 'No requirement is being implemented or awaiting merge',
    }),
    tile({
      label: 'Blocked',
      value: claims.blocked.length ? String(claims.blocked.length) : 'None',
      extra: chips(claims.blocked.map(chip)),
      hint: claims.blocked.length
        ? 'Implementation stopped pending a decision or dependency'
        : 'Nothing is stopped pending a decision or dependency',
    }),
    tile({
      label: 'Next requirement',
      value: claims.next ? chip(claims.next) : 'None',
      hint: 'First unstarted requirement in the execution sequence whose dependencies are complete',
    }),
    tile({
      label: 'Last completed',
      value: claims.lastCompleted ? chip(claims.lastCompleted) : 'None',
      hint: 'Most recently merged requirement',
    }),
    tile({
      label: 'Evidence commit',
      value: externalLink(
        commitUrl(claims.mainSha),
        `<code>${escapeHtml(claims.mainSha.slice(0, 7))}</code>`,
      ),
      hint: 'The main commit whose evidence this report describes',
    }),
  ];
  const figures = [
    visuals?.progress ? renderFeatureDelivery(visuals.progress) : '',
    visuals?.gate ? renderExitGate(visuals.gate) : '',
    visuals?.runway ? renderDecisionRunway(visuals.runway) : '',
    visuals?.board ? renderSequenceBoard(visuals.board, claims) : '',
    visuals?.timeline ? renderDeliveryTimeline(visuals.timeline) : '',
  ].filter(Boolean);
  return [
    `<section class="glance" id="${GLANCE_ID}" aria-labelledby="${GLANCE_ID}-heading">`,
    `<h2 id="${GLANCE_ID}-heading">At a glance</h2>`,
    '<p class="glance-note">Figures are read from the report’s machine-readable evidence block and its own tables. Progress is merged requirements over total requirements; nothing here is estimated.</p>',
    '<div class="tiles">',
    ...tiles,
    '</div>',
    ...figures,
    '</section>',
  ].join('\n');
}

function renderMasthead(model) {
  const identity = model.identity
    .map((row) => {
      const value =
        row.label.toLowerCase() === 'as of main commit' ? linkCommitSpans(row.html) : row.html;
      return `<div><dt>${escapeHtml(row.label)}</dt><dd>${value}</dd></div>`;
    })
    .join('\n');
  return [
    '<header class="masthead">',
    '<div class="masthead-inner">',
    '<p class="brand">Fixora</p>',
    `<h1>${renderInline(model.title, 1)}</h1>`,
    `<p class="masthead-note">Private co-founder view generated from <code>${escapeHtml(REPORT_PATH)}</code> on <code>main</code>. The Markdown report is the authoritative record; this page is regenerated from it and is never edited by hand.</p>`,
    '<dl class="identity">',
    identity,
    '</dl>',
    '</div>',
    '</header>',
  ].join('\n');
}

function sectionLabel(section) {
  if (section.kind === 'numbered') return section.label;
  if (section.kind === 'appendix') return `Appendix ${section.label}`;
  return null;
}

function renderNav(model) {
  const items = [
    `<li><a href="#${LIVE_ID}">Live activity</a></li>`,
    `<li><a href="#${GLANCE_ID}">At a glance</a></li>`,
    ...model.sections.map((section) => {
      const label = sectionLabel(section);
      const number = label ? `<span class="toc-number">${escapeHtml(label)}</span> ` : '';
      return `<li><a href="#${section.id}">${number}${renderInline(section.title, section.line)}</a></li>`;
    }),
  ];
  return [
    '<nav class="toc" aria-label="Page sections">',
    '<details class="toc-panel" open>',
    '<summary>Contents</summary>',
    '<ol class="toc-list">',
    ...items,
    '</ol>',
    '</details>',
    '</nav>',
  ].join('\n');
}

function renderPreamble(model) {
  const body = model.preamble
    .filter((token) => token !== model.identityToken && token.type !== 'hr')
    .map((token) => renderToken(token))
    .filter(Boolean);
  return body.length ? `<div class="preamble">\n${body.join('\n')}\n</div>` : '';
}

function renderSnapshot(table) {
  const cards = table.rows.map(
    (row) =>
      `<div class="card"><dt>${renderInline(row.cells[0], row.line)}</dt><dd>${linkPullRequests(renderInline(row.cells[1], row.line))}</dd></div>`,
  );
  return `<dl class="cards">\n${cards.join('\n')}\n</dl>`;
}

function renderSection(section) {
  let tableCount = 0;
  const hooks = {
    cell: decorateCell,
    caption: () => {
      tableCount += 1;
      return {
        id: `${section.id}-table-${tableCount}`,
        html: `${renderInline(section.title, section.line)}, table ${tableCount}`,
      };
    },
    table: (html) => {
      const captionId = `${section.id}-table-${tableCount}`;
      return `<div class="table-scroll" role="region" aria-labelledby="${captionId}" tabindex="0">${html}</div>`;
    },
  };
  const body = section.tokens
    .map((token) =>
      section.key === 'snapshot' && token === section.snapshotTable
        ? renderSnapshot(token)
        : renderToken(token, hooks),
    )
    .filter(Boolean);
  const label = sectionLabel(section);
  const number = label ? `<span class="section-number">${escapeHtml(label)}</span> ` : '';
  return [
    `<section class="report-section" id="${section.id}" aria-labelledby="${section.id}-heading">`,
    `<h2 id="${section.id}-heading">${number}${renderInline(section.title, section.line)}</h2>`,
    ...body,
    '<p class="back-to-top"><a href="#top">Back to top</a></p>',
    '</section>',
  ].join('\n');
}

function renderFooter() {
  return [
    '<footer class="site-footer">',
    `<p>Generated from <code>${escapeHtml(REPORT_PATH)}</code> by <code>scripts/progress-site</code>. The Markdown report on <code>main</code> is the single source of truth; this page is derived from it and is never edited by hand.</p>`,
    '<p>Publishing this page changes no requirement status or count. Access to it is controlled by the deployment layer, not by the page itself.</p>',
    '</footer>',
  ].join('\n');
}

/** Renders the complete index.html for a parsed report model. Deterministic: no dates, no ids. */
export function renderSite(model) {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow, noarchive">',
    `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}">`,
    '<meta name="color-scheme" content="light dark">',
    `<title>${escapeHtml(SITE_TITLE)}</title>`,
    ALLOWED_LINK_TAGS[0],
    '</head>',
    '<body id="top">',
    '<a class="skip-link" href="#main">Skip to main content</a>',
    renderMasthead(model),
    '<div class="layout">',
    renderNav(model),
    '<main id="main" class="content">',
    renderLiveSlot(model.claims.mainSha),
    renderGlance(model),
    renderPreamble(model),
    ...model.sections.map((section) => renderSection(section)),
    '</main>',
    '</div>',
    renderFooter(),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
