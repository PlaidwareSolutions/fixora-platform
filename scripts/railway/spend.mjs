#!/usr/bin/env node
/**
 * FIX-DEP-001, decision D15 - Fixora Development's Railway spend against its monitored budget, and
 * the hosting-spend block and "Hosting spend" row of the progress report.
 *
 *   node scripts/railway/spend.mjs [--manifest <path>] [--root <dir>] [--write [<report>]]
 *
 * Exit codes: 0 not provisioned or within budget, 1 projected over or over budget, 2 usage error,
 * refusal, CLI failure or unreadable output.
 *
 * The budget is monitored, never enforced: Railway sets usage limits per workspace, and Fixora
 * Development shares its workspace with other clients' projects (D1). While the manifest's project
 * ID is `null` the status is `not-provisioned` and no CLI call is made. Otherwise two read-only
 * calls, in the repository root: `railway usage projects --workspace <id> --project <id> --json`
 * (the period-to-date dollars, before the workspace's included credit), which must name exactly the
 * manifest's workspace and project, and `railway list --json` for the project's `createdAt`. The
 * projection extrapolates the spend over the observed window (from the later of the billing period
 * start and the project's creation) to the period end, never below the spend, and only once 24 hours
 * have been observed.
 *
 * Status: `over-budget` when spent >= budget, `projected-over` when projected > budget, else
 * `within-budget`; dollars are compared as printed (to the cent). The output carries only Fixora
 * Development's figures and its services' totals by name: never another project, the workspace
 * total or name, raw CLI output or a variable value.
 *
 * `--write` replaces, in place, the one `<!-- hosting-spend ... -->` block and the one
 * "Hosting spend" row of section 1 of the report (by default
 * `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`), leaving every other byte as it was; it refuses
 * (exit 2) when either is missing or appears more than once. Running it twice changes nothing more.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createRunner } from './apply.mjs';
import {
  BUDGET_ENFORCEMENT,
  MANIFEST_PATH,
  checkBudget,
  manifestIds,
  missingIds,
} from './rules.mjs';

const TAG = 'railway-spend';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const REPORT_PATH = 'docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md';
export const PROVIDER = 'Railway';
export const STATUSES = Object.freeze([
  'not-provisioned',
  'within-budget',
  'projected-over',
  'over-budget',
]);

/** Below this much observed usage the spend is not extrapolated. */
export const MIN_OBSERVED_MS = 24 * 60 * 60 * 1000;

const BLOCK_OPEN = '<!-- hosting-spend';
const BLOCK_CLOSE = '-->';
const ROW_START = '| Hosting spend |';
const SECTION_HEADING = '## 1. Current Development Snapshot';

class Refusal extends Error {}

const wholeCents = (dollars) => Math.round(dollars * 100);
const cents = (dollars) => wholeCents(dollars) / 100;
const money = (dollars) => dollars.toFixed(2);
const budgetText = (dollars) => (Number.isInteger(dollars) ? String(dollars) : money(dollars));
const isoDate = (date) => date.toISOString().slice(0, 10);
const isoMinute = (date) => date.toISOString().slice(0, 16);

/**
 * The spend of one read, rounded to the cent, and its status. `spent`, `budget` in dollars; the
 * dates as `Date`. `projected` is `null` below 24 hours of observed usage.
 */
export function computeSpend({ project, budget, spent, periodStart, periodEnd, createdAt, now }) {
  const windowStart = Math.max(periodStart.getTime(), createdAt.getTime());
  const observed = now.getTime() - windowStart;
  const spentCents = cents(spent);
  let projected = null;
  if (observed >= MIN_OBSERVED_MS) {
    const remaining = Math.max(0, periodEnd.getTime() - now.getTime());
    projected = cents(Math.max(spent, spent + (spent / observed) * remaining));
  }
  // Compared in whole cents, as printed, so the site's own check of the block agrees.
  const budgetCents = wholeCents(budget);
  let status = 'within-budget';
  if (wholeCents(spentCents) >= budgetCents) status = 'over-budget';
  else if (projected !== null && wholeCents(projected) > budgetCents) status = 'projected-over';
  return {
    project,
    budget,
    status,
    spent: spentCents,
    projected,
    // floored, so a spend under the budget never reads 100%
    percent: Math.floor((wholeCents(spentCents) * 100) / budgetCents),
    periodStart: isoDate(periodStart),
    periodEnd: isoDate(periodEnd),
    readAt: isoMinute(now),
  };
}

/** The spend of a project that is not provisioned yet. */
export function notProvisioned(project, budget) {
  return {
    project,
    budget,
    status: 'not-provisioned',
    spent: null,
    projected: null,
    percent: null,
    periodStart: null,
    periodEnd: null,
    readAt: null,
  };
}

