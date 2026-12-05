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

const REQUIREMENT_ID = /^FIX-[A-Z]+-\d+[A-Z]?$/;
const SEQUENCE_NUMBER = /^\d{1,3}$/;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// "merged via pull request #N on DATE" is the historic form, written after a merge; "completed by
// pull request #N on DATE" is the form a completing pull request writes before its merge exists
// (owner decision of 2026-11-29, docs/implementation/done-in-completing-pr-plan.md D1). Exactly
// one of either per DONE row.
const MERGE_EVIDENCE =
  /\b(?:merged via|completed by) pull request #(\d+) on (\d{4}-\d{2}-\d{2})\b/g;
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

const LEDGER_COLUMNS = ['seq', 'requirement', 'status', 'evidence'];

/** Every wave ledger in the report: Seq, Requirement, Status and Evidence columns. */
function ledgerTables(sections) {
  return sections.flatMap((section) =>
    section.tokens.filter(
      (token) =>
        token.type === 'table' &&
        LEDGER_COLUMNS.every((name) => token.header.some((cell) => normal(cell) === name)),
    ),
  );
}

/**
 * Cumulative merges across the whole plan over time, from the dated merge evidence of every DONE
 * row in every wave ledger the report keeps: the current wave in Current Wave Detail and each
 * completed wave in the appendix. The DONE set must match the claims block exactly, and the
 * total is the whole catalog. Returns null after reporting findings.
 */
