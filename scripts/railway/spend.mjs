#!/usr/bin/env node
/**
 * FIX-DEP-001, decision D15 - Fixora's Railway spend against its monitored budget, and the
 * hosting-spend block and "Hosting spend" row of the progress report. FIX-DEP-002 D9: one budget may
 * be shared by several projects (`budget.shared` names their environments, identically in each
 * manifest), and the readout is then the sum over them.
 *
 *   node scripts/railway/spend.mjs [--environment <name> | --manifest <path>] [--root <dir>]
 *                                  [--write [<report>]]
 *
 * Exit codes: 0 not provisioned or within budget, 1 projected over or over budget, 2 usage error,
 * refusal, CLI failure or unreadable output.
 *
 * The budget is monitored, never enforced: Railway sets usage limits per workspace, and Fixora's
 * projects share their workspace with other clients' projects (D1). The manifest read (Development's
 * unless named) gives the budget; each environment of its `budget.shared` list is read from
 * `deploy/railway/<environment>.json`, and every one must carry the same budget. A project whose ID
 * is `null` adds nothing and is named as not provisioned; while none is provisioned the status is
 * `not-provisioned` and no CLI call is made. Otherwise read-only calls, in the repository root (no
 * link is needed): one `railway usage projects --workspace <id> --project <id> --json` per
 * provisioned project (the period-to-date dollars, before the workspace's included credit), each
 * refused unless it names exactly that manifest's workspace and project, and one
 * `railway list --json` for each project's `createdAt`. Each project's spend is projected over its
 * own observed window (from the later of the billing period start and the project's creation) to
 * the period end, never below its spend, and only once 24 hours have been observed; the figures are
 * summed, and the projection stays `none` until every provisioned project has one.
 *
 * Status: `over-budget` when spent >= budget, `projected-over` when projected > budget, else
 * `within-budget`; dollars are compared as printed (to the cent). The output carries only the
 * budget's projects' figures and their services' totals by project and name: never another
 * project, the workspace total or name, raw CLI output or a variable value.
 *
 * `--write` replaces, in place, the one `<!-- hosting-spend ... -->` block and the one
 * "Hosting spend" row of section 1 of the report (by default
 * `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`), leaving every other byte as it was; it refuses
 * (exit 2) when either is missing or appears more than once. Running it twice changes nothing more.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createRunner } from './apply.mjs';
import {
  BUDGET_ENFORCEMENT,
  RAILWAY_ENVIRONMENTS,
  budgetEnvironments,
  checkBudget,
  manifestIds,
  manifestPathOf,
  missingIds,
  sameBudget,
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
 * The status and percentage of a spend already rounded to the cent. Compared in whole cents, as
 * printed, so the site's own check of the block agrees.
 */
function judge(budget, spent, projected) {
  const budgetCents = wholeCents(budget);
  let status = 'within-budget';
  if (wholeCents(spent) >= budgetCents) status = 'over-budget';
  else if (projected !== null && wholeCents(projected) > budgetCents) status = 'projected-over';
  // floored, so a spend under the budget never reads 100%
  return { status, percent: Math.floor((wholeCents(spent) * 100) / budgetCents) };
}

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
  return {
    project,
    budget,
    ...judge(budget, spentCents, projected),
    spent: spentCents,
    projected,
    periodStart: isoDate(periodStart),
    periodEnd: isoDate(periodEnd),
    readAt: isoMinute(now),
  };
}

/** Names as one phrase: `A`, `A and B`, `A, B and C`. */
const phrase = (names) =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** An environment as the row's split names it: `Development`, `Staging`. */
const environmentLabel = (environment) =>
  `${environment.slice(0, 1).toUpperCase()}${environment.slice(1)}`;

/**
 * The spend of one shared budget (FIX-DEP-002 D9). `projects` is `[{ project, environment, usage }]`
 * in the budget's order, `usage` the read of a provisioned project (as `computeSpend` takes it) or
 * `null`. Each provisioned project is projected over its own window and the figures summed; the
 * projection is `null` until every provisioned one has one. Nothing provisioned is not-provisioned.
 * Every provisioned project must report the same billing period (Railway bills per workspace).
 * `parts` keeps each project's own spend for the row's split.
 */
