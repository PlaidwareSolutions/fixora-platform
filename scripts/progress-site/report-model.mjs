/**
 * Structural model of the co-founder progress report (governance tooling, see README.md).
 *
 * Reads docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md into the shape the site needs: the
 * title, the "Report identity" table, the machine-readable claims block (parsed by the same
 * function progress-metrics.mjs uses, so there is one claims format), the optional hosting-spend
 * block that `scripts/railway/spend.mjs --write` refreshes, the level-2 sections in document
 * order, and the derived visuals (derive.mjs) read from the report's own tables. It
 * validates only what the site relies on and fails closed with stable SITE_* codes; nothing
 * here reads git, the environment or the network.
 */
import { parseReportClaims } from '../progress-metrics.mjs';
import { dayOf, deriveVisuals, isCalendarDate } from './derive.mjs';
import { MarkdownError, renderInline, tokenize } from './markdown.mjs';

export const REPORT_PATH = 'docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md';

/** Keys the claims block must carry (Operating Manual section 24, progress-metrics --check). */
export const REQUIRED_CLAIMS = Object.freeze([
  'main_sha',
  'catalog_total',
  'wave_totals',
  'wave_0_done',
  'total_done',
  'done',
  'in_progress',
  'awaiting_merge',
  'blocked',
  'next',
  'last_completed',
]);

/** Keys the optional hosting-spend block must carry, in the order `spend.mjs` writes them. */
export const SPEND_KEYS = Object.freeze([
  'provider',
  'project',
  'budget_dollars',
  'enforcement',
  'status',
  'spent_dollars',
  'projected_dollars',
  'period_start',
  'period_end',
  'read_at',
]);

/** Hosting-spend states; every state but the first carries a reading from the provider. */
export const SPEND_STATUSES = Object.freeze([
  'not-provisioned',
  'within-budget',
  'projected-over',
  'over-budget',
]);

/** Rows the "Report identity" table must carry (label column, inline formatting ignored). */
export const REQUIRED_IDENTITY_ROWS = Object.freeze([
  'Last updated',
  'Authoritative view',
  'As of main commit',
  'Evidence',
]);

/**
 * Report sections the site relies on, matched by level-2 heading text with the leading number
 * removed. `prefix` sections match on the start of the title because the report qualifies them
 * (for example "Current Wave Detail: Wave 0, Platform Foundation").
 */
export const REPORT_SECTIONS = Object.freeze(
  [
    // Now: what is true today and what needs the founders.
    { key: 'snapshot', title: 'Current Development Snapshot' },
    { key: 'founderDecisions', title: 'Founder Decisions Required' },
    { key: 'dashboard', title: 'Executive Development Dashboard' },
    { key: 'recent', title: 'Recent and Next Requirements' },
    // Plan: the roadmap, the current wave's ledger, decisions, risks and history.
    { key: 'roadmap', title: 'Full Development Roadmap', prefix: true },
    { key: 'waveDetail', title: 'Current Wave Detail', prefix: true },
    { key: 'decisions', title: 'Key Architecture and Product Decisions' },
    { key: 'risks', title: 'Risks, Blockers and Dependencies' },
    { key: 'metrics', title: 'Development Metrics' },
    { key: 'changeLog', title: 'Progress Change Log' },
  ].map(Object.freeze),
);

const REQUIREMENT_ID = /^FIX-[A-Z]+-\d+[A-Z]?$/;
const NUMBERED = /^(\d+)\.\s+(.+)$/;
const APPENDIX = /^Appendix\s+([A-Z])\.\s+(.+)$/;

