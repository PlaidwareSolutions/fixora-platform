/**
 * Derived visuals of the progress report (governance tooling, see README.md).
 *
 * Reads two of the report's own tables into the shapes the sequence board and the delivery
 * timeline render. Every value traces to a report row and is cross-checked against the claims
 * block, so the site never approximates the report; anything that does not add up fails closed
 * with a stable SITE_* code. Pure and deterministic: dates are compared as calendar dates with
 * integer arithmetic, never through the clock, and nothing here reads git, the environment or
 * the network.
 */

export const STATUSES = Object.freeze(['DONE', 'IN PROGRESS', 'NOT STARTED', 'BLOCKED']);

const REQUIREMENT_ID = /^FIX-[A-Z]+-\d+$/;
const SEQUENCE_NUMBER = /^\d{1,3}$/;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MERGE_EVIDENCE = /\bmerged via pull request #(\d+) on (\d{4}-\d{2}-\d{2})\b/g;
const WAVE_HEADING = /\bWave (\d+)\b/;

const plain = (text) =>
  String(text ?? '')
    .replace(/`/g, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
const normal = (text) => plain(text).toLowerCase();

/** Days since 1970-01-01 of a proleptic Gregorian date (days-from-civil, integers only). */
export function dayNumber(year, month, day) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = (month + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function isCalendarDate(text) {
  const match = CALENDAR_DATE.exec(String(text));
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= lengths[month - 1];
}

/** Day number of a validated YYYY-MM-DD string. */
export function dayOf(date) {
  const [year, month, day] = String(date).split('-').map(Number);
  return dayNumber(year, month, day);
}

function findTable(section, required) {
  return section.tokens.find(
    (token) =>
      token.type === 'table' &&
      required.every((name) => token.header.some((cell) => normal(cell) === name)),
  );
}

const columnIndex = (table, name) => table.header.findIndex((cell) => normal(cell) === name);

/**
 * The current wave's sequence table as an ordered list of requirements with their status,
 * cross-checked against the claims block. Returns null after reporting findings.
 */
export function deriveSequenceBoard({ claims, sections }, fail) {
  const section = sections.find((candidate) => candidate.key === 'waveDetail');
  if (!section) return null;
  const waveMatch = WAVE_HEADING.exec(section.title);
  if (!waveMatch) {
    fail(
      'SITE_BOARD_TABLE_MISSING',
      'the Current Wave Detail heading must name the wave, for example "Wave 0"',
      section.line,
    );
    return null;
  }
  const wave = Number(waveMatch[1]);
  const table = findTable(section, ['seq', 'requirement', 'status']);
  if (!table) {
    fail(
      'SITE_BOARD_TABLE_MISSING',
      'the Current Wave Detail section must contain a table with Seq, Requirement and Status columns',
      section.line,
    );
    return null;
  }
  const seqColumn = columnIndex(table, 'seq');
  const idColumn = columnIndex(table, 'requirement');
  const statusColumn = columnIndex(table, 'status');
  const titleColumn = columnIndex(table, 'title');

  let ok = true;
  const items = [];
  const seen = new Set();
  table.rows.forEach((row, index) => {
    const seq = plain(row.cells[seqColumn]);
    const id = plain(row.cells[idColumn]);
    const status = plain(row.cells[statusColumn]);
    const title = titleColumn >= 0 ? plain(row.cells[titleColumn]) : '';
    if (!SEQUENCE_NUMBER.test(seq) || !REQUIREMENT_ID.test(id) || !STATUSES.includes(status)) {
      fail(
        'SITE_BOARD_ROW_INVALID',
        `sequence row must carry a numeric Seq, a requirement ID and exactly one of ${STATUSES.join(', ')}`,
        row.line,
      );
      ok = false;
      return;
    }
    if (Number(seq) !== index + 1 || seen.has(id)) {
      fail(
        'SITE_BOARD_SEQUENCE_INVALID',
        `sequence rows must be numbered 1..N in order with unique requirement IDs (row ${index + 1} is ${seq} ${id})`,
        row.line,
      );
      ok = false;
      return;
    }
    seen.add(id);
    items.push({ seq, order: index + 1, id, title, status, line: row.line });
  });
  if (!ok) return null;

  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const item of items) counts[item.status] += 1;
  const mismatch = (why) => {
    fail(
      'SITE_BOARD_CLAIMS_MISMATCH',
      `the Current Wave Detail table disagrees with the claims block: ${why}`,
      table.line,
    );
    ok = false;
  };
  const total = claims.waveTotals[wave];
  if (total === undefined) mismatch(`wave ${wave} has no total in wave_totals`);
  else if (items.length !== total) mismatch(`${items.length} rows but wave_totals says ${total}`);
  for (const item of items) {
    if (item.status === 'DONE' && !claims.done.includes(item.id)) {
      mismatch(`${item.id} is DONE in the table but not in "done"`);
    }
    if (item.status === 'BLOCKED' && !claims.blocked.includes(item.id)) {
      mismatch(`${item.id} is BLOCKED in the table but not in "blocked"`);
    }
    if (
      item.status === 'IN PROGRESS' &&
      !claims.inProgress.includes(item.id) &&
      !claims.awaitingMerge.includes(item.id)
    ) {
      mismatch(
        `${item.id} is IN PROGRESS in the table but not in "in_progress" or "awaiting_merge"`,
      );
    }
  }
  if (wave === 0 && counts.DONE !== claims.wave0Done) {
    mismatch(`${counts.DONE} DONE rows but wave_0_done is ${claims.wave0Done}`);
  }
  if (!ok) return null;
  return { wave, total: items.length, sectionId: section.id, line: table.line, items, counts };
}

/**
 * Cumulative merges of the current wave over time, from the dated merge evidence of every DONE
 * row in the Recent and Upcoming Requirements table. The DONE set must match the sequence board
 * exactly. Returns null after reporting findings.
 */
export function deriveDeliveryTimeline({ claims, identity, sections }, board, fail) {
  const section = sections.find((candidate) => candidate.key === 'recent');
  if (!section) return null;
  const table = findTable(section, ['requirement', 'wave', 'status', 'evidence']);
  if (!table) {
    fail(
      'SITE_TIMELINE_TABLE_MISSING',
      'the Recent and Upcoming Requirements section must contain a table with Requirement, Wave, Status and Evidence columns',
      section.line,
    );
    return null;
  }
  const end = identity.find((row) => row.label.toLowerCase() === 'last updated')?.text ?? '';
  if (!isCalendarDate(end)) {
    fail(
      'SITE_EVIDENCE_DATE_INVALID',
      'the "Last updated" identity row must be a calendar date (YYYY-MM-DD)',
      table.line,
    );
    return null;
  }
  const wave = board ? board.wave : 0;
  const idColumn = columnIndex(table, 'requirement');
  const waveColumn = columnIndex(table, 'wave');
  const statusColumn = columnIndex(table, 'status');
  const evidenceColumn = columnIndex(table, 'evidence');

  let ok = true;
  const merges = [];
  for (const row of table.rows) {
    const id = plain(row.cells[idColumn]);
    if (
      plain(row.cells[statusColumn]) !== 'DONE' ||
      plain(row.cells[waveColumn]) !== String(wave)
    ) {
      continue;
    }
    const matches = [...plain(row.cells[evidenceColumn]).matchAll(MERGE_EVIDENCE)];
    if (matches.length === 0) {
      fail(
        'SITE_EVIDENCE_DATE_MISSING',
        `${id} is DONE but its Evidence cell has no "merged via pull request #N on YYYY-MM-DD"`,
        row.line,
      );
      ok = false;
      continue;
    }
    if (matches.length > 1) {
      fail(
        'SITE_EVIDENCE_DATE_INVALID',
        `${id} names ${matches.length} merge dates; exactly one is required`,
        row.line,
      );
      ok = false;
      continue;
    }
    const [, pullRequest, date] = matches[0];
    if (!isCalendarDate(date) || date > end) {
      fail(
        'SITE_EVIDENCE_DATE_INVALID',
        `${id} merge date ${date} is not a calendar date on or before the report's Last updated date ${end}`,
        row.line,
      );
      ok = false;
      continue;
    }
    merges.push({ id, pullRequest: Number(pullRequest), date, line: row.line });
  }
  if (!ok) return null;

  const doneIds = merges.map((merge) => merge.id);
  const expected = board
    ? board.items.filter((item) => item.status === 'DONE').map((item) => item.id)
    : claims.done;
  const missing = expected.filter((id) => !doneIds.includes(id));
  const unexpected = doneIds.filter((id) => !expected.includes(id) || !claims.done.includes(id));
  const duplicated = doneIds.filter((id, index) => doneIds.indexOf(id) !== index);
  if (missing.length || unexpected.length || duplicated.length) {
    fail(
      'SITE_TIMELINE_INCOMPLETE',
      `the DONE rows of wave ${wave} in Recent and Upcoming Requirements must match the sequence table and the claims block: missing [${missing.join(', ')}], unexpected [${unexpected.join(', ')}], duplicated [${duplicated.join(', ')}]`,
      table.line,
    );
    return null;
  }

  const sorted = merges
    .map((merge, index) => ({ ...merge, index }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.index - b.index));
  const steps = [];
  let cumulative = 0;
  for (const merge of sorted) {
    cumulative += 1;
    const last = steps.at(-1);
    if (last && last.date === merge.date) {
      last.merged += 1;
      last.cumulative = cumulative;
      last.ids.push(merge.id);
    } else {
      steps.push({ date: merge.date, merged: 1, cumulative, ids: [merge.id] });
    }
  }
  const start = steps[0]?.date ?? end;
  return {
    wave,
    total: board ? board.total : (claims.waveTotals[wave] ?? 0),
    start,
    end,
    final: cumulative,
    sectionId: section.id,
    line: table.line,
    merges: sorted.map(({ index, ...merge }) => {
      void index;
      return merge;
    }),
    steps,
    spanDays: dayOf(end) - dayOf(start),
  };
}

/** Both visuals; each reports its own findings and returns null when it cannot be trusted. */
export function deriveVisuals(model, fail) {
  const board = deriveSequenceBoard(model, fail);
  const timeline = deriveDeliveryTimeline(model, board, fail);
  return { board, timeline };
}