/** The machine-readable `<!-- hosting-spend ... -->` block of the progress report. */
export function formatBlock(spend) {
  const none = (value, format = String) => (value === null ? 'none' : format(value));
  return [
    BLOCK_OPEN,
    `provider: ${PROVIDER}`,
    `project: ${spend.project}`,
    `budget_dollars: ${budgetText(spend.budget)}`,
    `enforcement: ${BUDGET_ENFORCEMENT}`,
    `status: ${spend.status}`,
    `spent_dollars: ${none(spend.spent, money)}`,
    `projected_dollars: ${none(spend.projected, money)}`,
    `period_start: ${none(spend.periodStart)}`,
    `period_end: ${none(spend.periodEnd)}`,
    `read_at: ${none(spend.readAt, (value) => `${value}Z`)}`,
    BLOCK_CLOSE,
  ].join('\n');
}

/** The text of the report's "Hosting spend" row, without the table pipes. */
export function formatSpendText(spend) {
  const budget = `$${budgetText(spend.budget)}`;
  if (spend.status === 'not-provisioned') {
    return `${PROVIDER}, ${spend.project}: not provisioned yet. Budget ${budget} a month, monitored rather than a hard stop; refreshed from Railway at every delivery by \`node scripts/railway/spend.mjs --write\``;
  }
  const projection =
    spend.projected === null
      ? 'too early to project'
      : `on course for about $${money(spend.projected)}`;
  const read = `${spend.readAt.slice(0, 10)} ${spend.readAt.slice(11)} UTC`;
  const flag = {
    'projected-over': ' **Projected over budget.**',
    'over-budget': ' **Over budget.**',
  };
  return `${PROVIDER}, ${spend.project}: $${money(spend.spent)} of the ${budget} monthly budget (${String(spend.percent)}%) in the billing period ${spend.periodStart} to ${spend.periodEnd}; ${projection}; read ${read}. A monitored budget, not a hard stop; usage before the workspace's included credit.${flag[spend.status] ?? ''}`;
}

/** The report's "Hosting spend" row of section 1. */
export function formatRow(spend) {
  return `${ROW_START} ${formatSpendText(spend)} |`;
}

/** The indices of the lines satisfying `test`. */
const indicesOf = (lines, test) => lines.flatMap((line, index) => (test(line) ? [index] : []));

/**
 * The report with its hosting-spend block and its "Hosting spend" row replaced; every other line
 * unchanged. Throws when either is missing, appears more than once, the block is not closed, or the
 * row is outside section 1.
 */
export function writeReport(text, spend) {
  const lines = text.split('\n');
  const opens = indicesOf(lines, (line) => line === BLOCK_OPEN);
  if (opens.length !== 1) {
    throw new Refusal(
      `the report holds ${String(opens.length)} hosting-spend block(s); exactly one is required`,
    );
  }
  const close = lines.findIndex((line, index) => index > opens[0] && line === BLOCK_CLOSE);
  if (close === -1) throw new Refusal('the hosting-spend block of the report is not closed');
  const rows = indicesOf(lines, (line) => line.startsWith(ROW_START));
  if (rows.length !== 1) {
    throw new Refusal(
      `the report holds ${String(rows.length)} "Hosting spend" row(s); exactly one is required`,
    );
  }
  const heading = lines.indexOf(SECTION_HEADING);
  const next = lines.findIndex((line, index) => index > heading && line.startsWith('## '));
  if (heading === -1 || rows[0] < heading || (next !== -1 && rows[0] > next)) {
    throw new Refusal('the "Hosting spend" row is not in section 1 of the report');
  }
  lines[rows[0]] = formatRow(spend);
  lines.splice(opens[0], close - opens[0] + 1, ...formatBlock(spend).split('\n'));
  return lines.join('\n');
}

/** Calls the runner and parses JSON stdout in memory; a failure refuses without the output. */
function readJson(runner, args, label) {
  const result = runner(args);
  if (result.status !== 0) throw new Refusal(`${label} exited ${String(result.status)}`);
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Refusal(`${label} returned output that is not JSON`);
  }
}

/** A `Date` from an RFC 3339 string, or a refusal naming the field (never its value). */
function dateOf(value, field) {
  const date = typeof value === 'string' ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) throw new Refusal(`${field} is not a timestamp`);
  return date;
}

/** Reads Fixora Development's usage and creation time: two read-only calls. */
function readUsage(runner, ids) {
  const usage = readJson(
    runner,
    ['usage', 'projects', '--workspace', ids.workspace, '--project', ids.project, '--json'],
    'railway usage projects',
  );
  if (usage?.workspace?.id !== ids.workspace || usage?.project?.id !== ids.project) {
    throw new Refusal(
      "railway usage projects names another workspace or project than the manifest's; nothing is reported",
    );
  }
  const spent = usage.currentUsageDollars;
  if (typeof spent !== 'number' || !Number.isFinite(spent) || spent < 0) {
    throw new Refusal('railway usage projects holds no period-to-date dollars');
  }
  const periodStart = dateOf(usage.billingPeriod?.start, 'the billing period start');
  const periodEnd = dateOf(usage.billingPeriod?.end, 'the billing period end');
  if (periodEnd <= periodStart) throw new Refusal('the billing period ends before it starts');
  const listed = usage.services ?? [];
  if (!Array.isArray(listed)) throw new Refusal('railway usage projects services is not a list');
  const services = listed.map((service) => {
    if (typeof service?.name !== 'string' || !Number.isFinite(service?.totalDollars)) {
      throw new Refusal('railway usage projects holds a service without a name or total');
    }
    return { name: service.name, total: cents(service.totalDollars) };
  });

  const projects = readJson(runner, ['list', '--json'], 'railway list');
  if (!Array.isArray(projects)) throw new Refusal('railway list is not a list');
  const entry = projects.find((project) => project?.id === ids.project);
  if (entry === undefined) throw new Refusal("railway list does not hold the manifest's project");
  const createdAt = dateOf(entry.createdAt, "the project's createdAt");
  return { spent, periodStart, periodEnd, createdAt, services };
}