export function deriveDeliveryTimeline({ claims, identity, sections }, board, fail) {
  const section = sections.find((candidate) => candidate.key === 'waveDetail');
  if (!section) return null;
  if (!findTable(section, LEDGER_COLUMNS)) {
    fail(
      'SITE_TIMELINE_TABLE_MISSING',
      'the Current Wave Detail ledger must have an Evidence column beside Seq, Requirement and Status',
      section.line,
    );
    return null;
  }
  const tables = ledgerTables(sections);
  const table = tables[0];
  const end = identity.find((row) => row.label.toLowerCase() === 'last updated')?.text ?? '';
  if (!isCalendarDate(end)) {
    fail(
      'SITE_EVIDENCE_DATE_INVALID',
      'the "Last updated" identity row must be a calendar date (YYYY-MM-DD)',
      table.line,
    );
    return null;
  }
  let ok = true;
  const merges = [];
  for (const ledger of tables) {
    const idColumn = columnIndex(ledger, 'requirement');
    const statusColumn = columnIndex(ledger, 'status');
    const evidenceColumn = columnIndex(ledger, 'evidence');
    for (const row of ledger.rows) {
      const id = plain(row.cells[idColumn]);
      if (plain(row.cells[statusColumn]) !== 'DONE') continue;
      const matches = [...plain(row.cells[evidenceColumn]).matchAll(MERGE_EVIDENCE)];
      if (matches.length === 0) {
        fail(
          'SITE_EVIDENCE_DATE_MISSING',
          `${id} is DONE but its Evidence cell has no "merged via pull request #N on YYYY-MM-DD" or "completed by pull request #N on YYYY-MM-DD"`,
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
  }
  if (!ok) return null;

  // The sequence board already checks the current wave against the claims block; across all
  // ledgers, the DONE rows must be exactly the claims block's done list.
  void board;
  const doneIds = merges.map((merge) => merge.id);
  const missing = claims.done.filter((id) => !doneIds.includes(id));
  const unexpected = doneIds.filter((id) => !claims.done.includes(id));
  const duplicated = doneIds.filter((id, index) => doneIds.indexOf(id) !== index);
  if (missing.length || unexpected.length || duplicated.length) {
    fail(
      'SITE_TIMELINE_INCOMPLETE',
      `the DONE rows of the wave ledgers must match the claims block: missing [${missing.join(', ')}], unexpected [${unexpected.join(', ')}], duplicated [${duplicated.join(', ')}]`,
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
    total: claims.catalogTotal,
    ledgers: tables.length,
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

/**
 * The snapshot's "Lanes in flight" table as an ordered list of work streams, each with its stage
 * as of this copy of the report and where it lives. The sub-heading is a report feature, not a
 * site invariant, so a report without it simply has no lanes panel (null, no finding); once the
 * sub-heading exists its table must be well-formed, or the panel fails closed with a stable
 * SITE_* code rather than rendering a guess.
 */
export function deriveLanes({ sections }, fail) {
  const snapshot = sections.find((section) => section.key === 'snapshot');
  if (!snapshot) return null;
  const headingIndex = snapshot.tokens.findIndex(
    (token) => token.type === 'heading' && normal(token.text) === 'lanes in flight',
  );
  if (headingIndex === -1) return null;
  const heading = snapshot.tokens[headingIndex];
  const next = snapshot.tokens
    .slice(headingIndex + 1)
    .find((token) => token.type === 'table' || token.type === 'heading');
  if (!next || next.type !== 'table') {
    fail(
      'SITE_LANES_TABLE_MISSING',
      'the "Lanes in flight" sub-heading must be followed by its table',
      heading.line,
    );
    return null;
  }
  const required = ['lane', 'stage as of this copy', 'where'];
  if (next.header.length !== 3 || !required.every((name, i) => normal(next.header[i]) === name)) {
    fail(
      'SITE_LANES_TABLE_INVALID',
      'the lanes table must have exactly the columns "Lane", "Stage as of this copy" and "Where"',
      next.line,
    );
    return null;
  }
  if (next.rows.length === 0) {
    fail('SITE_LANES_TABLE_INVALID', 'the lanes table must list at least one lane', next.line);
    return null;
  }
  const lanes = [];
  for (const row of next.rows) {
    const [lane, stage, where] = row.cells;
    if (!plain(lane) || !plain(stage) || !plain(where)) {
      fail('SITE_LANES_ROW_INVALID', 'every lanes row needs a lane, a stage and a where', row.line);
      return null;
    }
    lanes.push({ lane, stage, where, line: row.line });
  }
  return { line: next.line, lanes };
}

/**
 * The snapshot's "Wave exits" table: one row per open wave with its exit-proof requirement, what
 * remains of it and what it waits on. Optional like the lanes panel (a report without the
 * sub-heading has no panel, no finding); once present, its four-column table must be well-formed
 * or the panel fails closed with a stable SITE_* code.
 */
export function deriveWaveExits({ sections }, fail) {
  const snapshot = sections.find((section) => section.key === 'snapshot');
  if (!snapshot) return null;
  const headingIndex = snapshot.tokens.findIndex(
    (token) => token.type === 'heading' && normal(token.text) === 'wave exits',
  );
  if (headingIndex === -1) return null;
  const heading = snapshot.tokens[headingIndex];
  const next = snapshot.tokens
    .slice(headingIndex + 1)
    .find((token) => token.type === 'table' || token.type === 'heading');
  if (!next || next.type !== 'table') {
    fail(
      'SITE_WAVE_EXITS_TABLE_MISSING',
      'the "Wave exits" sub-heading must be followed by its table',
      heading.line,
    );
    return null;
  }
  const required = ['wave', 'exit proof', 'what remains', 'waiting on'];
  if (next.header.length !== 4 || !required.every((name, i) => normal(next.header[i]) === name)) {
    fail(
      'SITE_WAVE_EXITS_TABLE_INVALID',
      'the wave-exits table must have exactly the columns "Wave", "Exit proof", "What remains" and "Waiting on"',
      next.line,
    );
    return null;
  }
  if (next.rows.length === 0) {
    fail(
      'SITE_WAVE_EXITS_TABLE_INVALID',
      'the wave-exits table must list at least one wave',
      next.line,
    );
    return null;
  }
  const exits = [];
  for (const row of next.rows) {
    const [wave, proof, remains, waitingOn] = row.cells;
    if (!/^Wave \d+$/.test(plain(wave)) || !plain(proof) || !plain(remains) || !plain(waitingOn)) {
      fail(
        'SITE_WAVE_EXITS_ROW_INVALID',
        'every wave-exits row needs a "Wave N" cell, an exit proof, what remains and waiting on',
        row.line,
      );
      return null;
    }
    exits.push({ wave, proof, remains, waitingOn, line: row.line });
  }
  return { line: next.line, exits };
}

/** ISO date of a day number (inverse of dayNumber; integers only, no clock). */
export function dateOfDay(days) {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const MOVEMENT_WEEKS = 4;

/**
 * What moved and how fast, from the delivery timeline alone (so every figure traces to a dated
 * ledger row): the requirements completed in the seven days up to the report's Last updated date,
 * the merged count of each of the last four seven-day periods, and a straight-line forecast of
 * the remaining requirements from the fastest and slowest of those periods. A forecast is not a
 * commitment and is labelled so. Null when there is no timeline.
 */
export function deriveMovement(timeline) {
  if (!timeline) return null;
  const endDay = dayOf(timeline.end);
  const weeks = [];
  for (let index = MOVEMENT_WEEKS - 1; index >= 0; index -= 1) {
    const to = endDay - index * 7;
    const from = to - 6;
    const ids = timeline.steps
      .filter((step) => dayOf(step.date) >= from && dayOf(step.date) <= to)
      .flatMap((step) => step.ids);
    weeks.push({ from: dateOfDay(from), to: dateOfDay(to), count: ids.length, ids });
  }
  const latest = weeks[weeks.length - 1];
  const remaining = timeline.total - timeline.final;
  const rates = weeks.map((week) => week.count).filter((count) => count > 0);
  const fastest = rates.length ? Math.max(...rates) : 0;
  const slowest = rates.length ? Math.min(...rates) : 0;
  const finishBy = (rate) =>
    rate > 0 ? dateOfDay(endDay + Math.ceil((remaining / rate) * 7)) : null;
  return {
    end: timeline.end,
    latest,
    weeks,
    remaining,
    total: timeline.total,
    forecast:
      remaining === 0 || fastest === 0
        ? null
        : { earliest: finishBy(fastest), latest: finishBy(slowest), fastest, slowest },
  };
}

/**
 * The snapshot's "Open items by owner" table: what is waiting, on whom, what it holds up, since
 * when and by when it is needed. Optional like the lanes panel; once present its table must be
 * well-formed. Owner is one of Owner, Build or Counsel; Since is a calendar date.
 */
export function deriveOwnerItems({ sections }, fail) {
  const snapshot = sections.find((section) => section.key === 'snapshot');
  if (!snapshot) return null;
  const headingIndex = snapshot.tokens.findIndex(
    (token) => token.type === 'heading' && normal(token.text) === 'open items by owner',
  );
  if (headingIndex === -1) return null;
  const heading = snapshot.tokens[headingIndex];
  const next = snapshot.tokens
    .slice(headingIndex + 1)
    .find((token) => token.type === 'table' || token.type === 'heading');
  if (!next || next.type !== 'table') {
    fail(
      'SITE_OWNER_ITEMS_TABLE_MISSING',
      'the "Open items by owner" sub-heading must be followed by its table',
      heading.line,
    );
    return null;
  }
  const required = ['owner', 'item', 'blocks', 'since', 'needed by'];
  if (next.header.length !== 5 || !required.every((name, i) => normal(next.header[i]) === name)) {
    fail(
      'SITE_OWNER_ITEMS_TABLE_INVALID',
      'the owner-items table must have exactly the columns "Owner", "Item", "Blocks", "Since" and "Needed by"',
      next.line,
    );
    return null;
  }
  const items = [];
  for (const row of next.rows) {
    const [owner, item, blocks, since, neededBy] = row.cells;
    if (
      !OWNER_NAMES.includes(plain(owner)) ||
      !plain(item) ||
      !plain(blocks) ||
      !isCalendarDate(plain(since)) ||
      !plain(neededBy)
    ) {
      fail(
        'SITE_OWNER_ITEMS_ROW_INVALID',
        `every owner-items row needs an owner (${OWNER_NAMES.join(', ')}), an item, what it blocks, a calendar date since and a needed-by`,
        row.line,
      );
      return null;
    }
    items.push({
      owner: plain(owner),
      item,
      blocks,
      since: plain(since),
      neededBy,
      line: row.line,
    });
  }
  const counts = Object.fromEntries(OWNER_NAMES.map((name) => [name, 0]));
  for (const entry of items) counts[entry.owner] += 1;
  return { line: next.line, items, counts };
}

const OWNER_NAMES = Object.freeze(['Owner', 'Build', 'Counsel']);

/** Both visuals; each reports its own findings and returns null when it cannot be trusted. */
export function deriveVisuals(model, fail) {
  const board = deriveSequenceBoard(model, fail);
  const timeline = deriveDeliveryTimeline(model, board, fail);
  const progress = deriveWaveProgress(model, fail);
  const runway = deriveDecisionRunway(model, progress, fail);
  const gate = deriveExitGate(model, board, fail);
  const completed = deriveCompletedWave(progress, board);
  const lanes = deriveLanes(model, fail);
  const waveExits = deriveWaveExits(model, fail);
  const ownerItems = deriveOwnerItems(model, fail);
  const movement = deriveMovement(timeline);
  return {
    board,
    timeline,
    progress,
    runway,
    gate,
    completed,
    lanes,
    waveExits,
    ownerItems,
    movement,
  };
}

/**
 * The wave the report's ledger covers (the Current Wave Detail heading), when every one of its
 * requirements is merged and the first wave with work left is a later one, which therefore has
 * no ledger in the report yet. The status view then describes the completed wave instead of
 * pairing the next wave's empty count with the completed wave's exit gate. Null otherwise.
 */
export function deriveCompletedWave(progress, board) {
  if (!progress || !board) return null;
  const entry = progress.waves.find((candidate) => candidate.wave === board.wave);
  if (!entry || entry.total === 0 || entry.remaining > 0) return null;
  if (progress.current !== null && progress.current <= entry.wave) return null;
  return { ...entry, next: progress.current };
}

const FRACTION = /\b(\d+)\s*\/\s*(\d+)\b/;

/**
 * Merged and total requirements per wave, from the roadmap table, cross-checked against the
 * claims block. Returns null after reporting findings.
 */
export function deriveWaveProgress({ claims, sections }, fail) {
  const section = sections.find((candidate) => candidate.key === 'roadmap');
  if (!section) return null;
  const table = findTable(section, ['wave', 'requirements', 'status']);
  if (!table) {
    fail(
      'SITE_ROADMAP_TABLE_MISSING',
      'the Full Development Roadmap section must contain a table with Wave, Requirements and Status columns',
      section.line,
    );
    return null;
  }
  const waveColumn = columnIndex(table, 'wave');
  const totalColumn = columnIndex(table, 'requirements');
  const statusColumn = columnIndex(table, 'status');
  const scopeColumn = columnIndex(table, 'scope');
  const outcomeColumn = columnIndex(table, 'what the business gets');
  let ok = true;
  const waves = [];
  for (const row of table.rows) {
    const scope = scopeColumn >= 0 ? plain(row.cells[scopeColumn]) : '';
    const outcome = outcomeColumn >= 0 ? plain(row.cells[outcomeColumn]) : '';
    const wave = plain(row.cells[waveColumn]);
    const total = plain(row.cells[totalColumn]);
    const fraction = FRACTION.exec(plain(row.cells[statusColumn]));
    if (!/^\d+$/.test(wave) || !/^\d+$/.test(total) || !fraction || fraction[2] !== total) {
      fail(
        'SITE_ROADMAP_ROW_INVALID',
        'roadmap row must carry a wave number, a requirement count and "N / M" with M equal to the count',
        row.line,
      );
      ok = false;
      continue;
    }
    const done = Number(fraction[1]);
    waves.push({
      wave: Number(wave),
      total: Number(total),
      done,
      remaining: Number(total) - done,
      scope,
      outcome,
    });
  }
  if (!ok) return null;
  const mismatch = (why) => {
    fail(
      'SITE_ROADMAP_MISMATCH',
      `the roadmap table disagrees with the claims block: ${why}`,
      table.line,
    );
    ok = false;
  };
  const claimed = Object.keys(claims.waveTotals)
    .map(Number)
    .sort((a, b) => a - b);
  const listed = waves.map((entry) => entry.wave);
  if (JSON.stringify(claimed) !== JSON.stringify(listed)) {
    mismatch(`waves [${listed.join(', ')}] but wave_totals lists [${claimed.join(', ')}]`);
  }
  for (const entry of waves) {
    if (entry.done > entry.total) mismatch(`wave ${entry.wave} has more merged than total`);
    if (
      claims.waveTotals[entry.wave] !== undefined &&
      claims.waveTotals[entry.wave] !== entry.total
    ) {
      mismatch(
        `wave ${entry.wave} lists ${entry.total} requirements, wave_totals says ${claims.waveTotals[entry.wave]}`,
      );
    }
  }
  const wave0 = waves.find((entry) => entry.wave === 0);
  if (wave0 && wave0.done !== claims.wave0Done) {
    mismatch(`wave 0 shows ${wave0.done} merged, wave_0_done is ${claims.wave0Done}`);
  }
  const sum = waves.reduce((total, entry) => total + entry.done, 0);
  if (sum !== claims.totalDone)
    mismatch(`merged counts add up to ${sum}, total_done is ${claims.totalDone}`);
  if (!ok) return null;
  const current = waves.find((entry) => entry.remaining > 0)?.wave ?? null;
  return { waves, current, line: table.line };
}

const DECISION_ID = /^FD-\d+$/;

/**
 * Open founder decisions ordered by how soon the build reaches the wave they first shape:
 * the runway is the number of requirements still to merge before that wave begins.
 */
export function deriveDecisionRunway({ sections }, progress, fail) {
  const section = sections.find((candidate) => candidate.key === 'founderDecisions');
  if (!section || !progress) return null;
  const table = findTable(section, ['id', 'decision', 'earliest wave affected', 'status']);
  if (!table) {
    fail(
      'SITE_DECISIONS_TABLE_MISSING',
      'the Founder Decisions Required section must contain a table with ID, Decision, Earliest wave affected and Status columns',
      section.line,
    );
    return null;
  }
  const idColumn = columnIndex(table, 'id');
  const decisionColumn = columnIndex(table, 'decision');
  const waveColumn = columnIndex(table, 'earliest wave affected');
  const statusColumn = columnIndex(table, 'status');
  const known = new Set(progress.waves.map((entry) => entry.wave));
  let ok = true;
  const decisions = [];
  for (const row of table.rows) {
    const id = plain(row.cells[idColumn]);
    const status = plain(row.cells[statusColumn]).split(/[\s,]/)[0];
    const earliest = plain(row.cells[waveColumn]);
    const waveMatch = WAVE_HEADING.exec(earliest);
    const wave = waveMatch ? Number(waveMatch[1]) : null;
    if (!DECISION_ID.test(id) || !/^[A-Z]+$/.test(status) || (wave !== null && !known.has(wave))) {
      fail(
        'SITE_DECISIONS_ROW_INVALID',
        'founder decision row must carry an FD-N id, a known wave or none, and an upper-case status',
        row.line,
      );
      ok = false;
      continue;
    }
    const runway =
      wave === null
        ? null
        : progress.waves
            .filter((entry) => entry.wave < wave)
            .reduce((total, entry) => total + entry.remaining, 0);
    decisions.push({
      id,
      decision: plain(row.cells[decisionColumn]),
      earliest,
      wave,
      status,
      open: status === 'OPEN',
      runway,
      line: row.line,
    });
  }
  if (!ok) return null;
  const rank = (entry) => (entry.runway === null ? Number.MAX_SAFE_INTEGER : entry.runway);
  const open = decisions.filter((entry) => entry.open).sort((a, b) => rank(a) - rank(b));
  const closed = decisions.filter((entry) => !entry.open);
  return { open, closed, current: progress.current };
}

/** Lead of the optional paragraph after the exit-gate table that introduces the wave-end checks. */
const WAVE_END_LEAD = "checked at the wave's final reconciliation";

/**
 * The criteria listed after the exit-gate table under a paragraph that starts with
 * WAVE_END_LEAD: checks of the whole wave, confirmed at its final reconciliation rather than
 * by one requirement, with the paragraph's text. Returns null when the report lists none,
 * false after reporting a finding.
 */
function waveEndChecks(section, table, fail) {
  const at = section.tokens.indexOf(table);
  const lead = section.tokens
    .slice(at + 1)
    .find((token) => token.type === 'paragraph' && normal(token.text).startsWith(WAVE_END_LEAD));
  if (!lead) return null;
  const list = section.tokens[section.tokens.indexOf(lead) + 1];
  if (!list || list.type !== 'list' || list.items.length === 0) {
    fail(
      'SITE_GATE_WAVE_END_INVALID',
      `a paragraph starting "${WAVE_END_LEAD}" must be followed directly by a list of those criteria`,
      lead.line,
    );
    return false;
  }
  return { lead: plain(lead.text), checks: list.items.map((item) => plain(item.text)) };
}

/**
 * The current wave's exit criteria, each mapped in the report to the requirements that deliver
 * it; a criterion is met when every mapped requirement is DONE. Every sequence requirement must
 * appear under exactly one criterion. Criteria that check the whole wave are listed after the
 * table (waveEndChecks) and are counted apart, never as met.
 */
export function deriveExitGate({ sections }, board, fail) {
  const section = sections.find((candidate) => candidate.key === 'waveDetail');
  if (!section || !board) return null;
  const table = findTable(section, ['exit criterion', 'requirements']);
  if (!table) {
    fail(
      'SITE_GATE_TABLE_MISSING',
      'the Current Wave Detail section must contain an exit-gate table with Exit criterion and Requirements columns',
      section.line,
    );
    return null;
  }
  const criterionColumn = columnIndex(table, 'exit criterion');
  const idsColumn = columnIndex(table, 'requirements');
  const byId = new Map(board.items.map((item) => [item.id, item]));
  const seen = new Map();
  let ok = true;
  const criteria = [];
  for (const row of table.rows) {
    const criterion = plain(row.cells[criterionColumn]);
    const ids = plain(row.cells[idsColumn])
      .split(/[,\s]+/)
      .filter(Boolean);
    const unknown = ids.filter((id) => !byId.has(id));
    if (!criterion || ids.length === 0 || unknown.length > 0) {
      fail(
        'SITE_GATE_ROW_INVALID',
        `exit criterion must name at least one requirement of the sequence table${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}`,
        row.line,
      );
      ok = false;
      continue;
    }
    for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1);
    const items = ids.map((id) => byId.get(id));
    const pending = items.filter((item) => item.status !== 'DONE').map((item) => item.id);
    criteria.push({
      criterion,
      ids,
      done: items.length - pending.length,
      total: items.length,
      pending,
      met: pending.length === 0,
      line: row.line,
    });
  }
  if (!ok) return null;
  const unmapped = board.items.filter((item) => !seen.has(item.id)).map((item) => item.id);
  const repeated = [...seen].filter(([, count]) => count > 1).map(([id]) => id);
  if (unmapped.length || repeated.length) {
    fail(
      'SITE_GATE_COVERAGE',
      `every sequence requirement must appear under exactly one exit criterion: unmapped [${unmapped.join(', ')}], repeated [${repeated.join(', ')}]`,
      table.line,
    );
    return null;
  }
  const waveEnd = waveEndChecks(section, table, fail);
  if (waveEnd === false) return null;
  return {
    wave: board.wave,
    criteria,
    met: criteria.filter((entry) => entry.met).length,
    total: criteria.length,
    waveEnd,
  };
}