/** Cell text without inline markers, for label comparison only. */
export function plainText(text) {
  return text.replace(/`/g, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

const normalize = (text) => plainText(text).toLowerCase();

export function slugify(text) {
  return plainText(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function sectionKey(title) {
  const wanted = normalize(title);
  const spec = REPORT_SECTIONS.find((candidate) => {
    const expected = candidate.title.toLowerCase();
    return candidate.prefix ? wanted.startsWith(expected) : wanted === expected;
  });
  return spec ? spec.key : null;
}

function makeSection(token, usedIds) {
  const heading = token.text;
  let kind = 'plain';
  let label = null;
  let title = heading;
  const numbered = NUMBERED.exec(heading);
  const appendix = APPENDIX.exec(heading);
  if (numbered) {
    kind = 'numbered';
    label = numbered[1];
    title = numbered[2];
  } else if (appendix) {
    kind = 'appendix';
    label = appendix[1];
    title = appendix[2];
  }
  const base =
    kind === 'numbered'
      ? `section-${label}-${slugify(title)}`
      : kind === 'appendix'
        ? `appendix-${label.toLowerCase()}-${slugify(title)}`
        : `section-${slugify(title)}`;
  let id = base;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);
  return { key: sectionKey(title), kind, label, title, heading, id, line: token.line, tokens: [] };
}

function parseClaims(text, fail) {
  const raw = parseReportClaims(text);
  if (!raw) {
    fail('SITE_CLAIMS_BLOCK_MISSING', 'report has no <!-- progress-metrics --> claims block');
    return null;
  }
  let ok = true;
  for (const key of REQUIRED_CLAIMS) {
    if (typeof raw[key] !== 'string' || raw[key] === '') {
      fail('SITE_CLAIMS_KEY_MISSING', `claims block lacks "${key}"`);
      ok = false;
    }
  }
  if (!ok) return null;

  const invalid = (key, why) => {
    fail('SITE_CLAIMS_VALUE_INVALID', `claims ${key} ${why} (found ${JSON.stringify(raw[key])})`);
    ok = false;
  };
  const integer = (key) => {
    if (!/^\d+$/.test(raw[key])) {
      invalid(key, 'must be a non-negative integer');
      return null;
    }
    return Number(raw[key]);
  };
  const idList = (key) => {
    if (raw[key] === 'none') return [];
    const ids = raw[key].split(',').map((id) => id.trim());
    if (!ids.every((id) => REQUIREMENT_ID.test(id))) {
      invalid(key, 'must be "none" or comma-separated requirement IDs');
      return [];
    }
    return ids;
  };
  const idOrNone = (key) => {
    if (raw[key] === 'none') return null;
    if (!REQUIREMENT_ID.test(raw[key])) {
      invalid(key, 'must be "none" or a requirement ID');
      return null;
    }
    return raw[key];
  };

  let mainSha = null;
  if (/^[0-9a-f]{40}$/.test(raw.main_sha)) mainSha = raw.main_sha;
  else invalid('main_sha', 'must be a 40-character lowercase hexadecimal commit SHA');
  const catalogTotal = integer('catalog_total');
  const wave0Done = integer('wave_0_done');
  const totalDone = integer('total_done');
  const waveTotals = {};
  if (/^\d+=\d+(,\d+=\d+)*$/.test(raw.wave_totals)) {
    for (const pair of raw.wave_totals.split(',')) {
      const [wave, total] = pair.split('=');
      waveTotals[wave] = Number(total);
    }
    if (waveTotals[0] === undefined) invalid('wave_totals', 'must include wave 0');
  } else {
    invalid('wave_totals', 'must look like 0=41,1=23');
  }
  const done = idList('done');
  const inProgress = idList('in_progress');
  const awaitingMerge = idList('awaiting_merge');
  const blocked = idList('blocked');
  const next = idOrNone('next');
  const lastCompleted = idOrNone('last_completed');
  // Optional: the next step in words while no requirement is next (between waves, for example).
  let nextStep = null;
  if (raw.next_step !== undefined && raw.next_step !== '' && raw.next_step !== 'none') {
    if (raw.next_step.length > 200 || /[<>`*_[\]]/.test(raw.next_step)) {
      invalid('next_step', 'must be plain text of at most 200 characters');
    } else {
      nextStep = raw.next_step.replace(/\.$/, '');
    }
  }

  if (ok) {
    if (done.length !== totalDone) {
      invalid('total_done', `must equal the number of IDs listed in "done" (${done.length})`);
    }
    if (totalDone > catalogTotal) invalid('total_done', 'cannot exceed catalog_total');
    if (wave0Done > waveTotals[0]) invalid('wave_0_done', 'cannot exceed the wave 0 total');
    const sum = Object.values(waveTotals).reduce((total, count) => total + count, 0);
    if (sum !== catalogTotal) {
      invalid('wave_totals', `add up to ${sum} while catalog_total is ${catalogTotal}`);
    }
  }
  if (!ok) return null;
  return {
    mainSha,
    catalogTotal,
    waveTotals,
    wave0Done,
    totalDone,
    done,
    inProgress,
    awaitingMerge,
    blocked,
    next,
    lastCompleted,
    nextStep,
  };
}

const SPEND_BLOCK = /<!--\s*hosting-spend\n([\s\S]*?)-->/g;
const DOLLARS = /^\d+\.\d{2}$/;
const BUDGET = /^\d+(?:\.\d{2})?$/;
const READ_AT = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)Z$/;

