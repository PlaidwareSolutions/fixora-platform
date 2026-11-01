/**
 * The "Now" status block (owner request of 2026-11-01; see README.md, "The Now tile"). The
 * engineering lead keeps one machine-readable block in the description of the open requirement
 * pull request and updates it at every step change with `now.mjs`; the Worker reads it from the
 * open pull requests it already lists and shows it as the first live status tile. This module is
 * the one implementation of the format, imported by both sides so they cannot drift. Pure: no
 * clock (callers pass the time), no network, no environment.
 *
 *   <!-- fixora-now
 *   step: research
 *   detail: 2 of 3 research agents done; plan draft and critique follow
 *   updated: 2026-11-01T15:10Z
 *   waiting: <only with step waiting: the question the owner must answer>
 *   log: 2026-11-01T14:52Z research | research started
 *   log: 2026-11-01T15:10Z plan | plan draft started
 *   -->
 *
 * The opening marker must stand alone at the start of its line, outside any fenced code block, so a
 * quoted, indented or example marker is not read. Anything that does not match exactly is reported
 * with a stable LIVE_NOW_* code and never shown.
 */
import { escapeHtml } from './markdown.mjs';
import { guardHtmlFragment } from './output-guard.mjs';

export const NOW_MARKER = 'fixora-now';
/** The step track, in order. */
export const NOW_TRACK = Object.freeze([
  'research',
  'plan',
  'implement',
  'checks',
  'review',
  'fixes',
  'ready',
  'merge',
  'reconcile',
]);
/** Blocked on the owner; the block must then carry a `waiting` line. */
export const WAITING_STEP = 'waiting';
export const NOW_STEPS = Object.freeze([...NOW_TRACK, WAITING_STEP]);
export const STEP_LABELS = Object.freeze({
  research: 'Research',
  plan: 'Plan',
  implement: 'Implement',
  checks: 'Checks',
  review: 'Review',
  fixes: 'Fixes',
  ready: 'Ready',
  merge: 'Merge',
  reconcile: 'Reconcile',
  waiting: 'Waiting on you',
});
/** Longest `detail`, `waiting` or log text, in characters. */
export const NOW_TEXT_MAX = 200;
/** Log lines a block may hold; the helper keeps the newest. */
export const NOW_LOG_MAX = 5;
/** How far ahead of the reader's clock a time may be (clock skew) before the block is refused. */
export const NOW_FUTURE_MAX_MS = 10 * 60_000;

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/;
const OPENING = /^<!--[ \t]*fixora-now[ \t]*(?=\r?\n)/gm;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSING = '-->';
const LINE = /^([a-z]+):[ \t]*(.*)$/;
const LOG_VALUE = /^(\S+)[ \t]+([a-z]+)[ \t]+\|[ \t]*(.*)$/;
const SINGLE_KEYS = Object.freeze(['step', 'detail', 'updated', 'waiting']);
const UNSAFE_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- control and bidi characters are refused on purpose
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;

export class NowFormatError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NowFormatError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new NowFormatError(code, message);
};

/** Milliseconds for a `YYYY-MM-DDTHH:MMZ` stamp that names a real minute, otherwise null. */
export function parseStamp(stamp) {
  if (typeof stamp !== 'string' || !STAMP.test(stamp)) return null;
  const ms = Date.parse(stamp);
  if (!Number.isFinite(ms) || formatStamp(ms) !== stamp) return null;
  return ms;
}

/** A time as a `YYYY-MM-DDTHH:MMZ` stamp (minute precision, seconds dropped). */
export function formatStamp(ms) {
  return `${new Date(ms).toISOString().slice(0, 16)}Z`;
}

/**
 * Null when `text` is a valid detail, question or log text, otherwise the reason. Short plain
 * text only: no control or direction characters, nothing that could end the comment, and nothing
 * the page's output guard would refuse once escaped (an absolute URL outside the repository, a
 * handler-shaped word, a credential or an email address), so a valid block can always be shown.
 */
export function textProblem(text) {
  if (typeof text !== 'string' || text.trim() === '') return 'is empty';
  if (text !== text.trim()) return 'has leading or trailing spaces';
  if (text.length > NOW_TEXT_MAX) return `is longer than ${NOW_TEXT_MAX} characters`;
  if (UNSAFE_CHARACTERS.test(text)) return 'contains a control or direction character';
  if (text.includes('-->') || text.includes('<!--')) return 'contains a comment marker';
  if (guardHtmlFragment(`<p>${escapeHtml(text)}</p>`).length > 0) {
    return 'contains something the page may not show (a link outside the repository, a credential, an address or markup)';
  }
  return null;
}

function checkText(key, text) {
  const problem = textProblem(text);
  if (problem) fail('LIVE_NOW_TEXT_INVALID', `${key} ${problem}`);
  return text;
}

function checkStamp(key, stamp) {
  if (parseStamp(stamp) === null) {
    fail('LIVE_NOW_TIME_INVALID', `${key} is not a YYYY-MM-DDTHH:MMZ time`);
  }
  return stamp;
}

