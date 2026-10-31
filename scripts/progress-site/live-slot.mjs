/**
 * The live-activity slot: the one piece of the page the build and the Worker share (governance
 * tooling, see README.md).
 *
 * The build emits a static placeholder section carrying the report's evidence commit as a data
 * attribute. The deployed Worker locates that section by its opening tag and replaces it with
 * the rendered live section; when the Worker is absent or declines, the placeholder stays and
 * the page is complete without it. Pure: no clock, no network, no environment.
 */

export const LIVE_ID = 'live-activity';
export const LIVE_SLOT_OPEN = `<section class="live" id="${LIVE_ID}"`;
const SLOT_CLOSE = '</section>';
const EVIDENCE_SHA = /^[0-9a-f]{40}$/;

export const LIVE_PLACEHOLDER_NOTE =
  'Live GitHub activity appears here when this page is served by the progress-site deployment. This copy was served without it. The report below is the authoritative record and nothing in it depends on this section.';

/** Opening tag shared by the placeholder and the live section, so anchors keep working. */
export function liveSectionOpenTag(evidenceSha) {
  if (!EVIDENCE_SHA.test(evidenceSha)) {
    throw new TypeError('evidence SHA must be 40 lowercase hexadecimal characters');
  }
  return `${LIVE_SLOT_OPEN} aria-labelledby="${LIVE_ID}-heading" data-evidence-sha="${evidenceSha}">`;
}

/** The static placeholder the build writes into index.html. Deterministic. */
export function renderLiveSlot(evidenceSha) {
  return [
    liveSectionOpenTag(evidenceSha),
    `<h2 id="${LIVE_ID}-heading">Live activity</h2>`,
    `<p class="live-note">${LIVE_PLACEHOLDER_NOTE}</p>`,
    SLOT_CLOSE,
  ].join('\n');
}

/**
 * Finds the placeholder in a built page. Returns `{ start, end, evidenceSha }` or null when the
 * slot is absent, appears more than once, lacks a well-formed evidence SHA or is not closed.
 */
export function locateLiveSlot(html) {
  if (typeof html !== 'string') return null;
  const start = html.indexOf(LIVE_SLOT_OPEN);
  if (start < 0 || html.indexOf(LIVE_SLOT_OPEN, start + 1) >= 0) return null;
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
