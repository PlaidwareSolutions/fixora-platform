#!/usr/bin/env node
/**
 * FIX-PROD-007 Part 1 - the release gate check (plan `docs/implementation/FIX-PROD-007-plan.md`).
 *
 *   node scripts/release-gates/check.mjs [--json] [--root <dir>]
 *
 * Searches the code and the Production configuration of the checked tree for every gate that still
 * refuses and every placeholder that is still unset, and compares what it finds with
 * `register.json` and with the paid-pilot readiness checklist. Read only: it opens files of the tree
 * and nothing else, and loads one of them, the retention registry: a list of data that imports
 * nothing. It contacts nothing, starts no process, reads no environment variable and prints
 * no code line and no value, only files, lines, setting names and the register's own words.
 *
 * Exit 0: nothing blocks. Exit 1: a gate is open, a find is not in the register, a register entry
 * matches nothing, or the checklist disagrees. Exit 2: something it needs could not be read. It
 * decides nothing: only the owner signs go or no-go (OD-W11-13).
 */
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  RULES,
  detectBaseline,
  detectConfig,
  detectMissing,
  detectSource,
  detectToolLists,
  detectUnproven,
} from './detect.mjs';
import { UNPROVEN_CASES_PATH, unprovenCaseNames } from '../unproven-payment-cases.mjs';

export const REGISTER_PATH = 'scripts/release-gates/register.json';
export const CHECKLIST_PATH = 'docs/execution/wave-11/paid-pilot-readiness-checklist.md';
export const SOURCE_ROOTS = Object.freeze(['apps', 'domains', 'platform', 'packages']);
export const CONFIG_PATHS = Object.freeze({
  railway: 'deploy/railway/production.json',
  staging: 'deploy/railway/staging.json',
  cloudflare: 'deploy/cloudflare/production.json',
  r2: 'deploy/cloudflare/r2/production.json',
  baseline: 'platform/security/edge/baseline.json',
  promotions: 'deploy/railway/promotions/production',
  unproven: UNPROVEN_CASES_PATH,
});

/** The classes of the register (plan D-4). Only a `gate` holds the pilot back by being found. */
export const CLASSES = Object.freeze(['gate', 'permanent', 'protection', 'outside', 'neutral']);

/** The two refusals outline section 5 says are never lifted. No other entry may use the class. */
export const PERMANENT_FILES = Object.freeze([
  'apps/ai-worker/src/bootstrap.ts',
  'apps/ai-worker/src/analysis/real-provider/controlled-run.ts',
]);

const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'e2e',
  'fixtures',
  'generated',
  'test-support',
  '__tests__',
]);
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE = /\.(?:test|spec|test-support|integration|d)\.[^/]+$|(?:^|\/)testing\.ts$/;

/** Something the check needs is missing or unreadable: exit 2, never "no findings". */
export class CheckError extends Error {}

function walk(root, directory, accept) {
  let entries;
  try {
    entries = readdirSync(join(root, directory), { withFileTypes: true });
  } catch {
    throw new CheckError(`${directory}/ cannot be read`);
  }
  return entries
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        const skipped = SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith('.');
        return skipped ? [] : walk(root, path, accept);
      }
      return entry.isFile() && accept(path) ? [path] : [];
    });
}

function read(root, path) {
  try {
    return readFileSync(join(root, path), 'utf8');
  } catch {
    throw new CheckError(`${path} cannot be read`);
  }
}

function readJson(root, path) {
  const text = read(root, path);
  try {
    return JSON.parse(text);
  } catch {
    // the parser's own message can quote the file
    throw new CheckError(`${path} is not valid JSON`);
  }
}

/** The unproven payment cases. A list that is not sound is exit 2: it could hide a case. */
function readUnproven(root) {
  const list = readJson(root, CONFIG_PATHS.unproven);
  try {
    return unprovenCaseNames(list);
  } catch (error) {
    throw new CheckError(`${CONFIG_PATHS.unproven} is not sound: it ${error.message}`);
  }
}