function checkStep(step) {
  if (!NOW_STEPS.includes(step)) fail('LIVE_NOW_STEP_UNKNOWN', 'step is not a known step');
  return step;
}

/** Throws a NowFormatError unless `block` is a complete, valid block object. */
export function validateBlock(block) {
  checkStep(block?.step);
  checkText('detail', block.detail);
  checkStamp('updated', block.updated);
  if (block.step === WAITING_STEP) {
    if (block.waiting === undefined || block.waiting === null) {
      fail('LIVE_NOW_WAITING_MISSING', 'step waiting needs a waiting line with the question');
    }
    checkText('waiting', block.waiting);
  } else if (block.waiting !== undefined && block.waiting !== null) {
    fail('LIVE_NOW_WAITING_UNEXPECTED', 'a waiting line is allowed only with step waiting');
  }
  const log = Array.isArray(block.log) ? block.log : fail('LIVE_NOW_LINE_INVALID', 'log missing');
  if (log.length > NOW_LOG_MAX) {
    fail('LIVE_NOW_LOG_LIMIT', `more than ${NOW_LOG_MAX} log lines`);
  }
  for (const entry of log) {
    checkStamp('log time', entry?.at);
    checkStep(entry.step);
    checkText('log text', entry.text);
  }
  return block;
}

/**
 * The `[start, end)` offsets of the fenced code blocks (``` or ~~~, CommonMark rules: up to three
 * spaces of indent, closed by a fence of the same character at least as long; an unclosed fence
 * runs to the end of the body). GitHub shows a fence's content as text, so no block lives there.
 */
function fencedRanges(body) {
  const ranges = [];
  let open = null;
  let offset = 0;
  for (const line of body.split('\n')) {
    const match = FENCE.exec(line.replace(/\r$/, ''));
    if (open === null) {
      // A backtick fence's info string may not contain a backtick (CommonMark).
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        open = { fence: match[1], start: offset };
      }
    } else if (
      match &&
      match[1][0] === open.fence[0] &&
      match[1].length >= open.fence.length &&
      match[2].trim() === ''
    ) {
      ranges.push([open.start, offset + line.length]);
      open = null;
    }
    offset += line.length + 1;
  }
  if (open !== null) ranges.push([open.start, body.length]);
  return ranges;
}

/**
 * Every block in a pull request body: `{ start, end, inner }` with offsets into `body`; an
 * unclosed block has `end` -1. Only an opening marker alone at the start of its line, outside a
 * fenced code block, counts.
 */
export function findNowBlocks(body) {
  if (typeof body !== 'string') return [];
  const fences = fencedRanges(body);
  const found = [];
  for (const match of body.matchAll(OPENING)) {
    if (fences.some(([start, end]) => match.index >= start && match.index < end)) continue;
    const innerStart = match.index + match[0].length;
    const close = body.indexOf(CLOSING, innerStart);
    found.push({
      start: match.index,
      end: close < 0 ? -1 : close + CLOSING.length,
      inner: close < 0 ? '' : body.slice(innerStart, close),
    });
  }
  return found;
}

function parseInner(inner) {
  const block = { log: [] };
  const seen = new Set();
  for (const raw of inner.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const match = LINE.exec(line);
    if (!match) fail('LIVE_NOW_LINE_INVALID', 'a line is not "key: value"');
    const [, key, value] = match;
    if (key === 'log') {
      const entry = LOG_VALUE.exec(value);
      if (!entry) fail('LIVE_NOW_LINE_INVALID', 'a log line is not "time step | text"');
      block.log.push({ at: entry[1], step: entry[2], text: entry[3].trim() });
    } else if (SINGLE_KEYS.includes(key)) {
      if (seen.has(key)) fail('LIVE_NOW_LINE_INVALID', `${key} appears twice`);
      seen.add(key);
      block[key] = value.trim();
    } else {
      fail('LIVE_NOW_LINE_INVALID', 'a line has an unknown key');
    }
  }
  for (const key of ['step', 'detail', 'updated']) {
    if (!seen.has(key)) fail('LIVE_NOW_KEY_MISSING', `${key} is missing`);
  }
  return validateBlock(block);
}

/** Throws LIVE_NOW_TIME_INVALID when a time of the block is ahead of `nowMs` by more than the skew. */
function checkNotFuture(block, nowMs) {
  const limit = nowMs + NOW_FUTURE_MAX_MS;
  for (const [key, stamp] of [
    ['updated', block.updated],
    ...block.log.map((entry) => ['log time', entry.at]),
  ]) {
    if (parseStamp(stamp) > limit) fail('LIVE_NOW_TIME_INVALID', `${key} is in the future`);
  }
}

/**
 * The block in a pull request body: `{ block: null, error: null }` when there is none,
 * `{ block, error: null }` when there is exactly one and it is valid, and
 * `{ block: null, error: code }` otherwise. With `nowMs` (the reader's clock), a time more than
 * NOW_FUTURE_MAX_MS ahead of it is invalid, so a future time can neither win the selection nor
 * hide staleness. Never throws for any input.
 */
