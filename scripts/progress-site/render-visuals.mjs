/**
 * Rendering of the derived visuals and of repository links (governance tooling, see README.md).
 *
 * The sequence board is an ordered list of the current wave's requirements with their status
 * badges; the delivery timeline is a status-view tile holding a compact inline SVG step sparkline
 * of cumulative merges with a hidden list as its text alternative. Both are script-free, carry
 * their meaning in text (never in colour alone) and use classes only, so the page's Content
 * Security Policy is unchanged. Every
 * link is built from validated parts and points into the Fixora repository; nothing else.
 */
import { STATUSES, dayOf } from './derive.mjs';
import { escapeHtml, renderInline } from './markdown.mjs';
import { commitUrl, isRepositoryUrl, pullRequestUrl, requirementDocUrl } from './repository.mjs';

export const STATUS_CLASSES = Object.freeze({
  DONE: 'done',
  'IN PROGRESS': 'in-progress',
  'NOT STARTED': 'not-started',
  BLOCKED: 'blocked',
  OPEN: 'open',
});

export const TIMELINE_ID = 'delivery-timeline';
/** The sparkline's view box; the SVG scales to the tile's width and keeps this aspect ratio. */
const VIEW = Object.freeze({ width: 400, height: 72 });
/** Room for the end point (radius 3) and the stroke, so nothing is clipped at the edges. */
const PAD = Object.freeze({ top: 5, right: 5, bottom: 2, left: 2 });

/** The one way a repository link is written; anything outside the repository is a bug. */
export function externalLink(href, inner, className = '') {
  if (!isRepositoryUrl(href)) throw new TypeError('link outside the repository');
  const classes = className ? ` class="${className}"` : '';
  return `<a href="${escapeHtml(href)}" rel="noopener"${classes}>${inner}</a>`;
}

const CODE_SPAN_SPLIT = /(<code>[\s\S]*?<\/code>)/;
const PULL_REQUEST_MENTION = /\bpull requests? #(\d+)(?: to #(\d+))?/g;

/**
 * Links `pull request #N` (and both ends of `pull requests #A to #B`) in rendered inline HTML,
 * leaving code spans alone. The matched text holds no escapable character, so linking after
 * escaping cannot double-escape anything; a number no link can be built from stays plain text.
 */
export function linkPullRequests(html) {
  return String(html)
    .split(CODE_SPAN_SPLIT)
    .map((segment, index) => {
      if (index % 2 === 1) return segment;
      return segment.replace(PULL_REQUEST_MENTION, (match, first, second) => {
        try {
          if (second) {
            return `${match.slice(0, match.indexOf('#'))}${externalLink(pullRequestUrl(first), `#${first}`)} to ${externalLink(pullRequestUrl(second), `#${second}`)}`;
          }
          return externalLink(pullRequestUrl(first), match);
        } catch {
          return match;
        }
      });
    })
    .join('');
}

/** Wraps every 40-character commit SHA code span in rendered inline HTML with its commit link. */
export function linkCommitSpans(html) {
  return String(html).replace(/<code>([0-9a-f]{40})<\/code>/g, (match, sha) =>
    externalLink(commitUrl(sha), `<code>${sha}</code>`),
  );
}

function boardItem(board, item, claims) {
  const statusClass = STATUS_CLASSES[item.status];
  const isNext = claims.next === item.id;
  const classes = ['board-item', `board-${statusClass}`, isNext ? 'board-next' : null].filter(
    Boolean,
  );
  const flags = [
    isNext ? '<span class="board-flag board-flag-next">Next</span>' : null,
    claims.awaitingMerge.includes(item.id)
      ? '<span class="board-flag">awaiting merge</span>'
      : null,
  ].filter(Boolean);
  const label = `<span class="board-seq">${escapeHtml(item.seq)}</span> <code class="req">${escapeHtml(item.id)}</code>`;
  const link = externalLink(requirementDocUrl(board.wave, item.id), label, 'board-id');
  const title = item.title ? ` title="${escapeHtml(item.title)}"` : '';
  const hidden = item.title
    ? `<span class="visually-hidden">, ${escapeHtml(item.title)}</span>`
    : '';
  return `<li class="${classes.join(' ')}"${isNext ? ' aria-current="step"' : ''}${title}>${link} <span class="badge badge-${statusClass}">${escapeHtml(item.status)}</span>${flags.length ? ` ${flags.join(' ')}` : ''}${hidden}</li>`;
}