/** Everything in the tree that looks like a gate: source finds (with `text`) and settings (`path`). */
export function findAll(root) {
  const isSource = (path) => SOURCE_FILE.test(path) && !TEST_FILE.test(path);
  const source = SOURCE_ROOTS.flatMap((directory) => {
    const files = walk(root, directory, isSource);
    if (files.length === 0) throw new CheckError(`${directory}/ holds no source file`);
    return files.flatMap((file) => detectSource(file, read(root, file)));
  });
  const tools = walk(
    root,
    'scripts',
    (path) => isSource(path) && !path.startsWith('scripts/release-gates/'),
  ).flatMap((file) => detectToolLists(file, read(root, file)));

  const railway = readJson(root, CONFIG_PATHS.railway);
  const settings = [
    ...detectConfig(CONFIG_PATHS.railway, railway),
    ...detectMissing(CONFIG_PATHS.railway, railway, readJson(root, CONFIG_PATHS.staging)),
    ...detectConfig(CONFIG_PATHS.cloudflare, readJson(root, CONFIG_PATHS.cloudflare)),
    ...detectConfig(CONFIG_PATHS.r2, readJson(root, CONFIG_PATHS.r2)),
    ...detectBaseline(CONFIG_PATHS.baseline, readJson(root, CONFIG_PATHS.baseline)),
    ...detectUnproven(CONFIG_PATHS.unproven, readUnproven(root)),
  ];
  const approvals = walk(root, CONFIG_PATHS.promotions, (path) => path.endsWith('.json'));
  if (approvals.length === 0) {
    settings.push({
      file: CONFIG_PATHS.promotions,
      path: 'approval',
      rules: ['config-missing'],
    });
  }
  return { source: [...source, ...tools], settings };
}

const isText = (value) => typeof value === 'string' && value.trim() !== '';

/** The register's own mistakes, as sentences. An unsound register is exit 2: it can hide a gate. */
export function registerProblems(register) {
  const problems = [];
  const entries = Array.isArray(register?.entries) ? register.entries : [];
  if (entries.length === 0) problems.push('entries is empty');
  const ids = new Set();
  const seen = new Set();
  for (const entry of entries) {
    const id = String(entry?.id);
    if (!/^(?:RG|PM|PR|OUT|N)-\d{2}$/.test(id)) problems.push(`${id}: not a register id`);
    if (ids.has(id)) problems.push(`${id}: used twice`);
    ids.add(id);
    if (!CLASSES.includes(entry?.class)) problems.push(`${id}: unknown class`);
    if ((entry?.class === 'gate') !== id.startsWith('RG-')) {
      problems.push(`${id}: only a gate has an RG id, and every gate has one`);
    }
    if (!isText(entry?.title) || !isText(entry?.why)) problems.push(`${id}: needs title and why`);
    if (entry?.class === 'gate' && (!isText(entry?.who) || !isText(entry?.stage))) {
      problems.push(`${id}: a gate names who acts and which stage it holds back`);
    }
    const sites = [...(entry?.code ?? []), ...(entry?.settings ?? [])];
    if (sites.length === 0) problems.push(`${id}: matches nothing`);
    if (entry?.class === 'gate' && !sites.some((site) => site.support !== true)) {
      problems.push(`${id}: every site is only support, so it could never be open`);
    }
    for (const site of sites) {
      const key = JSON.stringify([site.file, site.text ?? site.path]);
      if (!isText(site.file) || !isText(site.text ?? site.path)) {
        problems.push(`${id}: a site needs a file and a text or path`);
      } else if (seen.has(key)) problems.push(`${id}: a site of ${site.file} is registered twice`);
      seen.add(key);
      if (entry?.class === 'permanent' && !PERMANENT_FILES.includes(site.file)) {
        problems.push(`${id}: ${site.file} is not a permanent refusal of outline section 5`);
      }
    }
  }
  const named = register?.deferredClasses;
  if (
    named !== undefined &&
    !(
      entries.some(({ id, class: kind }) => id === named?.entry && kind === 'gate') &&
      isText(named.file) &&
      Array.isArray(named.ids) &&
      named.ids.length > 0 &&
      named.ids.every(isText) &&
      new Set(named.ids).size === named.ids.length
    )
  ) {
    problems.push('deferredClasses needs a gate, a file and a list of different ids');
  }
  return problems;
}

/** `services[*].region` matches one name in the brackets, nothing else. */
function pathMatcher(pattern) {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.[\]\\^$+?(){}|]/g, '\\$&'))
    .join('[^\\].]+');
  return new RegExp(`^${source}$`);
}

/** The ids of the record types without a decided keeping period, as the retention registry has them (loaded once in a process). */
function readDeferredClasses(root, file) {
  let classes;
  try {
    classes = createRequire(import.meta.url)(resolve(root, file)).RETENTION_CLASSES;
  } catch {
    classes = undefined;
  }
  if (!Array.isArray(classes) || classes.length === 0 || !classes.every(({ id }) => isText(id))) {
    throw new CheckError(`${file} cannot be read as the retention registry`);
  }
  if (new Set(classes.map(({ id }) => id)).size !== classes.length) {
    throw new CheckError(`${file} names a record type twice`);
  }
  return classes.filter(({ status }) => status === 'deferred').map(({ id }) => id);
}

