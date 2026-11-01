/**
 * The live slots: the pieces of the page the build and the Worker share (governance tooling, see
 * README.md).
 *
 * The build emits three static placeholder sections, each carrying the report's evidence commit
 * as a data attribute: the compact live status inside the status view at the top of the page, the
 * "Now" tile under the status view's wave row, and the live activity details further down. The
 * deployed Worker locates each by its opening tag and replaces it with the rendered fragment; when
 * the Worker is absent or declines, the placeholders stay and the page is complete without them.
 * The "Now" placeholder is hidden, so an unfilled slot shows nothing. Pure: no clock, no network,
 * no environment.
 */

export const LIVE_ID = 'live-activity';
export const STATUS_LIVE_ID = 'live-status';
export const NOW_LIVE_ID = 'live-now';
const slotOpen = (id) => `<section class="live" id="${id}"`;
export const LIVE_SLOT_OPEN = slotOpen(LIVE_ID);
const SLOT_CLOSE = '</section>';
const EVIDENCE_SHA = /^[0-9a-f]{40}$/;

export const LIVE_PLACEHOLDER_NOTE =
  'Live GitHub activity appears here when this page is served by the progress-site deployment. This copy was served without it. The report below is the authoritative record and nothing in it depends on this section.';

export const STATUS_PLACEHOLDER_NOTE =
  'Live status (what is waiting on you, momentum, CI on main and report freshness) appears here when this page is served by the progress-site deployment.';

/**
 * Opening tag shared by a placeholder and its live fragment, so anchors keep working. `hidden`
 * adds the attribute after the evidence commit, so the tag is still located by its prefix.
 */
export function liveSectionOpenTag(evidenceSha, id = LIVE_ID, { hidden = false } = {}) {
  if (!EVIDENCE_SHA.test(evidenceSha)) {
    throw new TypeError('evidence SHA must be 40 lowercase hexadecimal characters');
  }
  return `${slotOpen(id)} aria-labelledby="${id}-heading" data-evidence-sha="${evidenceSha}"${hidden ? ' hidden' : ''}>`;
}

/** The visually hidden heading that names the "Now" slot. */
export const NOW_HEADING = `<h3 class="visually-hidden" id="${NOW_LIVE_ID}-heading">Now, live from GitHub</h3>`;

/** The static live-activity placeholder the build writes into index.html. Deterministic. */
export function renderLiveSlot(evidenceSha) {
  return [
    liveSectionOpenTag(evidenceSha),
    `<h2 id="${LIVE_ID}-heading">Live activity</h2>`,
    `<p class="live-note">${LIVE_PLACEHOLDER_NOTE}</p>`,
    SLOT_CLOSE,
  ].join('\n');
}

/** The static live-status placeholder inside the status view. Deterministic. */
export function renderLiveStatusSlot(evidenceSha) {
  return [
    liveSectionOpenTag(evidenceSha, STATUS_LIVE_ID),
    `<h3 class="visually-hidden" id="${STATUS_LIVE_ID}-heading">Live status</h3>`,
    `<p class="live-note">${STATUS_PLACEHOLDER_NOTE}</p>`,
    SLOT_CLOSE,
  ].join('\n');
}

/**
 * The static "Now" placeholder under the status view's wave row: hidden, so the page shows
 * nothing there until the Worker fills it. Deterministic.
 */
export function renderLiveNowSlot(evidenceSha) {
  return [
    liveSectionOpenTag(evidenceSha, NOW_LIVE_ID, { hidden: true }),
    NOW_HEADING,
    SLOT_CLOSE,
  ].join('\n');
}

/**
 * Finds a placeholder in a built page. Returns `{ start, end, evidenceSha }` or null when the
 * slot is absent, appears more than once, lacks a well-formed evidence SHA or is not closed.
 */
export function locateLiveSlot(html, id = LIVE_ID) {
  if (typeof html !== 'string') return null;
  const open = slotOpen(id);
  const start = html.indexOf(open);
  if (start < 0 || html.indexOf(open, start + 1) >= 0) return null;
  const tagEnd = html.indexOf('>', start);
  if (tagEnd < 0) return null;
  const match = /\sdata-evidence-sha="([0-9a-f]{40})"/.exec(html.slice(start, tagEnd + 1));
  if (!match) return null;
  const close = html.indexOf(SLOT_CLOSE, tagEnd);
  if (close < 0) return null;
  return { start, end: close + SLOT_CLOSE.length, evidenceSha: match[1] };
}

export function replaceLiveSlot(html, slot, fragment) {
  return html.slice(0, slot.start) + fragment + html.slice(slot.end);
}
