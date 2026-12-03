/**
 * Page assembly for the progress site (governance tooling, see README.md).
 *
 * Turns the report model into one static, script-free HTML document: a compact masthead; the
 * status view (a one-line summary, the live row with the live-status placeholder the deployed Worker
 * fills in and the two-cell delivery timeline after it, the headline figures in two combined
 * tiles and the hidden "Now" placeholder the Worker fills in, then one cell per wave); then, beside the section navigation, the live-activity
 * placeholder, the progress charts, every level-2 section of the report in document order, and
 * the report identity at the bottom. All substantive text comes from the report; the only site-authored text is
 * chrome (labels, the derived-view notice, the footer). Table cells whose column is a status or
 * progress column gain a badge or a progress bar; the text is always kept, so colour never
 * carries meaning alone.
 */
import { LIVE_ID, renderLiveNowSlot, renderLiveSlot, renderLiveStatusSlot } from './live-slot.mjs';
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
  renderLanes,
  renderSequenceBoard,
  renderMovement,
  renderOwnerItems,
  renderWaveExits,
} from './render-visuals.mjs';
import { commitUrl } from './repository.mjs';
import { REPORT_PATH, plainText } from './report-model.mjs';

export const SITE_TITLE = 'Fixora Development Progress';
export const GLANCE_ID = 'at-a-glance';
export const STATUS_ID = 'status';
export const ABOUT_ID = 'about-this-report';
/** Mirrors `_headers`; `frame-ancestors` is omitted because browsers ignore it in a meta tag. */
export const CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'";

const STATUS_PATTERN = /^(DONE|IN PROGRESS|NOT STARTED|BLOCKED|OPEN)(?![A-Za-z])([\s\S]*)$/;
const PROGRESS_PATTERN = /^(\d+)\s*\/\s*(\d+)(?![\d/])([\s\S]*)$/;