/**
 * The record types by name. Their lines (`status: 'deferred',`) are equal, so the count of a site
 * cannot tell one from another, and a helper writes many of them with a single line: a period decided
 * for one while another is left open would pass unseen.
 */
function compareDeferred(root, named) {
  if (named === undefined) return { unregistered: [], stale: [] };
  const { entry, file, ids } = named;
  const now = readDeferredClasses(root, file);
  return {
    unregistered: now
      .filter((id) => !ids.includes(id))
      .map((id) => ({ file, path: `class ${id}`, rules: ['deferred'] })),
    stale: ids
      .filter((id) => !now.includes(id))
      .map((id) => ({ id: entry, file, path: `class ${id}` })),
  };
}

/** Compares what was found with the register. */
export function compare({ source, settings }, register) {
  const unregistered = [];
  const stale = [];
  const states = new Map(
    register.entries.map((entry) => [entry.id, { entry, found: [], open: false }]),
  );

  const byText = new Map();
  for (const find of source) {
    const key = JSON.stringify([find.file, find.text]);
    byText.set(key, [...(byText.get(key) ?? []), find]);
  }
  const takenPaths = new Set();
  for (const state of states.values()) {
    const hold = (site, finds) => {
      state.found.push(...finds);
      if (finds.length > 0 && site.support !== true) state.open = true;
    };
    for (const site of state.entry.code ?? []) {
      const key = JSON.stringify([site.file, site.text]);
      const finds = byText.get(key) ?? [];
      const expected = site.count ?? 1;
      byText.delete(key);
      hold(site, finds);
      if (finds.length > expected) {
        // which of the equal lines is the new one cannot be told: each is named
        unregistered.push(...finds.map((find) => ({ ...find, copies: finds.length - expected })));
      } else if (finds.length < expected) {
        stale.push({ id: state.entry.id, file: site.file, missing: expected - finds.length });
      }
    }
    for (const site of state.entry.settings ?? []) {
      const matcher = pathMatcher(site.path);
      const finds = settings.filter((find) => find.file === site.file && matcher.test(find.path));
      for (const find of finds) takenPaths.add(JSON.stringify([find.file, find.path]));
      hold(site, finds);
      if (finds.length === 0) stale.push({ id: state.entry.id, file: site.file, path: site.path });
    }
  }
  for (const finds of byText.values()) unregistered.push(...finds);
  unregistered.push(
    ...settings.filter((find) => !takenPaths.has(JSON.stringify([find.file, find.path]))),
  );
  return { states: [...states.values()], unregistered, stale };
}

const cellsOf = (line) => line.split(/(?<!\\)\|/).map((cell) => cell.trim());
const STATE = /^(?:met|blocking|not checked|waived in writing|adopted by the lead)$/i;
const COUNTED = Object.freeze(['met', 'blocking', 'not checked', 'adopted by the lead']);

/** The rows of the checklist's gate table: `| RG-nn | ... | state | ... |`. */
export function checklistRows(markdown) {
  const rows = new Map();
  for (const line of markdown.split('\n')) {
    const cells = cellsOf(line);
    if (!/^RG-\d{2}$/.test(cells[1] ?? '')) continue;
    const state = cells.find((cell) =>
      /^(?:met|blocking|not checked|waived in writing)$/i.test(cell),
    );
    rows.set(cells[1], [...(rows.get(cells[1]) ?? []), state?.toLowerCase()]);
  }
  return rows;
}

/** Where the checklist and the code disagree, as sentences. */
export function checklistDrift(rows, states) {
  const drift = [];
  const gates = new Map(
    states.filter(({ entry }) => entry.class === 'gate').map((state) => [state.entry.id, state]),
  );
  for (const [id, { open }] of gates) {
    const found = rows.get(id) ?? [];
    if (found.length === 0) drift.push(`${id} has no row in the checklist`);
    else if (found.length > 1)
      drift.push(`${id} has ${String(found.length)} rows in the checklist`);
    else if (found[0] === undefined) drift.push(`${id} has no state in the checklist`);
    else if (open && found[0] === 'met') {
      drift.push(`${id} is marked met in the checklist and is still open in the code`);
    } else if (!open && found[0] === 'blocking') {
      drift.push(`${id} is marked blocking in the checklist and is no longer found in the code`);
    }
  }
  for (const id of rows.keys()) {
    if (!gates.has(id)) drift.push(`${id} is in the checklist and not in the register`);
  }
  return drift;
}