/** Whole cents of a validated dollar string, so budget comparisons never meet float rounding. */
const cents = (text) => {
  const [whole, fraction = '00'] = text.split('.');
  return Number(whole) * 100 + Number(fraction);
};

/**
 * Parses the optional `<!-- hosting-spend -->` block (the monitored hosting budget, written by
 * `scripts/railway/spend.mjs --write`). Absent: null, so older reports keep building. Present:
 * every interface rule is checked and anything malformed fails closed with a SITE_SPEND_* code.
 * The status is recomputed from the figures, never trusted on its own.
 */
function parseSpend(text, fail) {
  const blocks = [...text.matchAll(SPEND_BLOCK)];
  if (blocks.length === 0) return null;
  if (blocks.length > 1) {
    fail('SITE_SPEND_DUPLICATE', 'report has more than one <!-- hosting-spend --> block');
    return null;
  }
  let ok = true;
  const raw = {};
  for (const line of blocks[0][1].split('\n')) {
    if (line.trim() === '') continue;
    const match = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (!match || !SPEND_KEYS.includes(match[1])) {
      fail(
        'SITE_SPEND_KEY_UNKNOWN',
        `hosting-spend line ${JSON.stringify(line.trim())} is not a known key`,
      );
      ok = false;
    } else if (Object.hasOwn(raw, match[1])) {
      fail('SITE_SPEND_DUPLICATE', `hosting-spend block repeats "${match[1]}"`);
      ok = false;
    } else {
      raw[match[1]] = match[2].trim();
    }
  }
  for (const key of SPEND_KEYS) {
    if (typeof raw[key] !== 'string' || raw[key] === '') {
      fail('SITE_SPEND_KEY_MISSING', `hosting-spend block lacks "${key}"`);
      ok = false;
    }
  }
  if (!ok) return null;

  const invalid = (key, why) => {
    fail(
      'SITE_SPEND_VALUE_INVALID',
      `hosting-spend ${key} ${why} (found ${JSON.stringify(raw[key])})`,
    );
    ok = false;
  };
  for (const key of ['provider', 'project']) {
    if (raw[key] === 'none') invalid(key, 'must name the provider and the project');
  }
  if (!BUDGET.test(raw.budget_dollars) || cents(raw.budget_dollars) === 0) {
    invalid('budget_dollars', 'must be a positive whole number or a two-place decimal');
  }
  if (raw.enforcement !== 'monitored') invalid('enforcement', 'must be "monitored"');
  if (!SPEND_STATUSES.includes(raw.status)) {
    invalid('status', `must be one of ${SPEND_STATUSES.join(', ')}`);
  }
  for (const key of ['spent_dollars', 'projected_dollars']) {
    if (raw[key] !== 'none' && !DOLLARS.test(raw[key])) {
      invalid(key, 'must be "none" or dollars with exactly two decimal places');
    }
  }
  for (const key of ['period_start', 'period_end']) {
    if (raw[key] !== 'none' && !isCalendarDate(raw[key])) {
      invalid(key, 'must be "none" or a calendar date (YYYY-MM-DD)');
    }
  }
  const readAt = READ_AT.exec(raw.read_at);
  if (raw.read_at !== 'none' && !(readAt && isCalendarDate(readAt[1]))) {
    invalid('read_at', 'must be "none" or a UTC time (YYYY-MM-DDTHH:MMZ)');
  }
  if (!ok) return null;

  const readings = ['spent_dollars', 'projected_dollars', 'period_start', 'period_end', 'read_at'];
  if (raw.status === 'not-provisioned') {
    for (const key of readings) {
      if (raw[key] !== 'none') invalid(key, 'must be "none" while the status is not-provisioned');
    }
  } else {
    for (const key of readings.filter((key) => key !== 'projected_dollars')) {
      if (raw[key] === 'none') invalid(key, `is required while the status is ${raw.status}`);
    }
    if (ok && dayOf(raw.period_end) <= dayOf(raw.period_start)) {
      invalid('period_end', 'must be after period_start');
    }
    if (ok) {
      const budget = cents(raw.budget_dollars);
      const projected = raw.projected_dollars === 'none' ? null : cents(raw.projected_dollars);
      let expected = 'within-budget';
      if (cents(raw.spent_dollars) >= budget) expected = 'over-budget';
      else if (projected !== null && projected > budget) expected = 'projected-over';
      if (raw.status !== expected) invalid('status', `must be ${expected} for these figures`);
    }
  }
  if (!ok) return null;

  const dollars = (key) => (raw[key] === 'none' ? null : cents(raw[key]) / 100);
  const orNull = (key) => (raw[key] === 'none' ? null : raw[key]);
  return {
    provider: raw.provider,
    project: raw.project,
    budget: cents(raw.budget_dollars) / 100,
    enforcement: raw.enforcement,
    status: raw.status,
    spent: dollars('spent_dollars'),
    projected: dollars('projected_dollars'),
    periodStart: orNull('period_start'),
    periodEnd: orNull('period_end'),
    readAt: orNull('read_at'),
  };
}