/** A service name as printed: Railway's characters only, anything else withheld. */
const shownName = (name) => (/^[\w.-]{1,64}$/.test(name) ? name : '(unnamed service)');

function printSpend(spend, services, out) {
  const budget = `$${budgetText(spend.budget)}`;
  if (spend.status === 'not-provisioned') {
    out(`${TAG} ${spend.project}: not provisioned yet (no project ID); no Railway call made`);
    out(`${TAG} budget ${budget} a month, ${BUDGET_ENFORCEMENT}`);
  } else {
    out(
      `${TAG} ${spend.project}: $${money(spend.spent)} of the ${budget} monthly budget (${String(spend.percent)}%), billing period ${spend.periodStart} to ${spend.periodEnd}`,
    );
    out(
      spend.projected === null
        ? `${TAG} projection: too early (under 24 hours of usage observed)`
        : `${TAG} projection: about $${money(spend.projected)} by ${spend.periodEnd}`,
    );
    const sorted = [...services].sort((a, b) => a.name.localeCompare(b.name));
    for (const service of sorted) {
      out(`${TAG} service ${shownName(service.name)}: $${money(service.total)}`);
    }
    out(`${TAG} read ${spend.readAt.slice(0, 10)} ${spend.readAt.slice(11)} UTC`);
  }
  out(`${TAG} status: ${spend.status}`);
}

/**
 * `--write` takes an optional report path: alone (last, or before another option) it names the
 * progress report.
 */
function withReportDefault(argv) {
  return argv.flatMap((arg, index) =>
    arg === '--write' && (index === argv.length - 1 || argv[index + 1].startsWith('--'))
      ? [arg, REPORT_PATH]
      : [arg],
  );
}

/**
 * Reads the spend, prints it and, with `--write`, writes it into the report; returns the exit code.
 * `runner` is the CLI, `manifest` an already parsed manifest and `now` the read time (injected by
 * the tests), `out` the only output channel.
 */
export function main(
  argv,
  { runner: injectedRunner, out = console.log, root = REPO_ROOT, manifest: injected, now } = {},
) {
  let parsed;
  try {
    parsed = parseArgs({
      args: withReportDefault(argv),
      options: {
        manifest: { type: 'string' },
        root: { type: 'string' },
        write: { type: 'string' },
        now: { type: 'string' },
      },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    out(`${TAG} ERROR usage: spend.mjs [--manifest <path>] [--root <dir>] [--write [<report>]]`);
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  let manifest;
  try {
    manifest =
      injected === undefined
        ? JSON.parse(readFileSync(resolve(base, parsed.values.manifest ?? MANIFEST_PATH), 'utf8'))
        : structuredClone(injected);
  } catch {
    out(`${TAG} ERROR the manifest cannot be read as JSON`);
    return 2;
  }
  try {
    const readAt =
      parsed.values.now === undefined ? (now ?? new Date()) : new Date(parsed.values.now);
    if (Number.isNaN(readAt.getTime())) throw new Refusal('--now is not a timestamp');
    if (checkBudget(manifest).length > 0) {
      throw new Refusal('the manifest carries no valid monitored budget (D1, D15)');
    }
    const budget = manifest.budget.monthlyDollars;
    const project = manifest?.project?.name;
    if (typeof project !== 'string' || project === '') {
      throw new Refusal('the manifest names no project');
    }
    const ids = manifestIds(manifest);
    const missing = missingIds(manifest);
    let spend;
    let services = [];
    if (missing.includes('project')) {
      spend = notProvisioned(project, budget);
    } else {
      if (missing.includes('workspace'))
        throw new Refusal("the manifest's workspace ID is not set");
      const usage = readUsage(injectedRunner ?? createRunner(base), ids);
      services = usage.services;
      spend = computeSpend({ project, budget, now: readAt, ...usage });
    }
    printSpend(spend, services, out);
    if (parsed.values.write !== undefined) {
      const path = resolve(base, parsed.values.write);
      let text;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        throw new Refusal('the report cannot be read');
      }
      const updated = writeReport(text, spend);
      if (updated === text) {
        out(`${TAG} report already current`);
      } else {
        try {
          writeFileSync(path, updated);
        } catch {
          throw new Refusal('the report cannot be written');
        }
        out(`${TAG} report updated: hosting-spend block and "Hosting spend" row`);
      }
    }
    return spend.status === 'projected-over' || spend.status === 'over-budget' ? 1 : 0;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    out(`${TAG} REFUSED ${error.message}`);
    return 2;
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) process.exitCode = main(process.argv.slice(2));