/** How often each entry that is not a gate has a row of its own (checklist section 14). */
export function otherRows(markdown) {
  const rows = new Map();
  for (const line of markdown.split('\n')) {
    const id = cellsOf(line)[1] ?? '';
    if (/^(?:PM|PR|OUT|N)-\d{2}$/.test(id)) rows.set(id, (rows.get(id) ?? 0) + 1);
  }
  return rows;
}

/**
 * Nothing leaves the count unseen: every entry that is not a gate has one row in the checklist too,
 * and a refusal by environment is never called neutral.
 */
export function otherDrift(rows, states) {
  const drift = [];
  const others = states.filter(({ entry }) => entry.class !== 'gate');
  for (const { entry, found } of others) {
    const count = rows.get(entry.id) ?? 0;
    if (count === 0) drift.push(`${entry.id} has no row in the checklist`);
    else if (count > 1) drift.push(`${entry.id} has ${String(count)} rows in the checklist`);
    if (entry.class !== 'neutral') continue;
    for (const { file, line, rules, refuses } of found) {
      if (refuses && rules.includes('environment')) {
        drift.push(`${entry.id} is neutral, and ${file}:${String(line)} refuses by environment`);
      }
    }
  }
  const known = new Set(others.map(({ entry }) => entry.id));
  for (const id of rows.keys()) {
    if (!known.has(id)) drift.push(`${id} is in the checklist and not in the register`);
  }
  return drift;
}