export function computeSharedSpend({ budget, projects, now }) {
  const project = phrase(projects.map((entry) => entry.project));
  const each = projects.map((entry) => ({
    ...entry,
    spend:
      entry.usage === null
        ? null
        : computeSpend({ project: entry.project, budget, now, ...entry.usage }),
  }));
  const parts = each.map((entry) => ({
    project: entry.project,
    environment: entry.environment,
    spent: entry.spend?.spent ?? null,
  }));
  const read = each.filter((entry) => entry.spend !== null).map((entry) => entry.spend);
  if (read.length === 0) return { ...notProvisioned(project, budget), parts };
  const periods = new Set(read.map((spend) => `${spend.periodStart} ${spend.periodEnd}`));
  if (periods.size > 1) {
    throw new Refusal("the projects' billing periods differ; nothing is reported");
  }
  const spent = cents(read.reduce((sum, spend) => sum + spend.spent, 0));
  const projected = read.some((spend) => spend.projected === null)
    ? null
    : cents(read.reduce((sum, spend) => sum + spend.projected, 0));
  return {
    project,
    budget,
    ...judge(budget, spent, projected),
    spent,
    projected,
    periodStart: read[0].periodStart,
    periodEnd: read[0].periodEnd,
    readAt: isoMinute(now),
    parts,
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
  // A shared budget splits the sum by project (FIX-DEP-002 D9): `Development $a, Staging $b`.
  const split =
    (spend.parts?.length ?? 0) > 1
      ? `; ${spend.parts
          .map(
            (part) =>
              `${environmentLabel(part.environment)} ${part.spent === null ? 'not provisioned yet' : `$${money(part.spent)}`}`,
          )
          .join(', ')}`
      : '';
  return `${PROVIDER}, ${spend.project}: $${money(spend.spent)} of the ${budget} monthly budget (${String(spend.percent)}%${split}) in the billing period ${spend.periodStart} to ${spend.periodEnd}; ${projection}; read ${read}. A monitored budget, not a hard stop; usage before the workspace's included credit.${flag[spend.status] ?? ''}`;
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

/**
 * Reads one project's usage: one read-only call, refused unless it names exactly the manifest's
 * workspace and project.
 */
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
  return { spent, periodStart, periodEnd, services };
}

/** A project's `createdAt` from one `railway list --json` answer (`projects`). */
function createdAtOf(projects, ids) {
  const entry = projects.find((project) => project?.id === ids.project);
  if (entry === undefined) throw new Refusal("railway list does not hold the manifest's project");
  return dateOf(entry.createdAt, "the project's createdAt");
}

/**
 * Reads every provisioned project of the budget: one usage call each, then one project list for
 * their creation times. Returns `[{ project, environment, usage, services }]` in the budget's order,
 * `usage` `null` for a project that is not provisioned.
 */
function readProjects(runner, members) {
  const reads = members.map((member) => {
    if (member.missing.includes('project')) return { ...member, usage: null, services: [] };
    if (member.missing.includes('workspace')) {
      throw new Refusal(`the workspace ID of ${member.project} is not set`);
    }
    const { services, ...usage } = readUsage(runner, member.ids);
    return { ...member, usage, services };
  });
  if (reads.every((entry) => entry.usage === null)) return reads;
  const projects = readJson(runner, ['list', '--json'], 'railway list');
  if (!Array.isArray(projects)) throw new Refusal('railway list is not a list');
  return reads.map((entry) =>
    entry.usage === null
      ? entry
      : { ...entry, usage: { ...entry.usage, createdAt: createdAtOf(projects, entry.ids) } },
  );
}

/** A service name as printed: Railway's characters only, anything else withheld. */
const shownName = (name) => (/^[\w.-]{1,64}$/.test(name) ? name : '(unnamed service)');

/**
 * Each project of a shared budget on its own lines, named, since both use the same service names
 * (FIX-DEP-002 D9).
 */
function printProjects(reads, out) {
  for (const entry of reads) {
    if (entry.usage === null) {
      out(`${TAG} ${entry.project}: not provisioned yet (no project ID); no Railway call made`);
      continue;
    }
    out(`${TAG} ${entry.project}: $${money(cents(entry.usage.spent))}`);
    const sorted = [...entry.services].sort((a, b) => a.name.localeCompare(b.name));
    for (const service of sorted) {
      out(`${TAG} ${entry.project} service ${shownName(service.name)}: $${money(service.total)}`);
    }
  }
}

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
 * The projects of the budget `manifest` carries, in its `budget.shared` order (or `manifest` alone):
 * each other environment's manifest from `injected` (by environment) or
 * `deploy/railway/<environment>.json`. Refuses a manifest that cannot be read, names another
 * environment or no project, or carries a different budget (FIX-DEP-002 D9).
 */
function budgetMembers(base, manifest, injected) {
  const own = manifest?.environment?.name;
  return budgetEnvironments(manifest).map((environment) => {
    let member = manifest;
    if (environment !== own) {
      try {
        member =
          injected[environment] === undefined
            ? JSON.parse(readFileSync(join(base, manifestPathOf(environment)), 'utf8'))
            : structuredClone(injected[environment]);
      } catch {
        throw new Refusal(
          `${manifestPathOf(environment)}, named by the shared budget, cannot be read`,
        );
      }
      if (member?.environment?.name !== environment) {
        throw new Refusal(`${manifestPathOf(environment)} is not the ${environment} manifest`);
      }
      if (checkBudget(member).length > 0 || !sameBudget(member.budget, manifest.budget)) {
        throw new Refusal(
          'the manifests of the shared budget carry different budgets (FIX-DEP-002 D9)',
        );
      }
    }
    const project = member?.project?.name;
    if (typeof project !== 'string' || project === '') {
      throw new Refusal(
        environment === own ? 'the manifest names no project' : `${environment} names no project`,
      );
    }
    return { project, environment, ids: manifestIds(member), missing: missingIds(member) };
  });
}

/**
 * Reads the spend, prints it and, with `--write`, writes it into the report; returns the exit code.
 * `runner` is the CLI, `manifest` an already parsed manifest, `manifests` the other manifests of a
 * shared budget by environment, and `now` the read time (injected by the tests); `out` is the only
 * output channel.
 */
export function main(
  argv,
  {
    runner: injectedRunner,
    out = console.log,
    root = REPO_ROOT,
    manifest: injected,
    manifests: injectedManifests = {},
    now,
  } = {},
) {
  const usage = `${TAG} ERROR usage: spend.mjs [--environment <name> | --manifest <path>] [--root <dir>] [--write [<report>]]`;
  let parsed;
  try {
    parsed = parseArgs({
      args: withReportDefault(argv),
      options: {
        environment: { type: 'string' },
        manifest: { type: 'string' },
        root: { type: 'string' },
        write: { type: 'string' },
        now: { type: 'string' },
      },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    out(usage);
    return 2;
  }
  const { environment: environmentArg, manifest: manifestArg } = parsed.values;
  if (environmentArg !== undefined && manifestArg !== undefined) {
    out(usage);
    return 2;
  }
  if (environmentArg !== undefined && !RAILWAY_ENVIRONMENTS.includes(environmentArg)) {
    out(`${TAG} ERROR --environment must be ${RAILWAY_ENVIRONMENTS.join(' or ')}`);
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  let manifest;
  try {
    manifest =
      injected === undefined
        ? JSON.parse(
            readFileSync(
              resolve(base, manifestArg ?? manifestPathOf(environmentArg ?? 'development')),
              'utf8',
            ),
          )
        : structuredClone(injected);
  } catch {
    out(`${TAG} ERROR the manifest cannot be read as JSON`);
    return 2;
  }
  try {
    const readAt =
      parsed.values.now === undefined ? (now ?? new Date()) : new Date(parsed.values.now);
    if (Number.isNaN(readAt.getTime())) throw new Refusal('--now is not a timestamp');
    // FIX-DEP-003 D-3: a Production budget is null until the owner sets it, and passes the budget
    // rule while null; there is still nothing to read spend against
    if (checkBudget(manifest).length > 0 || (manifest?.budget ?? null) === null) {
      throw new Refusal('the manifest carries no valid monitored budget (D1, D15)');
    }
    const budget = manifest.budget.monthlyDollars;
    const members = budgetMembers(base, manifest, injectedManifests);
    const reads = readProjects(injectedRunner ?? createRunner(base), members);
    const spend = computeSharedSpend({
      budget,
      projects: reads.map(({ project, environment, usage }) => ({ project, environment, usage })),
      now: readAt,
    });
    const shared = members.length > 1;
    if (shared && spend.status !== 'not-provisioned') printProjects(reads, out);
    printSpend(spend, shared ? [] : reads[0].services, out);
    if (parsed.values.write !== undefined) {
      // review m-2: the report has one hosting-spend block, the test environments' shared budget;
      // Production's own budget never overwrites it (a block of its own comes with FIX-DEP-003 Part 2)
      if (manifest?.environment?.name === 'production') {
        throw new Refusal(
          "--write is refused for Production: the report holds the test environments' budget only",
        );
      }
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