/** The current wave's requirements in execution order, with status, the next one flagged. */
export function renderSequenceBoard(board, claims) {
  const id = `wave-${board.wave}-board`;
  const counts = STATUSES.filter((status) => board.counts[status] > 0)
    .map((status) => `${board.counts[status]} ${status}`)
    .join(', ');
  const next =
    claims.next && board.items.some((item) => item.id === claims.next)
      ? ` Next in sequence: ${escapeHtml(claims.next)}.`
      : '';
  return [
    `<figure class="board-figure" id="${id}" aria-labelledby="${id}-heading">`,
    `<h3 id="${id}-heading">Wave ${board.wave} execution sequence</h3>`,
    '<ol class="board">',
    ...board.items.map((item) => boardItem(board, item, claims)),
    '</ol>',
    `<figcaption>${board.total} requirements in execution order, from the sequence table of the Current Wave Detail section: ${counts}.${next}</figcaption>`,
    '</figure>',
  ].join('\n');
}

/** One decimal place: enough for a sparkline drawn into a 400-unit view box. */
const coord = (value) => Math.round(value * 10) / 10;

/**
 * Cumulative merges over time as a step sparkline, rendered at the end of the status view's live
 * row and two cells wide so the trend reads clearly: the count as the tile value, the chart, and
 * the first and last dates as the hint. Text stays in HTML, so it never scales with the view
 * box; every number comes from the derived timeline. The vertical scale tops out at the merged
 * count, so the line always ends at the top of the chart; the tile value gives the plan total.
 */
export function renderDeliveryTimeline(timeline) {
  const id = TIMELINE_ID;
  const width = VIEW.width - PAD.left - PAD.right;
  const height = VIEW.height - PAD.top - PAD.bottom;
  const peak = Math.max(1, timeline.final);
  const span = Math.max(1, timeline.spanDays);
  const startDay = dayOf(timeline.start);
  const x = (date) => coord(PAD.left + ((dayOf(date) - startDay) * width) / span);
  const y = (count) => coord(PAD.top + height - (count * height) / peak);
  const baseline = y(0);
  const left = PAD.left;
  const right = PAD.left + width;
  const endX = x(timeline.end);
  const finalY = y(timeline.final);

  let path = `M${x(timeline.start)} ${baseline}`;
  timeline.steps.forEach((step, index) => {
    const until = timeline.steps[index + 1]?.date ?? timeline.end;
    path += ` V${y(step.cumulative)} H${x(until)}`;
  });
  if (timeline.steps.length === 0) path += ` H${endX}`;

  const hits = timeline.steps.map((step, index) => {
    const until = timeline.steps[index + 1]?.date ?? timeline.end;
    const from = x(step.date);
    const hitWidth = Math.max(1, coord(x(until) - from));
    const summary = `${step.date}: ${step.merged} merged (${step.ids.join(', ')}); ${step.cumulative} of ${timeline.total}`;
    return `<rect class="timeline-hit" x="${from}" y="${PAD.top}" width="${hitWidth}" height="${height}"><title>${escapeHtml(summary)}</title></rect>`;
  });
  const steps = timeline.steps.map(
    (step) =>
      `<li>${escapeHtml(step.date)}: ${step.merged} merged (${step.ids.map(escapeHtml).join(', ')}); ${step.cumulative} of ${timeline.total}</li>`,
  );
  const dates =
    timeline.start === timeline.end
      ? escapeHtml(timeline.end)
      : `${escapeHtml(timeline.start)} to ${escapeHtml(timeline.end)}`;

  return [
    `<figure class="tile timeline-figure" id="${id}" aria-labelledby="${id}-heading">`,
    `<p class="tile-label" id="${id}-heading">Delivery timeline</p>`,
    `<p class="tile-value">${timeline.final} of ${timeline.total}</p>`,
    `<svg class="timeline" viewBox="0 0 ${VIEW.width} ${VIEW.height}" role="img" aria-labelledby="${id}-title ${id}-desc">`,
    `<title id="${id}-title">Cumulative requirements merged across the whole plan, ${dates}</title>`,
    `<desc id="${id}-desc">Step chart rising from 0 to ${timeline.final} of ${timeline.total} across ${timeline.steps.length} merge dates; the full list follows the chart.</desc>`,
    `<line class="timeline-axis" x1="${left}" x2="${right}" y1="${baseline}" y2="${baseline}"></line>`,
    `<path class="timeline-area" d="${path} V${baseline} Z"></path>`,
    `<path class="timeline-line" d="${path}"></path>`,
    `<circle class="timeline-point" cx="${endX}" cy="${finalY}" r="3"></circle>`,
    ...hits,
    '</svg>',
    `<ol class="visually-hidden timeline-steps">`,
    ...steps,
    '</ol>',
    `<figcaption class="tile-hint">Whole plan, all waves: ${dates}</figcaption>`,
    '</figure>',
  ].join('\n');
}

