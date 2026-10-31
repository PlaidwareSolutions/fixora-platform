/**
 * Structural model of the co-founder progress report (governance tooling, see README.md).
 *
 * Reads docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md into the shape the site needs: the
 * title, the "Report identity" table, the machine-readable claims block (parsed by the same
 * function progress-metrics.mjs uses, so there is one claims format), the level-2 sections in
 * document order, and the derived visuals (derive.mjs) read from the report's own tables. It
 * validates only what the site relies on and fails closed with stable SITE_* codes; nothing
 * here reads git, the environment or the network.
 */
import { parseReportClaims } from '../progress-metrics.mjs';
import { deriveVisuals } from './derive.mjs';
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
    { key: 'dashboard', title: 'Executive Development Dashboard' },
    { key: 'snapshot', title: 'Current Development Snapshot' },
    { key: 'recent', title: 'Recent and Upcoming Requirements' },
    { key: 'roadmap', title: 'Full Development Roadmap', prefix: true },
    { key: 'waveDetail', title: 'Current Wave Detail', prefix: true },
    { key: 'completed', title: 'Completed Work' },
    { key: 'current', title: 'Current Development' },
    { key: 'upcoming', title: 'Upcoming Work' },
    { key: 'decisions', title: 'Key Architecture and Product Decisions' },
    { key: 'founderDecisions', title: 'Founder Decisions Required' },
    { key: 'risks', title: 'Risks, Blockers and Dependencies' },
    { key: 'metrics', title: 'Development Metrics' },
    { key: 'changeLog', title: 'Progress Change Log' },
  ].map(Object.freeze),
);

const REQUIREMENT_ID = /^FIX-[A-Z]+-\d+$/;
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
    model: { title, identity, identityToken, claims, preamble, sections, visuals },
    findings,
  };
}