/** The checklist's own totals against its rows: one count line in each section, one in section 1. */
export function countDrift(markdown) {
  const drift = [];
  const total = Object.fromEntries(COUNTED.map((state) => [state, 0]));
  const same = (stated, counted) =>
    COUNTED.every((state) => (stated[state] ?? 0) === counted[state]);
  const words = (counted) =>
    COUNTED.map((state) => `${String(counted[state])} ${state}`).join(', ');
  const sections = markdown.split(/^(?=## )/m).filter((section) => section.startsWith('## '));
  for (const section of sections) {
    const counted = Object.fromEntries(COUNTED.map((state) => [state, 0]));
    for (const line of section.split('\n')) {
      const state = cellsOf(line).find((cell) => STATE.test(cell));
      if (line.startsWith('|') && state !== undefined) counted[state.toLowerCase()] += 1;
    }
    if (COUNTED.every((state) => counted[state] === 0)) continue;
    for (const state of COUNTED) total[state] += counted[state];
    const [title] = section.split('\n');
    const line =
      /^(\d+) met, (\d+) blocking, (\d+) not checked(?:, (\d+) adopted by the lead)?\.$/m.exec(
        section,
      );
    const stated = Object.fromEntries(
      COUNTED.map((state, index) => [state, Number(line?.[index + 1] ?? 0)]),
    );
    if (line === null || !same(stated, counted)) {
      drift.push(`the count of "${title.slice(3)}" is wrong: its rows are ${words(counted)}`);
    }
  }
  if (sections.length === 0) return drift;
  const line =
    /Of the (\d+) lines below, \*\*(\d+) are met, (\d+) are blocking and (\d+) were not checked\*\*\. Another (\d+) /.exec(
      markdown,
    );
  const [all, ...rest] = (line ?? []).slice(1).map(Number);
  const stated = Object.fromEntries(COUNTED.map((state, index) => [state, rest[index]]));
  const sum = COUNTED.reduce((before, state) => before + total[state], 0);
  if (!same(stated, total) || all !== sum) {
    drift.push(`the total of section 1 is wrong: the rows are ${words(total)}`);
  }
  return drift;
}

/** The whole check over one tree. Throws `CheckError` when it cannot read what it needs. */
export function runCheck(root) {
  const register = readJson(root, REGISTER_PATH);
  const problems = registerProblems(register);
  if (problems.length > 0) {
    throw new CheckError(`${REGISTER_PATH} is not sound: ${problems.join('; ')}`);
  }
  const { states, ...compared } = compare(findAll(root), register);
  const deferred = compareDeferred(root, register.deferredClasses);
  const unregistered = [...compared.unregistered, ...deferred.unregistered];
  const stale = [...compared.stale, ...deferred.stale];
  const checklist = read(root, CHECKLIST_PATH);
  const drift = [
    ...checklistDrift(checklistRows(checklist), states),
    ...otherDrift(otherRows(checklist), states),
    ...countDrift(checklist),
  ];
  const open = states.filter(({ entry, open: isOpen }) => entry.class === 'gate' && isOpen);
  const blocked = open.length + unregistered.length + stale.length + drift.length > 0;
  return { states, open, unregistered, stale, drift, blocked };
}

const where = (find) =>
  find.path === undefined ? `${find.file}:${String(find.line)}` : `${find.file} ${find.path}`;
const meaning = (find) => find.rules.map((rule) => RULES[rule]).join('; ');

export function report(result) {
  const lines = ['Release gate check (FIX-PROD-007). Read only; it decides nothing.', ''];
  const section = (title, items) => {
    lines.push(`${title}: ${String(items.length)}`);
    lines.push(...items.flat(), '');
  };
  const places = (finds) => {
    const shown = finds.slice(0, 3).map((find) => `       ${where(find)}`);
    const rest = finds.length - shown.length;
    return rest > 0 ? [...shown, `       and ${String(rest)} more`] : shown;
  };
  section(
    'STILL BLOCKING',
    result.open.map(({ entry, found }) => [
      `  ${entry.id}  ${entry.title}`,
      `       holds back: ${entry.stage}. Who acts: ${entry.who}`,
      ...places(found),
    ]),
  );
  section(
    'NOT IN THE REGISTER (new since it was written; register each one or remove it)',
    result.unregistered.map((find) => [
      `  ${where(find)}`,
      `       ${meaning(find)}${find.copies === undefined ? '' : `; copies above the registered count: ${String(find.copies)}`}`,
    ]),
  );
  section(
    'REGISTERED AND NO LONGER FOUND (update the register and the checklist)',
    result.stale.map(({ id, file, path }) => [
      `  ${id}  ${file}${path === undefined ? '' : ` ${path}`}`,
    ]),
  );
  section(
    'CHECKLIST AND CODE DISAGREE',
    result.drift.map((sentence) => [`  ${sentence}`]),
  );
  const of = (name) => result.states.filter(({ entry }) => entry.class === name);
  section(
    'Permanent refusals (outline section 5; never lifted, not counted)',
    of('permanent').map(({ entry }) => [`  ${entry.id}  ${entry.title}`]),
  );
  section(
    'Protections (stricter in Production on purpose; not counted)',
    of('protection').map(({ entry }) => [`  ${entry.id}  ${entry.title}`]),
  );
  section(
    'The repository cannot show these; a person checks them (not counted)',
    of('outside').map(({ entry, found }) => [
      `  ${entry.id}  ${entry.title} (${String(found.length)})`,
    ]),
  );
  lines.push(
    result.blocked
      ? `RESULT: BLOCKED. ${String(result.open.length)} gates still open, ${String(result.unregistered.length)} unregistered, ${String(result.stale.length)} stale, ${String(result.drift.length)} disagreements.`
      : 'RESULT: no gate found in the repository. This is not a go: the owner signs (OD-W11-13).',
  );
  return lines.join('\n');
}

/** The same facts for a program: ids, places and counts, never a code line. */
export function toJson(result) {
  const place = ({ file, line, path, rules }) => ({ file, line, path, rules });
  return {
    blocked: result.blocked,
    open: result.open.map(({ entry, found }) => ({
      id: entry.id,
      title: entry.title,
      stage: entry.stage,
      who: entry.who,
      found: found.map(place),
    })),
    unregistered: result.unregistered.map(place),
    stale: result.stale,
    drift: result.drift,
    notCounted: result.states
      .filter(({ entry }) => ['permanent', 'protection', 'outside'].includes(entry.class))
      .map(({ entry, found }) => ({
        id: entry.id,
        class: entry.class,
        title: entry.title,
        found: found.map(place),
      })),
  };
}

export function main(argv, io) {
  const usage = 'usage: check.mjs [--json] [--root <dir>]';
  let json = false;
  let root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--json') json = true;
    else if (argv[index] === '--root' && argv[index + 1] !== undefined) {
      root = resolve(argv[index + 1]);
      index += 1;
    } else {
      io.stderr(usage);
      return 2;
    }
  }
  try {
    const result = runCheck(root);
    io.stdout(json ? JSON.stringify(toJson(result), null, 2) : report(result));
    return result.blocked ? 1 : 0;
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    io.stderr(`release-gates: the check could not run: ${error.message}`);
    return 2;
  }
}

const entry = process.argv[1];
if (entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), {
    stdout: (text) => console.log(text),
    stderr: (text) => console.error(text),
  });
}