export const GATE_ID_PREFIX = 'exit-gate';
export const RUNWAY_ID = 'decision-runway';

const requirementChip = (wave, id) =>
  externalLink(requirementDocUrl(wave, id), `<code class="req">${escapeHtml(id)}</code>`);

/** The current wave's exit criteria with how many of their requirements are merged. */
export function renderExitGate(gate) {
  const id = `wave-${gate.wave}-${GATE_ID_PREFIX}`;
  const items = gate.criteria.map((entry) => {
    const state = entry.met
      ? '<span class="gate-state gate-state-met">met</span>'
      : `<span class="gate-state">${entry.done} of ${entry.total} merged</span>`;
    const pending = entry.met
      ? ''
      : `<span class="gate-pending">Still to merge: ${entry.pending.map((req) => requirementChip(gate.wave, req)).join(' ')}</span>`;
    return `<li class="gate-item${entry.met ? ' gate-met' : ''}"><span class="gate-criterion">${escapeHtml(entry.criterion)}</span> ${state}${pending ? ` ${pending}` : ''}</li>`;
  });
  // Criteria of the whole wave, listed after the exit-gate table: shown apart and never counted.
  const waveEnd = gate.waveEnd
    ? [
        `<p class="gate-wave-end-lead">${escapeHtml(gate.waveEnd.lead)}</p>`,
        '<ul class="gate-wave-end">',
        ...gate.waveEnd.checks.map((criterion) => `<li>${escapeHtml(criterion)}</li>`),
        '</ul>',
      ]
    : [];
  return [
    `<figure class="gate-figure" id="${id}" aria-labelledby="${id}-heading">`,
    `<h3 id="${id}-heading">Wave ${gate.wave} exit gate: ${gate.met} of ${gate.total} criteria met</h3>`,
    '<ol class="gate">',
    ...items,
    '</ol>',
    ...waveEnd,
    `<figcaption>Criteria from the Wave ${gate.wave} execution sequence; each is met when every requirement the exit-gate table of the Current Wave Detail section maps to it is DONE.</figcaption>`,
    '</figure>',
  ].join('\n');
}

function runwayText(entry) {
  if (entry.runway === null)
    return `needed ${escapeHtml(entry.earliest || 'later')}; no engineering wave named`;
  if (entry.runway === 0)
    return `<strong>needed now</strong>: Wave ${entry.wave} is the current wave`;
  return `needed by Wave ${entry.wave}, <strong>${entry.runway} requirement${entry.runway === 1 ? '' : 's'}</strong> from now`;
}

/** Open founder decisions, nearest first, with the number of requirements left before each is needed. */
export function renderDecisionRunway(runway) {
  const nearest = runway.open.find((entry) => entry.runway !== null);
  const summary = runway.open.length
    ? `${runway.open.length} open founder decision${runway.open.length === 1 ? '' : 's'}.${nearest ? ` The nearest, ${escapeHtml(nearest.id)}, is ${nearest.runway === 0 ? 'needed now' : `needed in ${nearest.runway} requirement${nearest.runway === 1 ? '' : 's'}`}.` : ''}`
    : 'No founder decision is open.';
  const items = runway.open.map(
    (entry) =>
      `<li class="runway-item${entry.runway === 0 ? ' runway-now' : ''}"><code>${escapeHtml(entry.id)}</code> <span class="runway-decision">${escapeHtml(entry.decision)}</span> <span class="runway-when">${runwayText(entry)}</span></li>`,
  );
  const closed = runway.closed.length
    ? `<p class="runway-closed">Not open: ${runway.closed.map((entry) => `${escapeHtml(entry.id)} (${escapeHtml(entry.status)})`).join(', ')}.</p>`
    : '';
  return [
    `<figure class="runway-figure" id="${RUNWAY_ID}" aria-labelledby="${RUNWAY_ID}-heading">`,
    `<h3 id="${RUNWAY_ID}-heading">Founder decision runway</h3>`,
    `<p class="runway-summary">${summary}</p>`,
    items.length ? `<ol class="runway">\n${items.join('\n')}\n</ol>` : '',
    closed,
    '<figcaption>From the Founder Decisions Required table (earliest wave affected) and the roadmap’s merged counts per wave: the runway is the number of requirements still to merge before that wave begins.</figcaption>',
    '</figure>',
  ]
    .filter(Boolean)
    .join('\n');
}

