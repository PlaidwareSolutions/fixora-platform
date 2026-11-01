/**
 * Rendering of the derived visuals and of repository links (governance tooling, see README.md).
 *
 * The sequence board is an ordered list of the current wave's requirements with their status
 * badges; the delivery timeline is a status-view tile holding an inline SVG step chart of
 * cumulative merges with a hidden list as its text alternative. Both are script-free, carry their meaning in text (never in
 * colour alone) and use classes only, so the page's Content Security Policy is unchanged. Every
 * link is built from validated parts and points into the Fixora repository; nothing else.
 */
import { STATUSES, dayOf } from './derive.mjs';
import { escapeHtml } from './markdown.mjs';
import { commitUrl, isRepositoryUrl, pullRequestUrl, requirementDocUrl } from './repository.mjs';

export const STATUS_CLASSES = Object.freeze({
  DONE: 'done',
  'IN PROGRESS': 'in-progress',
  'NOT STARTED': 'not-started',
  BLOCKED: 'blocked',
  OPEN: 'open',
});

export const TIMELINE_ID = 'delivery-timeline';
const VIEW = Object.freeze({ width: 480, height: 240 });
const PAD = Object.freeze({ top: 16, right: 72, bottom: 40, left: 36 });
/** Below this many pixels between the first and the last date, one combined date label is used. */
const SEPARATE_DATE_LABELS_FROM = 150;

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

function yTicks(total) {
  const step = total <= 10 ? 2 : total <= 60 ? 10 : 25;
  const ticks = [];
  for (let value = 0; value < total - step / 2; value += step) ticks.push(value);
  ticks.push(total);
  return ticks;
}

/**
 * Cumulative merges over time as a step chart, rendered as the last tile of the status view's
 * tiles row; every number comes from the derived timeline.
 */
export function renderDeliveryTimeline(timeline) {
  const id = TIMELINE_ID;
  const width = VIEW.width - PAD.left - PAD.right;
  const height = VIEW.height - PAD.top - PAD.bottom;
  const total = Math.max(1, timeline.total);
  const span = Math.max(1, timeline.spanDays);
  const startDay = dayOf(timeline.start);
  const x = (date) => PAD.left + Math.round(((dayOf(date) - startDay) * width) / span);
  const y = (count) => PAD.top + Math.round(height - (count * height) / total);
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

  const grid = yTicks(total)
    .filter((value) => value > 0)
    .map(
      (value) =>
        `<line class="timeline-grid" x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}"></line>`,
    );
  const yLabels = yTicks(total).map(
    (value) =>
      `<text class="timeline-label" x="${left - 6}" y="${y(value) + 4}" text-anchor="end">${value}</text>`,
  );
  const labelY = PAD.top + height + 18;
  const xLabels =
    endX - x(timeline.start) >= SEPARATE_DATE_LABELS_FROM
      ? [
          `<text class="timeline-label" x="${x(timeline.start)}" y="${labelY}" text-anchor="start">${escapeHtml(timeline.start)}</text>`,
          `<text class="timeline-label" x="${endX}" y="${labelY}" text-anchor="end">${escapeHtml(timeline.end)}</text>`,
        ]
      : [
          `<text class="timeline-label" x="${Math.round((x(timeline.start) + endX) / 2)}" y="${labelY}" text-anchor="middle">${timeline.start === timeline.end ? escapeHtml(timeline.end) : `${escapeHtml(timeline.start)} to ${escapeHtml(timeline.end)}`}</text>`,
        ];
  const hits = timeline.steps.map((step, index) => {
    const until = timeline.steps[index + 1]?.date ?? timeline.end;
    const from = x(step.date);
    const hitWidth = Math.max(1, x(until) - from);
    const summary = `${step.date}: ${step.merged} merged (${step.ids.join(', ')}); ${step.cumulative} of ${timeline.total}`;
    return `<rect class="timeline-hit" x="${from}" y="${PAD.top}" width="${hitWidth}" height="${height}"><title>${escapeHtml(summary)}</title></rect>`;
  });
  const steps = timeline.steps.map(
    (step) =>
      `<li>${escapeHtml(step.date)}: ${step.merged} merged (${step.ids.map(escapeHtml).join(', ')}); ${step.cumulative} of ${timeline.total}</li>`,
  );

  return [
    `<figure class="tile timeline-figure" id="${id}" aria-labelledby="${id}-heading">`,
    `<p class="tile-label" id="${id}-heading">Delivery timeline</p>`,
    `<svg class="timeline" viewBox="0 0 ${VIEW.width} ${VIEW.height}" role="img" aria-labelledby="${id}-title ${id}-desc">`,
    `<title id="${id}-title">Cumulative Wave ${timeline.wave} requirements merged, ${escapeHtml(timeline.start)} to ${escapeHtml(timeline.end)}</title>`,
    `<desc id="${id}-desc">Step chart rising from 0 to ${timeline.final} of ${timeline.total} across ${timeline.steps.length} merge dates; the full list follows the chart.</desc>`,
    ...grid,
    `<line class="timeline-axis" x1="${left}" x2="${right}" y1="${baseline}" y2="${baseline}"></line>`,
    `<line class="timeline-axis" x1="${left}" x2="${left}" y1="${y(total)}" y2="${baseline}"></line>`,
    `<path class="timeline-area" d="${path} V${baseline} Z"></path>`,
    `<path class="timeline-line" d="${path}"></path>`,
    `<circle class="timeline-point" cx="${endX}" cy="${finalY}" r="4.5"></circle>`,
    `<text class="timeline-label timeline-label-final" x="${endX + 10}" y="${finalY + 4}" text-anchor="start">${timeline.final} of ${timeline.total}</text>`,
    ...yLabels,
    ...xLabels,
    ...hits,
    '</svg>',
    `<ol class="visually-hidden timeline-steps">`,
    ...steps,
    '</ol>',
    `<figcaption>Wave ${timeline.wave}: ${timeline.final} of ${timeline.total} merged by ${escapeHtml(timeline.end)}, from the Evidence column of the Current Wave Detail ledger (the merge date of each DONE requirement’s pull request).</figcaption>`,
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
  return [
    `<figure class="gate-figure" id="${id}" aria-labelledby="${id}-heading">`,
    `<h3 id="${id}-heading">Wave ${gate.wave} exit gate: ${gate.met} of ${gate.total} criteria met</h3>`,
    '<ol class="gate">',
    ...items,
    '</ol>',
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