export function parseNowBlock(body, { nowMs = null } = {}) {
  const blocks = findNowBlocks(body);
  if (blocks.length === 0) return { block: null, error: null };
  if (blocks.length > 1) return { block: null, error: 'LIVE_NOW_DUPLICATE' };
  if (blocks[0].end < 0) return { block: null, error: 'LIVE_NOW_UNCLOSED' };
  try {
    const block = parseInner(blocks[0].inner.replace(/\r/g, ''));
    if (Number.isFinite(nowMs)) checkNotFuture(block, nowMs);
    return { block, error: null };
  } catch (error) {
    return {
      block: null,
      error: error instanceof NowFormatError ? error.code : 'LIVE_NOW_INVALID',
    };
  }
}

/** The block as text, in the canonical order. Validates first; throws NowFormatError. */
export function formatNowBlock(block) {
  validateBlock(block);
  return [
    `<!-- ${NOW_MARKER}`,
    `step: ${block.step}`,
    `detail: ${block.detail}`,
    `updated: ${block.updated}`,
    ...(block.step === WAITING_STEP ? [`waiting: ${block.waiting}`] : []),
    ...block.log.map((entry) => `log: ${entry.at} ${entry.step} | ${entry.text}`),
    CLOSING,
  ].join('\n');
}

/**
 * A pull request body with its block set to the new step. `updated` is always `nowMs`. The
 * previous block's log is kept, a line is appended (its text `logText`, else the detail) and only
 * the newest NOW_LOG_MAX remain. An existing block is replaced in place (duplicates removed);
 * otherwise the block is appended. A malformed previous block (one with a time in the future
 * included) is replaced and its log dropped; `previousError` says so. An unclosed block is refused
 * (LIVE_NOW_UNCLOSED): where it ends cannot be known, so replacing it could delete the rest of the
 * description. Throws NowFormatError when refused or when the new block would be invalid.
 */
export function updateNowBody(body, { step, detail, waiting = null, logText = null, nowMs }) {
  if (!Number.isFinite(nowMs)) throw new TypeError('nowMs must be a number');
  const text = typeof body === 'string' ? body : '';
  const blocks = findNowBlocks(text);
  if (blocks.some(({ end }) => end < 0)) {
    fail(
      'LIVE_NOW_UNCLOSED',
      'the description holds a block without its closing -->; close or remove it by hand first',
    );
  }
  const previous = parseNowBlock(text, { nowMs });
  const updated = formatStamp(nowMs);
  const log = [
    ...(previous.block?.log ?? []),
    { at: updated, step, text: logText ?? (step === WAITING_STEP ? waiting : detail) },
  ].slice(-NOW_LOG_MAX);
  const block = {
    step,
    detail,
    updated,
    ...(step === WAITING_STEP || waiting !== null ? { waiting } : {}),
    log,
  };
  const formatted = formatNowBlock(block);

  let next;
  if (blocks.length === 0) {
    const trimmed = text.replace(/\s+$/, '');
    next = trimmed === '' ? `${formatted}\n` : `${trimmed}\n\n${formatted}\n`;
  } else {
    next = text.slice(0, blocks[0].start) + formatted;
    for (let index = 0; index < blocks.length; index += 1) {
      const until = index + 1 < blocks.length ? blocks[index + 1].start : text.length;
      next += text.slice(blocks[index].end, until);
    }
  }
  return { body: next, block, previousError: previous.error };
}

/**
 * The block to show among open pull requests: the valid one with the newest `updated` time (ties:
 * the more recently updated pull request, then the higher number). `nowMs` is the request time; a
 * block with a time in the future (parseNowBlock) is malformed. Returns `{ pull, block, issues }`,
 * where `pull` and `block` are null when no valid block exists and `issues` lists
 * `{ number, code }` for every malformed one.
 */
export function selectNowBlock(pulls, { nowMs = null } = {}) {
  const valid = [];
  const issues = [];
  for (const pull of Array.isArray(pulls) ? pulls : []) {
    if (!Number.isInteger(pull?.number) || typeof pull.body !== 'string') continue;
    const { block, error } = parseNowBlock(pull.body, { nowMs });
    if (error) issues.push({ number: pull.number, code: error });
    else if (block) valid.push({ pull, block });
  }
  const pullTime = (pull) => {
    const ms = typeof pull.updated_at === 'string' ? Date.parse(pull.updated_at) : Number.NaN;
    return Number.isFinite(ms) ? ms : 0;
  };
  valid.sort(
    (a, b) =>
      parseStamp(b.block.updated) - parseStamp(a.block.updated) ||
      pullTime(b.pull) - pullTime(a.pull) ||
      b.pull.number - a.pull.number,
  );
  return { pull: valid[0]?.pull ?? null, block: valid[0]?.block ?? null, issues };
}