export const DELIVERY_ID = 'feature-delivery';

/**
 * What each wave delivers to the business, from the roadmap table, with merged over total and
 * "delivered" only when every requirement of the wave is merged.
 */
export function renderFeatureDelivery(progress) {
  const isDelivered = (entry) => entry.total > 0 && entry.remaining === 0;
  const delivered = progress.waves.filter(isDelivered);
  const items = progress.waves.map((entry) => {
    const state = isDelivered(entry)
      ? '<span class="delivery-state delivery-state-done">delivered</span>'
      : `<span class="delivery-state">${entry.done} of ${entry.total} merged</span>`;
    const current = entry.wave === progress.current;
    const classes = [
      'delivery-item',
      current ? 'delivery-current' : null,
      isDelivered(entry) ? 'delivery-done' : null,
    ].filter(Boolean);
    return [
      `<li class="${classes.join(' ')}"${current ? ' aria-current="step"' : ''}>`,
      `<p class="delivery-head"><span class="delivery-wave">Wave ${entry.wave}</span> <span class="delivery-scope">${escapeHtml(entry.scope)}</span> ${state}</p>`,
      `<progress class="bar" value="${entry.done}" max="${Math.max(1, entry.total)}" aria-label="${entry.done} of ${entry.total}"></progress>`,
      entry.outcome ? `<p class="delivery-outcome">${escapeHtml(entry.outcome)}</p>` : '',
      '</li>',
    ]
      .filter(Boolean)
      .join('\n');
  });
  const current = progress.current === null ? '' : ` Current wave: ${progress.current}.`;
  return [
    `<figure class="delivery-figure" id="${DELIVERY_ID}" aria-labelledby="${DELIVERY_ID}-heading">`,
    `<h3 id="${DELIVERY_ID}-heading">What each wave delivers</h3>`,
    `<p class="delivery-summary">${delivered.length} of ${progress.waves.length} waves delivered.${current}</p>`,
    '<ol class="delivery">',
    ...items,
    '</ol>',
    '<figcaption>From the Full Development Roadmap table: scope, merged over total requirements, and what the business gets. A wave counts as delivered only when every one of its requirements is merged; nothing here is estimated.</figcaption>',
    '</figure>',
  ].join('\n');
}

export const LANES_PANEL_ID = 'lanes-panel';

/**
 * The lanes panel of the status view: one row per work stream from the snapshot's "Lanes in
 * flight" table, each with its stage as of this copy of the report and where it lives. Static
 * and script-free like the other visuals; inline code renders as code and pull-request mentions
 * become repository links, nothing else. Empty when the report has no lanes table.
 */
export function renderLanes(lanes) {
  if (!lanes || lanes.lanes.length === 0) return '';
  const cell = (text, line) => linkPullRequests(renderInline(text, line));
  const rows = lanes.lanes.map((lane) =>
    [
      '<li class="lane">',
      `<span class="lane-name">${cell(lane.lane, lane.line)}</span>`,
      `<span class="lane-stage">${cell(lane.stage, lane.line)}</span>`,
      `<span class="lane-where">${cell(lane.where, lane.line)}</span>`,
      '</li>',
    ].join(''),
  );
  return [
    `<div class="lanes" id="${LANES_PANEL_ID}" role="group" aria-labelledby="${LANES_PANEL_ID}-heading">`,
    `<p class="lanes-heading" id="${LANES_PANEL_ID}-heading">Lanes in flight</p>`,
    '<ol class="lanes-list">',
    ...rows,
    '</ol>',
    '</div>',
  ].join('\n');
}

export const WAVE_EXITS_PANEL_ID = 'wave-exits-panel';

/**
 * The wave-exits panel of the status view: one row per open wave from the snapshot's "Wave
 * exits" table — the exit-proof requirement, what remains of it, and what it waits on. Same
 * rendering rules as the lanes panel: static, script-free, inline code as code, pull-request
 * mentions as repository links, nothing else. Empty when the report has no wave-exits table.
 */