function meter(value, max, extraClass = '', label = `${value} of ${max}`) {
  const classes = extraClass ? `bar ${extraClass}` : 'bar';
  return `<progress class="${classes}" value="${value}" max="${max}" aria-label="${escapeHtml(label)}"></progress>`;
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

/**
 * One section of a combined tile: its own label, value, optional bar and hint. The first part
 * leads (the hero value); the rest sit under a hairline. Owner request of 2026-11-02.
 */
function tilePart({ label, value, hint, bar = '', extra = '', id = '' }) {
  return [
    `<div class="tile-part"${id ? ` id="${id}"` : ''}>`,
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

function combinedTile(name, parts, hero = false) {
  return [
    `<div class="tile tile-combined${hero ? ' tile-hero' : ''}" role="group" aria-label="${name}">`,
    ...parts.filter(Boolean),
    '</div>',
  ].join('\n');
}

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
  const figures = [
    visuals?.progress ? renderFeatureDelivery(visuals.progress) : '',
    visuals?.gate ? renderExitGate(visuals.gate) : '',
    visuals?.runway ? renderDecisionRunway(visuals.runway) : '',
    visuals?.board ? renderSequenceBoard(visuals.board, claims) : '',
  ].filter(Boolean);
  return [
    `<section class="glance" id="${GLANCE_ID}" aria-labelledby="${GLANCE_ID}-heading">`,
    `<h2 id="${GLANCE_ID}-heading">Progress charts</h2>`,
    '<p class="glance-note">Every figure is read from the report’s machine-readable evidence block and its own tables. Progress is merged requirements over total requirements; nothing here is estimated.</p>',
    ...figures,
    '</section>',
  ].join('\n');
}

const usd = (amount) => `$${amount.toFixed(2)}`;
const budgetText = (budget) => (Number.isInteger(budget) ? `$${budget}` : usd(budget));
/** `2026-11-01T14:05Z` as `2026-11-01 14:05 UTC`. */
const readAtText = (readAt) => readAt.replace('T', ' ').replace(/Z$/, ' UTC');

/** Over-budget states: the badge text carries the meaning; the bar colour only echoes it. */
const SPEND_WARNINGS = Object.freeze({
  'projected-over': { text: 'Projected over budget', badge: 'open', bar: 'bar-warn' },
  'over-budget': { text: 'Over budget', badge: 'blocked', bar: 'bar-over' },
});

/** The hosting spend part, from the report's hosting-spend block; null when the block is absent. */
function spendPart(spend) {
  if (!spend) return null;
  const provider = escapeHtml(spend.provider);
  const budget = budgetText(spend.budget);
  if (spend.status === 'not-provisioned') {
    return tilePart({
      label: 'Hosting spend',
      value: 'Not yet provisioned',
      hint: `Budget ${budget} a month on ${provider}, monitored`,
    });
  }
  const warning = SPEND_WARNINGS[spend.status] ?? null;
  const projection =
    spend.projected === null
      ? 'too early to project'
      : `on course for about ${usd(spend.projected)}`;
  return tilePart({
    label: 'Hosting spend',
    value: `${usd(spend.spent)} of ${budget}`,
    // A <progress> element clamps at its max, so the bar fills when spend passes the budget.
    bar: meter(
      Math.min(spend.spent, spend.budget),
      spend.budget,
      warning?.bar ?? '',
      `${usd(spend.spent)} of the ${budget} budget`,
    ),
    extra: warning
      ? `<p class="chips"><span class="badge badge-${warning.badge}">${warning.text}</span></p>`
      : '',
    hint: `${provider}, this billing period (${spend.periodStart} to ${spend.periodEnd}); ${projection}; read ${readAtText(spend.readAt)}`,
  });
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The founder decisions part: how many are open and which are needed first. */
function decisionsPart(runway) {
  if (!runway) return null;
  const open = runway.open;
  if (open.length === 0) {
    return tilePart({
      label: 'Founder decisions',
      value: 'None open',
      hint: 'Every register decision is recorded',
    });
  }
  const first = open[0];
  const firstGroup = open.filter(
    (entry) => entry.runway === first.runway && entry.wave === first.wave,
  );
  const ids = firstGroup.map((entry) => chip(entry.id)).join(' ');
  let when;
  if (first.wave === null) when = 'no wave named yet';
  else if (first.wave === runway.current) when = `needed now, for Wave ${first.wave}`;
  else when = `needed by Wave ${first.wave}, ${plural(first.runway, 'requirement')} from now`;
  return tilePart({
    label: 'Founder decisions',
    value: `${open.length} open`,
    hint: `First: ${ids}, ${when}. <a href="#decision-runway">Runway</a>.`,
  });
}

/** One cell per roadmap wave: merged over total, the current wave outlined. */
function renderWaveStrip(progress) {
  if (!progress) return '';
  const cells = progress.waves.map((wave) => {
    const classes = ['wave-cell'];
    if (wave.wave === progress.current) classes.push('wave-current');
    if (wave.total > 0 && wave.done === wave.total) classes.push('wave-delivered');
    return [
      `<li class="${classes.join(' ')}"${wave.wave === progress.current ? ' aria-current="step"' : ''}>`,
      `<span class="wave-name">Wave ${wave.wave}</span>`,
      `<span class="wave-count">${wave.done} / ${wave.total}</span>`,
      meter(wave.done, wave.total, 'bar-wave'),
      `<span class="wave-scope">${escapeHtml(wave.scope)}</span>`,
      '</li>',
    ].join('');
  });
  return [
    '<ol class="wave-strip" aria-label="Merged requirements by wave">',
    ...cells,
    '</ol>',
  ].join('\n');
}

/** How many whole-wave exit criteria the report lists after its exit-gate table, in words. */
const waveEndCount = ({ waveEnd }) =>
  `${waveEnd.checks.length} ${waveEnd.checks.length === 1 ? 'criterion' : 'criteria'}`;

/**
 * The status view at the top of the page: a one-line summary; the live row, holding the live
 * status slot the Worker fills in and, last, the static delivery timeline two cells wide; the
 * headline figures from the claims block and the derived visuals in two combined tiles (progress,
 * exit gate and whole plan; next up, founder decisions and the static hosting spend), Blocked
 * only when something is blocked and, last, the "Now" slot the Worker fills in, three cells wide;
 * then one cell per wave. Apart from the timeline and the hosting spend, everything here also
 * appears, in full, further down the page.
 */
function renderStatus(model) {
  const { claims, visuals, spend } = model;
  const progress = visuals?.progress ?? null;
  const gate = visuals?.gate ?? null;
  const counts = visuals?.board?.counts ?? null;
  // A completed wave whose successor has no ledger yet stays the subject of the status view: its
  // exit gate is the one the report maps, and the next wave has nothing merged to show.
  const completed = visuals?.completed ?? null;
  const wave = completed ? completed.wave : (progress?.current ?? 0);
  const current = progress?.waves.find((entry) => entry.wave === wave) ?? null;
  const waveTotal = claims.waveTotals[wave] ?? 0;
  const waveDone = wave === 0 ? claims.wave0Done : (current?.done ?? 0);
  const implementing = [...claims.inProgress, ...claims.awaitingMerge];
  const nextWave = completed?.next ?? null;

  let next = '';
  if (claims.next) next = `Next: ${chip(claims.next)}. `;
  else if (claims.nextStep) next = `Next: ${escapeHtml(claims.nextStep)}. `;
  else if (nextWave !== null) next = `Next: the Wave ${nextWave} plan (founder approval). `;
  const summary = [
    `<strong>Wave ${wave}${current ? `, ${escapeHtml(current.scope)}` : ''}:</strong> `,
    completed ? 'complete, ' : '',
    `${waveDone} of ${waveTotal} requirements merged`,
    gate ? `, ${gate.met} of ${gate.total} exit criteria met` : '',
    gate?.waveEnd && !completed
      ? ` (plus ${waveEndCount(gate)} checked at the wave’s final reconciliation)`
      : '',
    '. ',
    next,
    claims.blocked.length
      ? `${plural(claims.blocked.length, 'requirement')} blocked.`
      : 'Nothing is blocked.',
  ].join('');

  const gateLink = gate ? `<a href="#wave-${gate.wave}-exit-gate">Gate</a>` : '';
  let gateHint = '';
  if (gate && completed && gate.met === gate.total) {
    gateHint =
      nextWave === null
        ? `All criteria met. ${gateLink}.`
        : nextWave === wave + 1
          ? `All criteria met. Wave ${nextWave} code waits for its approved plan. ${gateLink}.`
          : `All criteria met. Work continues in Wave ${nextWave}. ${gateLink}.`;
  } else if (gate) {
    const waveEnd = gate.waveEnd
      ? ` Another ${waveEndCount(gate)} ${gate.waveEnd.checks.length === 1 ? 'is' : 'are'} checked at the wave’s final reconciliation.`
      : '';
    gateHint = `Criteria met; all must be met before Wave ${gate.wave + 1} begins.${waveEnd} ${gateLink}.`;
  }
  const countsHint = counts
    ? `${counts['IN PROGRESS']} in progress, ${counts['NOT STARTED']} not started, ${counts.BLOCKED} blocked`
    : null;

  // Two combined tiles (owner request of 2026-11-02): the wave, its exit gate and the whole plan
  // in one; what comes next and the founder decisions in the other.
  const tiles = [
    combinedTile(
      'Progress',
      [
        tilePart({
          label: `Wave ${wave} progress`,
          value: `<span class="hero-number">${waveDone}</span> <span class="hero-of">of ${waveTotal} merged</span>`,
          bar: meter(waveDone, waveTotal, 'bar-hero'),
          hint: completed ? 'Complete: every requirement merged' : countsHint,
        }),
        gate
          ? tilePart({
              label: 'Exit gate',
              value: `${gate.met} of ${gate.total}`,
              bar: meter(gate.met, gate.total),
              hint: gateHint,
            })
          : null,
        tilePart({
          label: 'Whole plan',
          value: `${claims.totalDone} of ${claims.catalogTotal}`,
          bar: meter(claims.totalDone, claims.catalogTotal),
          hint: progress
            ? `Requirements merged across all ${progress.waves.length} waves`
            : 'Requirements merged across the catalog',
        }),
      ],
      true,
    ),
    // The hosting spend joins next up and the founder decisions (owner request of 2026-11-08).
    combinedTile('Next up, founder decisions and hosting spend', [
      tilePart({
        label: 'Next up',
        value: claims.next ? chip(claims.next) : 'None',
        hint: [
          claims.lastCompleted ? `Last merged: ${chip(claims.lastCompleted)}` : null,
          implementing.length ? `also in progress: ${implementing.map(chip).join(' ')}` : null,
        ]
          .filter(Boolean)
          .join('; '),
      }),
      decisionsPart(visuals?.runway ?? null),
      spendPart(spend),
    ]),
    // The summary line already says when nothing is blocked; a tile appears only when something is.
    claims.blocked.length
      ? tile({
          label: 'Blocked',
          value: String(claims.blocked.length),
          extra: chips(claims.blocked.map(chip)),
          hint: 'Stopped pending a decision or dependency',
        })
      : null,
  ].filter(Boolean);

  const firstSection = model.sections[0];
  return [
    `<section class="status" id="${STATUS_ID}" aria-labelledby="${STATUS_ID}-heading">`,
    '<div class="status-inner">',
    `<h2 id="${STATUS_ID}-heading">Status</h2>`,
    `<p class="status-summary">${summary}</p>`,
    // The live row: the Worker replaces only the slot; the delivery timeline is static (derived
    // from the report), sits after the slot in the same grid and spans two cells so its trend
    // reads clearly, and shows with or without the Worker (owner request of 2026-11-01). It
    // appears nowhere else.
    '<div class="status-live-row">',
    renderLiveStatusSlot(claims.mainSha),
    ...[visuals?.timeline ? renderDeliveryTimeline(visuals.timeline) : null].filter(Boolean),
    '</div>',
    // The "Now" slot ends the tile row, three cells wide (owner request of 2026-11-02); hidden
    // until the Worker fills it, so the static tiles share the row on their own.
    '<div class="status-tiles">',
    ...tiles,
    renderLiveNowSlot(claims.mainSha),
    '</div>',
    renderWaveStrip(progress),
    // The lanes panel: one row per work stream, straight from the snapshot's "Lanes in flight"
    // table (owner request of 2026-11-16). Absent when the report carries no lanes table.
    // The wave-exits panel: why each open wave has not exited, straight from the snapshot's
    // "Wave exits" table (owner request of 2026-11-16). Absent when the report carries none.
    ...[visuals?.movement ? renderMovement(visuals.movement) : null].filter(Boolean),
    ...[visuals?.ownerItems ? renderOwnerItems(visuals.ownerItems) : null].filter(Boolean),
    ...[visuals?.waveExits ? renderWaveExits(visuals.waveExits) : null].filter(Boolean),
    ...[visuals?.lanes ? renderLanes(visuals.lanes) : null].filter(Boolean),
    '<p class="status-links">Details below: ' +
      [
        `<a href="#${LIVE_ID}">Live activity</a>`,
        `<a href="#${GLANCE_ID}">Progress charts</a>`,
        firstSection ? `<a href="#${firstSection.id}">Full report</a>` : null,
        `<a href="#${ABOUT_ID}">About this report</a>`,
      ]
        .filter(Boolean)
        .join(' · ') +
      '</p>',
    '</div>',
    '</section>',
  ].join('\n');
}

function identityText(model, label) {
  return model.identity.find((row) => row.label.toLowerCase() === label)?.text ?? '';
}

function renderMasthead(model) {
  const updated = identityText(model, 'last updated');
  const sha = model.claims.mainSha;
  return [
    '<header class="masthead">',
    '<div class="masthead-inner">',
    '<p class="brand">Fixora</p>',
    `<h1>${renderInline(model.title, 1)}</h1>`,
    `<p class="masthead-meta">Updated ${escapeHtml(updated)} · describes <code>main</code> at ${externalLink(commitUrl(sha), `<code>${escapeHtml(sha.slice(0, 7))}</code>`)} · <a href="#${ABOUT_ID}">About this report</a></p>`,
    '</div>',
    '</header>',
  ].join('\n');
}

/** The report identity, the derived-view notice and the preamble, at the bottom of the page. */
function renderAbout(model) {
  const identity = model.identity
    .map((row) => {
      const value =
        row.label.toLowerCase() === 'as of main commit' ? linkCommitSpans(row.html) : row.html;
      return `<div><dt>${escapeHtml(row.label)}</dt><dd>${value}</dd></div>`;
    })
    .join('\n');
  return [
    `<section class="report-section about" id="${ABOUT_ID}" aria-labelledby="${ABOUT_ID}-heading">`,
    `<h2 id="${ABOUT_ID}-heading">About this report</h2>`,
    `<p class="masthead-note">Private co-founder view generated from <code>${escapeHtml(REPORT_PATH)}</code> on <code>main</code>. The Markdown report is the authoritative record; this page is regenerated from it and is never edited by hand.</p>`,
    '<dl class="identity">',
    identity,
    '</dl>',
    renderPreamble(model),
    '<p class="back-to-top"><a href="#top">Back to top</a></p>',
    '</section>',
  ]
    .filter(Boolean)
    .join('\n');
}

function sectionLabel(section) {
  if (section.kind === 'numbered') return section.label;
  if (section.kind === 'appendix') return `Appendix ${section.label}`;
  return null;
}

function renderNav(model) {
  const items = [
    `<li><a href="#${STATUS_ID}">Status</a></li>`,
    `<li><a href="#${LIVE_ID}">Live activity</a></li>`,
    `<li><a href="#${GLANCE_ID}">Progress charts</a></li>`,
    ...model.sections.map((section) => {
      const label = sectionLabel(section);
      const number = label ? `<span class="toc-number">${escapeHtml(label)}</span> ` : '';
      return `<li><a href="#${section.id}">${number}${renderInline(section.title, section.line)}</a></li>`;
    }),
    `<li><a href="#${ABOUT_ID}">About this report</a></li>`,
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
    '<main id="main">',
    renderStatus(model),
    '<div class="layout">',
    renderNav(model),
    '<div class="content">',
    renderLiveSlot(model.claims.mainSha),
    renderGlance(model),
    ...model.sections.map((section) => renderSection(section)),
    renderAbout(model),
    '</div>',
    '</div>',
    '</main>',
    renderFooter(),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
