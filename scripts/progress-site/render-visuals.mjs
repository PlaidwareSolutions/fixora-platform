/**
 * Rendering of the derived visuals and of repository links (governance tooling, see README.md).
 *
 * The sequence board is an ordered list of the current wave's requirements with their status
 * badges; the delivery timeline is an inline SVG step chart of cumulative merges with a hidden
 * list as its text alternative. Both are script-free, carry their meaning in text (never in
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

/** Cumulative merges over time as a step chart; every number comes from the derived timeline. */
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
    `<figure class="timeline-figure" id="${id}" aria-labelledby="${id}-heading">`,
    `<h3 id="${id}-heading">Wave ${timeline.wave} delivery timeline</h3>`,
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
    `<figcaption>${timeline.final} of ${timeline.total} merged by ${escapeHtml(timeline.end)}, from the Evidence column of the Recent and Upcoming Requirements section (the merge date of each DONE requirement’s pull request).</figcaption>`,
    '</figure>',
  ].join('\n');
}