export function renderWaveExits(waveExits) {
  if (!waveExits || waveExits.exits.length === 0) return '';
  const cell = (text, line) => linkPullRequests(renderInline(text, line));
  const rows = waveExits.exits.map((exit) =>
    [
      '<li class="lane">',
      `<span class="lane-name">${cell(exit.wave, exit.line)} · ${cell(exit.proof, exit.line)}</span>`,
      `<span class="lane-stage">${cell(exit.remains, exit.line)}</span>`,
      `<span class="lane-where">${cell(exit.waitingOn, exit.line)}</span>`,
      '</li>',
    ].join(''),
  );
  return [
    `<div class="lanes" id="${WAVE_EXITS_PANEL_ID}" role="group" aria-labelledby="${WAVE_EXITS_PANEL_ID}-heading">`,
    `<p class="lanes-heading" id="${WAVE_EXITS_PANEL_ID}-heading">Wave exits</p>`,
    '<ol class="lanes-list">',
    ...rows,
    '</ol>',
    '</div>',
  ].join('\n');
}

export const MOVEMENT_PANEL_ID = 'movement-panel';

/** What moved in the last seven days, the weekly pace and a labelled straight-line forecast. */
export function renderMovement(movement) {
  if (!movement) return '';
  const { latest, weeks, remaining, forecast } = movement;
  const ids = latest.ids.map((id) => `<code class="req">${escapeHtml(id)}</code>`).join(' ');
  const pace = weeks.map((week) => `${week.count}`).join(', ');
  const outlook =
    remaining === 0
      ? 'Every requirement of the catalog is merged.'
      : forecast
        ? `${remaining} requirements remain. At the slowest to fastest of the last ${weeks.length} weeks (${forecast.slowest} to ${forecast.fastest} a week) they finish between ${escapeHtml(forecast.earliest)} and ${escapeHtml(forecast.latest)}. A straight-line estimate from merged counts only: it ignores scope changes, gates and owner items, and is not a commitment.`
        : `${remaining} requirements remain; nothing merged in the last ${weeks.length} weeks, so no estimate is given.`;
  return [
    `<div class="lanes" id="${MOVEMENT_PANEL_ID}" role="group" aria-labelledby="${MOVEMENT_PANEL_ID}-heading">`,
    `<p class="lanes-heading" id="${MOVEMENT_PANEL_ID}-heading">What moved, and how fast</p>`,
    '<ol class="lanes-list">',
    `<li class="lane"><span class="lane-name">Last 7 days (${escapeHtml(latest.from)} to ${escapeHtml(latest.to)})</span><span class="lane-stage">${latest.count} merged${latest.count ? `: ${ids}` : ''}</span><span class="lane-where"></span></li>`,
    `<li class="lane"><span class="lane-name">Weekly pace, oldest to newest</span><span class="lane-stage">${escapeHtml(pace)} merged</span><span class="lane-where"></span></li>`,
    `<li class="lane"><span class="lane-name">Outlook</span><span class="lane-stage">${outlook}</span><span class="lane-where"></span></li>`,
    '</ol>',
    '</div>',
  ].join('\n');
}

export const OWNER_ITEMS_PANEL_ID = 'owner-items-panel';

/** The open items by owner: one row each, the people who must act first (Owner, Counsel, Build). */
export function renderOwnerItems(ownerItems) {
  if (!ownerItems || ownerItems.items.length === 0) return '';
  const cell = (text, line) => linkPullRequests(renderInline(text, line));
  const order = ['Owner', 'Counsel', 'Build'];
  const items = [...ownerItems.items].sort(
    (a, b) => order.indexOf(a.owner) - order.indexOf(b.owner) || a.since.localeCompare(b.since),
  );
  const summary = order
    .filter((name) => ownerItems.counts[name] > 0)
    .map((name) => `${ownerItems.counts[name]} ${name}`)
    .join(' · ');
  const rows = items.map((entry) =>
    [
      '<li class="lane">',
      `<span class="lane-name">${escapeHtml(entry.owner)} · ${cell(entry.item, entry.line)}</span>`,
      `<span class="lane-stage">Holds up: ${cell(entry.blocks, entry.line)}</span>`,
      `<span class="lane-where">Since ${escapeHtml(entry.since)} · needed ${cell(entry.neededBy, entry.line)}</span>`,
      '</li>',
    ].join(''),
  );
  return [
    `<div class="lanes" id="${OWNER_ITEMS_PANEL_ID}" role="group" aria-labelledby="${OWNER_ITEMS_PANEL_ID}-heading">`,
    `<p class="lanes-heading" id="${OWNER_ITEMS_PANEL_ID}-heading">Open items by owner (${escapeHtml(summary)})</p>`,
    '<ol class="lanes-list">',
    ...rows,
    '</ol>',
    '</div>',
  ].join('\n');
}