/**
 * Parses the report text. Returns `{ model, findings }`; `model` is null whenever there is at
 * least one finding, so callers never render a partially valid report.
 */
export function parseReport(text) {
  const findings = [];
  const fail = (code, message, line) => {
    findings.push(line === undefined ? { code, message } : { code, message, line });
  };

  let tokens;
  try {
    tokens = tokenize(text);
  } catch (error) {
    if (error instanceof MarkdownError) {
      fail(error.code, error.message, error.line);
      return { model: null, findings };
    }
    throw error;
  }

  const hasTitle = tokens.length > 0 && tokens[0].type === 'heading' && tokens[0].depth === 1;
  if (!hasTitle) fail('SITE_TITLE_MISSING', 'report must begin with a level-1 heading');
  const title = hasTitle ? tokens[0].text : null;

  const claims = parseClaims(text, fail);
  const spend = parseSpend(text, fail);

  const preamble = [];
  const sections = [];
  const usedIds = new Set();
  let current = null;
  for (const token of tokens.slice(hasTitle ? 1 : 0)) {
    if (token.type === 'heading' && token.depth === 1) {
      fail('SITE_STRUCTURE_INVALID', 'only one level-1 heading is allowed', token.line);
      continue;
    }
    if (token.type === 'heading' && token.depth === 2) {
      current = makeSection(token, usedIds);
      sections.push(current);
      continue;
    }
    if (token.type === 'heading' && current === null) {
      fail(
        'SITE_STRUCTURE_INVALID',
        'sub-headings may only appear inside a level-2 section',
        token.line,
      );
      continue;
    }
    (current ? current.tokens : preamble).push(token);
  }

  for (const spec of REPORT_SECTIONS) {
    const matches = sections.filter((section) => section.key === spec.key);
    if (matches.length === 0) {
      fail('SITE_SECTION_MISSING', `report lacks the "${spec.title}" level-2 section`);
    } else if (matches.length > 1) {
      fail(
        'SITE_STRUCTURE_INVALID',
        `the "${spec.title}" section appears more than once`,
        matches[1].line,
      );
    }
  }

  const identityToken = preamble.find(
    (token) => token.type === 'table' && normalize(token.header[0]) === 'report identity',
  );
  let identity = [];
  if (!identityToken) {
    fail('SITE_IDENTITY_TABLE_MISSING', 'the preamble must contain the "Report identity" table');
  } else if (identityToken.header.length !== 2) {
    fail(
      'SITE_IDENTITY_TABLE_MISSING',
      'the "Report identity" table must have exactly two columns',
      identityToken.line,
    );
  } else {
    identity = identityToken.rows.map((row) => ({
      label: plainText(row.cells[0]),
      text: plainText(row.cells[1]),
      html: renderInline(row.cells[1], row.line),
    }));
    for (const required of REQUIRED_IDENTITY_ROWS) {
      if (!identity.some((row) => row.label.toLowerCase() === required.toLowerCase())) {
        fail(
          'SITE_IDENTITY_ROW_MISSING',
          `the "Report identity" table lacks the "${required}" row`,
          identityToken.line,
        );
      }
    }
  }

  const snapshot = sections.find((section) => section.key === 'snapshot');
  if (snapshot) {
    const table = snapshot.tokens.find(
      (token) => token.type === 'table' && token.header.length === 2,
    );
    if (table) snapshot.snapshotTable = table;
    else {
      fail(
        'SITE_SNAPSHOT_TABLE_MISSING',
        'the "Current Development Snapshot" section must contain a two-column table',
        snapshot.line,
      );
    }
  }

  const visuals =
    claims && identity.length > 0 ? deriveVisuals({ claims, identity, sections }, fail) : null;

  if (findings.length > 0) return { model: null, findings };
  return {
    model: { title, identity, identityToken, claims, spend, preamble, sections, visuals },
    findings,
  };
}
