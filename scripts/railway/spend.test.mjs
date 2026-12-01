/**
 * FIX-DEP-001, decision D15: `spend.mjs` reads Fixora Development's Railway spend against the
 * monitored budget. The status thresholds and their equality edges; no projection under 24 hours;
 * the observed window starting at the project's creation when it was created mid-period; refusals
 * (another workspace or project in the answer, no `createdAt`, a failed or non-JSON call); output
 * that never names another project, the workspace or its total; and `--write`, which replaces the
 * report's hosting-spend block and "Hosting spend" row in place and nothing else. FIX-DEP-002 D9:
 * one budget shared by Fixora Development and Fixora Staging, read project by project and summed,
 * the projection withheld until every provisioned project has one, an unprovisioned project named,
 * a third project refused, and a block the progress site parses. Every CLI call goes to an
 * in-memory fake: the tests never call the real CLI.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { makeReport } from '../test-support/progress-report-fixture.mjs';
import { parseReport } from '../progress-site/report-model.mjs';
import { MANIFEST_PATH, manifestPathOf } from './rules.mjs';
import {
  REPORT_PATH,
  computeSharedSpend,
  computeSpend,
  formatBlock,
  formatRow,
  main,
  notProvisioned,
  writeReport,
} from './spend.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifestText = readFileSync(join(repoRoot, MANIFEST_PATH), 'utf8');
const stagingText = readFileSync(join(repoRoot, manifestPathOf('staging')), 'utf8');
/** The project phrase of the one budget Development and Staging share (FIX-DEP-002 D9). */
const SHARED = 'Fixora Development and Fixora Staging';
const STAGING_PROJECT = 'prj-fixora-staging';

const WORKSPACE = 'eece5d7a-956f-48b0-8eb0-fab7422b1cba';
const WORKSPACE_NAME = "Plaidware Solutions's Projects";
const PROJECT = 'prj-fixora-dev';
const PERIOD = Object.freeze({ start: '2026-10-27T02:54:18Z', end: '2026-11-27T02:54:18Z' });
const NOW = '2026-11-01T14:05:00Z';

const tempDir = mkdtempSync(join(tmpdir(), 'fixora-railway-spend-test-'));
after(() => rmSync(tempDir, { recursive: true, force: true }));
let tempFiles = 0;

/** A fresh copy of the committed manifest, provisioned when `projectId` is given. */
function manifestWith(projectId = null) {
  const manifest = JSON.parse(manifestText);
  manifest.project.id = projectId;
  if (projectId !== null) manifest.environment.id = 'env-fixora-dev';
  return manifest;
}

/** A fresh copy of the committed Staging manifest, provisioned when `projectId` is given. */
function stagingWith(projectId = null) {
  const manifest = JSON.parse(stagingText);
  manifest.project.id = projectId;
  if (projectId !== null) manifest.environment.id = 'env-fixora-staging';
  return manifest;
}

/** `railway usage projects --project` as CLI 5.71.0 answers it, with a field that must stay hidden. */
function usageFixture(overrides = {}) {
  return {
    workspace: { id: WORKSPACE, name: WORKSPACE_NAME },
    project: { id: PROJECT, name: 'Fixora Development', deletedAt: null },
    billingPeriod: { ...PERIOD },
    period: 'current',
    currentUsageDollars: 3.1,
    workspaceTotalDollars: 987.65,
    services: [
      {
        id: 's1',
        name: 'postgres',
        cpuDollars: 0.4,
        memoryDollars: 1.3,
        egressDollars: 0,
        volumeDollars: 0.2,
        backupDollars: 0,
        totalDollars: 1.9,
      },
      {
        id: 's2',
        name: 'fixora-api',
        cpuDollars: 0.3,
        memoryDollars: 0.9,
        egressDollars: 0,
        volumeDollars: 0,
        backupDollars: 0,
        totalDollars: 1.2,
      },
    ],
    ...overrides,
  };
}

/** `railway list --json` across the account: Fixora's project (no `createdAt` when `null`) among others. */
function listFixture(createdAt = '2026-10-20T00:00:00Z') {
  return [
    {
      id: 'prj-acme',
      name: 'Acme Client Production',
      createdAt: '2025-01-01T00:00:00Z',
      workspace: { id: WORKSPACE, name: WORKSPACE_NAME },
    },
    {
      id: PROJECT,
      name: 'Fixora Development',
      ...(createdAt === null ? {} : { createdAt }),
      workspace: { id: WORKSPACE, name: WORKSPACE_NAME },
    },
    {
      id: 'prj-fixorata',
      name: 'fixorata',
      createdAt: '2026-03-01T00:00:00Z',
      workspace: { id: 'ws-other', name: 'Other Workspace' },
    },
  ];
}

/**
 * A fake Railway CLI answering the two read-only calls; `answer` overrides one by its first word,
 * and `usages` answers `usage projects` by the `--project` asked for (Staging's, FIX-DEP-002 D9).
 */
function fakeRailway({
  usage = usageFixture(),
  list = listFixture(),
  answer = {},
  usages = {},
} = {}) {
  const calls = [];
  const runner = (args) => {
    calls.push(args);
    if (answer[args[0]] !== undefined) return answer[args[0]];
    if (args[0] === 'usage' && args[1] === 'projects') {
      const asked = usages[args[args.indexOf('--project') + 1]];
      return { status: 0, stdout: JSON.stringify(asked ?? usage) };
    }
    if (args[0] === 'list') return { status: 0, stdout: JSON.stringify(list) };
    return { status: 1, stdout: '' };
  };
  return { runner, calls };
}

/** Runs `spend.mjs` with the fake; collects every output line. */
function run(
  argv,
  {
    manifest = manifestWith(PROJECT),
    staging = stagingWith(null),
    fake = fakeRailway(),
    root = repoRoot,
  } = {},
) {
  const lines = [];
  const code = main(['--now', NOW, ...argv], {
    runner: fake.runner,
    out: (line) => lines.push(line),
    root,
    manifest,
    manifests: { staging },
  });
  return { code, lines, output: lines.join('\n') };
}

/** The interface text of the not-provisioned block and row, exactly. */
const notProvisionedBlock = (project) => `<!-- hosting-spend
provider: Railway
project: ${project}
budget_dollars: 50
enforcement: monitored
status: not-provisioned
spent_dollars: none
projected_dollars: none
period_start: none
period_end: none
read_at: none
-->`;
const notProvisionedRow = (project) =>
  `| Hosting spend | Railway, ${project}: not provisioned yet. Budget $50 a month, monitored rather than a hard stop; refreshed from Railway at every delivery by \`node scripts/railway/spend.mjs --write\` |`;
/** The report's block and row while neither project of the shared budget is provisioned. */
const NOT_PROVISIONED_BLOCK = notProvisionedBlock(SHARED);
const NOT_PROVISIONED_ROW = notProvisionedRow(SHARED);

/** A report with the progress-metrics block, the hosting-spend block and the section 1 table. */
function reportFixture({ block = NOT_PROVISIONED_BLOCK, row = NOT_PROVISIONED_ROW } = {}) {
  return [
    '# Report',
    '',
    '<!-- progress-metrics',
    'main_sha: abc',
    '-->',
    '',
    block,
    '',
    '---',
    '',
    '## 1. Current Development Snapshot',
    '',
    '| Item | Value |',
    '|---|---|',
    '| Production status | Not deployed |',
    row,
    '| Current blockers | None |',
    '',
    '## 2. Founder Decisions Required',
    '',
    'Text with $3.10 and a trailing space ',
    '',
  ].join('\n');
}

function writeTemp(text) {
  tempFiles += 1;
  const path = join(tempDir, `report-${String(tempFiles)}.md`);
  writeFileSync(path, text);
  return path;
}

/** A spend in a 30-day period, 10 days observed and 20 to go. */
const spendOf = (spent, overrides = {}) =>
  computeSpend({
    project: 'Fixora Development',
    budget: 50,
    spent,
    periodStart: new Date('2026-11-01T00:00:00Z'),
    periodEnd: new Date('2026-12-01T00:00:00Z'),
    createdAt: new Date('2026-10-01T00:00:00Z'),
    now: new Date('2026-11-11T00:00:00Z'),
    ...overrides,
  });

// ---------------------------------------------------------------------------------------------
// Not provisioned
// ---------------------------------------------------------------------------------------------

describe('not provisioned', () => {
  test('a manifest without a project ID reports not-provisioned without a CLI call', () => {
    const fake = fakeRailway();
    const manifest = JSON.parse(manifestText);
    manifest.project.id = null;
    const result = run([], { manifest, fake });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(fake.calls, []);
    assert.match(result.output, /status: not-provisioned/);
    assert.match(result.output, /no Railway call made/);
  });

  test('the generated block and row are exactly the interface text', () => {
    const spend = notProvisioned('Fixora Development', 50);
    assert.equal(formatBlock(spend), notProvisionedBlock('Fixora Development'));
    assert.equal(formatRow(spend), notProvisionedRow('Fixora Development'));
    const shared = notProvisioned(SHARED, 50);
    assert.equal(formatBlock(shared), NOT_PROVISIONED_BLOCK);
    assert.equal(formatRow(shared), NOT_PROVISIONED_ROW);
  });

  test('--write on a not-provisioned report changes nothing', () => {
    const path = writeTemp(reportFixture());
    const result = run(['--write', path], { manifest: manifestWith(null) });
    assert.equal(result.code, 0, result.output);
    assert.equal(readFileSync(path, 'utf8'), reportFixture());
    assert.match(result.output, /report already current/);
  });
});

// ---------------------------------------------------------------------------------------------
// The figures and the status
// ---------------------------------------------------------------------------------------------

describe('computeSpend', () => {
  test('within budget: $10 in 10 days of 30 projects $30', () => {
    const spend = spendOf(10);
    assert.equal(spend.projected, 30);
    assert.equal(spend.percent, 20);
    assert.equal(spend.status, 'within-budget');
    assert.equal(spend.periodStart, '2026-11-01');
    assert.equal(spend.periodEnd, '2026-12-01');
    assert.equal(spend.readAt, '2026-11-11T00:00');
  });

  test('a projection of exactly the budget is within it; one cent more is projected over', () => {
    const edge = spendOf(50 / 3);
    assert.equal(edge.projected, 50);
    assert.equal(edge.status, 'within-budget');
    const over = spendOf(16.67);
    assert.equal(over.projected, 50.01);
    assert.equal(over.status, 'projected-over');
  });

  test('a spend of exactly the budget is over it; one cent less is not', () => {
    const atEnd = { now: new Date('2026-12-01T00:00:00Z') };
    assert.equal(spendOf(50, atEnd).status, 'over-budget');
    assert.equal(spendOf(50, atEnd).percent, 100);
    assert.equal(spendOf(49.99, atEnd).status, 'within-budget');
    assert.equal(spendOf(49.99, atEnd).projected, 49.99);
    // floored: a spend under the budget never reads 100%
    assert.equal(spendOf(49.99, atEnd).percent, 99);
    assert.equal(spendOf(61.5).status, 'over-budget');
  });

  test('no projection under 24 hours observed; from 24 hours on there is one', () => {
    const createdAt = new Date('2026-11-10T00:00:01Z');
    const early = spendOf(40, { createdAt });
    assert.equal(early.projected, null);
    assert.equal(early.status, 'within-budget', 'no projection, so not projected over');
    const day = spendOf(1, { createdAt: new Date('2026-11-10T00:00:00Z') });
    assert.equal(day.projected, 21);
  });

  test('a project created mid-period is observed from its creation, not the period start', () => {
    const spend = computeSpend({
      project: 'Fixora Development',
      budget: 50,
      spent: 1,
      periodStart: new Date(PERIOD.start),
      periodEnd: new Date(PERIOD.end),
      createdAt: new Date('2026-11-01T02:54:18Z'),
      now: new Date('2026-11-02T02:54:18Z'),
    });
    // One dollar a day for the 25 days left: 26, not 1 + 25/6 from the period start.
    assert.equal(spend.projected, 26);
  });

  test('the projection is never below the spend, even after the period end', () => {
    const late = spendOf(12.345, { now: new Date('2026-12-02T00:00:00Z') });
    assert.equal(late.projected, 12.35);
    assert.equal(late.spent, 12.35);
  });

  test('provisioned rows: the figures, the projection or its absence, and the over-budget flags', () => {
    assert.equal(
      formatRow(spendOf(10)),
      "| Hosting spend | Railway, Fixora Development: $10.00 of the $50 monthly budget (20%) in the billing period 2026-11-01 to 2026-12-01; on course for about $30.00; read 2026-11-11 00:00 UTC. A monitored budget, not a hard stop; usage before the workspace's included credit. |",
    );
    assert.match(
      formatRow(spendOf(1, { createdAt: new Date('2026-11-10T12:00:00Z') })),
      /\(2%\) in the billing period 2026-11-01 to 2026-12-01; too early to project; read /,
    );
    assert.match(formatRow(spendOf(20)), /included credit\. \*\*Projected over budget\.\*\* \|$/);
    assert.match(formatRow(spendOf(55)), /included credit\. \*\*Over budget\.\*\* \|$/);
    assert.equal(
      formatBlock(spendOf(16.67)),
      [
        '<!-- hosting-spend',
        'provider: Railway',
        'project: Fixora Development',
        'budget_dollars: 50',
        'enforcement: monitored',
        'status: projected-over',
        'spent_dollars: 16.67',
        'projected_dollars: 50.01',
        'period_start: 2026-11-01',
        'period_end: 2026-12-01',
        'read_at: 2026-11-11T00:00Z',
        '-->',
      ].join('\n'),
    );
    assert.match(
      formatBlock(spendOf(1, { createdAt: new Date('2026-11-10T12:00:00Z') })),
      /spent_dollars: 1\.00\nprojected_dollars: none\n/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// main: the reads, the refusals and the output
// ---------------------------------------------------------------------------------------------

describe('main', () => {
  test('reads usage for exactly the manifest workspace and project, then the project list', () => {
    const fake = fakeRailway();
    const result = run([], { fake });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(fake.calls, [
      ['usage', 'projects', '--workspace', WORKSPACE, '--project', PROJECT, '--json'],
      ['list', '--json'],
    ]);
    assert.match(result.output, /\$3\.10 of the \$50 monthly budget \(6%\)/);
    assert.match(result.output, /billing period 2026-10-27 to 2026-11-27/);
    assert.match(result.output, /projection: about \$17\.58 by 2026-11-27/);
    assert.match(result.output, /service fixora-api: \$1\.20\n.*service postgres: \$1\.90/);
    assert.match(result.output, /read 2026-11-01 14:05 UTC/);
    assert.match(result.output, /status: within-budget/);
  });

  test('never prints another project, the workspace name or total, or raw CLI output', () => {
    const result = run([]);
    for (const hidden of [
      'Acme',
      'fixorata',
      'Other Workspace',
      WORKSPACE_NAME,
      'Plaidware',
      WORKSPACE,
      PROJECT,
      '987.65',
      'prj-',
      '{',
    ]) {
      assert.equal(result.output.includes(hidden), false, hidden);
    }
  });

  test('exit 1 when projected over or over budget', () => {
    const projected = run([], {
      fake: fakeRailway({ usage: usageFixture({ currentUsageDollars: 12 }) }),
    });
    assert.equal(projected.code, 1, projected.output);
    assert.match(projected.output, /status: projected-over/);
    const over = run([], {
      fake: fakeRailway({ usage: usageFixture({ currentUsageDollars: 50 }) }),
    });
    assert.equal(over.code, 1, over.output);
    assert.match(over.output, /status: over-budget/);
  });

  test('without 24 hours observed it says it is too early to project', () => {
    const fake = fakeRailway({ list: listFixture('2026-11-01T00:00:00Z') });
    const result = run([], { fake });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /projection: too early/);
  });

  const refusals = [
    [
      'an answer for another workspace',
      { usage: usageFixture({ workspace: { id: 'ws-other', name: 'x' } }) },
      /names another workspace or project/,
    ],
    [
      'an answer for another project',
      { usage: usageFixture({ project: { id: 'prj-acme', name: 'Acme Client Production' } }) },
      /names another workspace or project/,
    ],
    ['a project without createdAt', { list: listFixture(null) }, /createdAt is not a timestamp/],
    [
      "a list without the manifest's project",
      { list: listFixture().filter((entry) => entry.id !== PROJECT) },
      /does not hold the manifest's project/,
    ],
    [
      'a failed usage call',
      { answer: { usage: { status: 1, stdout: `Acme ${WORKSPACE_NAME} 987.65` } } },
      /railway usage projects exited 1/,
    ],
    [
      'a failed list call',
      { answer: { list: { status: 3, stdout: 'Acme Client Production' } } },
      /railway list exited 3/,
    ],
    [
      'usage output that is not JSON',
      { answer: { usage: { status: 0, stdout: `total 987.65 for ${WORKSPACE_NAME}` } } },
      /railway usage projects returned output that is not JSON/,
    ],
    [
      'list output that is not JSON',
      { answer: { list: { status: 0, stdout: 'Acme Client Production' } } },
      /railway list returned output that is not JSON/,
    ],
    [
      'no period-to-date dollars',
      { usage: usageFixture({ currentUsageDollars: '3.10' }) },
      /no period-to-date dollars/,
    ],
    [
      'no billing period',
      { usage: usageFixture({ billingPeriod: undefined }) },
      /billing period start is not a timestamp/,
    ],
  ];
  for (const [label, options, message] of refusals) {
    test(`refuses (exit 2) ${label}, printing no figure`, () => {
      const result = run([], { fake: fakeRailway(options) });
      assert.equal(result.code, 2, result.output);
      assert.match(result.output, message);
      assert.doesNotMatch(result.output, /\$|status:/);
      for (const hidden of ['Acme', WORKSPACE_NAME, '987.65']) {
        assert.equal(result.output.includes(hidden), false, hidden);
      }
    });
  }

  test('refuses a manifest without a monitored budget, and bad arguments', () => {
    const manifest = manifestWith(PROJECT);
    manifest.budget.enforcement = 'hard';
    const fake = fakeRailway();
    assert.equal(run([], { manifest, fake }).code, 2);
    assert.deepEqual(fake.calls, []);
    // the rules' own budget check: a workspace limit or a budget in fractions of a cent
    const limited = manifestWith(PROJECT);
    limited.usageLimit = { target: 'workspace', hardDollars: 50 };
    assert.equal(run([], { manifest: limited, fake }).code, 2);
    const fractional = manifestWith(PROJECT);
    fractional.budget.monthlyDollars = 50.555;
    assert.equal(run([], { manifest: fractional, fake }).code, 2);
    assert.deepEqual(fake.calls, []);
    // FIX-DEP-003 D-3: the committed Production manifest has no budget until the owner sets one
    const production = run([], {
      manifest: JSON.parse(readFileSync(join(repoRoot, 'deploy/railway/production.json'), 'utf8')),
      fake,
    });
    assert.equal(production.code, 2, production.output);
    assert.match(production.output, /no valid monitored budget/);
    assert.deepEqual(fake.calls, []);
    // review m-2: once Production has a budget, it never overwrites the test environments' block
    const budgeted = JSON.parse(
      readFileSync(join(repoRoot, 'deploy/railway/production.json'), 'utf8'),
    );
    budgeted.budget = { monthlyDollars: 100, enforcement: 'monitored' };
    const report = writeTemp(reportFixture());
    const written = run(['--write', report], { manifest: budgeted, fake });
    assert.equal(written.code, 2, written.output);
    assert.match(written.output, /--write is refused for Production/);
    assert.equal(readFileSync(report, 'utf8'), reportFixture());
    assert.equal(run(['--bogus']).code, 2);
    assert.equal(run(['extra']).code, 2);
    // A later --now wins over the one run() passes.
    const badNow = run(['--now', 'not a time'], { manifest: manifestWith(null) });
    assert.equal(badNow.code, 2);
    assert.match(badNow.output, /--now is not a timestamp/);
  });
});

// ---------------------------------------------------------------------------------------------
// --write
// ---------------------------------------------------------------------------------------------

describe('--write', () => {
  test('replaces the block and the row, leaves every other byte, and is idempotent', () => {
    const before = reportFixture();
    const path = writeTemp(before);
    const first = run(['--write', path]);
    assert.equal(first.code, 0, first.output);
    const written = readFileSync(path, 'utf8');
    assert.match(
      written,
      /status: within-budget\nspent_dollars: 3\.10\nprojected_dollars: 17\.58\n/,
    );
    assert.match(written, /read_at: 2026-11-01T14:05Z\n-->/);
    assert.match(
      written,
      /\| Production status \| Not deployed \|\n\| Hosting spend \| Railway, Fixora Development and Fixora Staging: \$3\.10 of the \$50 monthly budget \(6%; Development \$3\.10, Staging not provisioned yet\)/,
    );
    // Everything outside the block and the row is unchanged.
    const strip = (text) =>
      text
        .replace(/<!-- hosting-spend\n[\s\S]*?\n-->/, 'BLOCK')
        .replace(/^\| Hosting spend \|.*$/m, 'ROW');
    assert.equal(strip(written), strip(before));
    assert.ok(written.endsWith('a trailing space \n'));

    const second = run(['--write', path]);
    assert.equal(second.code, 0);
    assert.equal(readFileSync(path, 'utf8'), written);
    assert.match(second.output, /report already current/);
  });

  test('writes the provisioned report back to not-provisioned exactly', () => {
    const path = writeTemp(reportFixture());
    run(['--write', path]);
    run(['--write', path], { manifest: manifestWith(null) });
    assert.equal(readFileSync(path, 'utf8'), reportFixture());
  });

  test('writes before exiting 1 when over budget', () => {
    const path = writeTemp(reportFixture());
    const result = run(['--write', path], {
      fake: fakeRailway({ usage: usageFixture({ currentUsageDollars: 51 }) }),
    });
    assert.equal(result.code, 1);
    assert.match(readFileSync(path, 'utf8'), /status: over-budget/);
    assert.match(readFileSync(path, 'utf8'), /\*\*Over budget\.\*\* \|/);
  });

  test('a report that cannot be written is a refusal (exit 2), never the over-budget exit 1', () => {
    const path = writeTemp(reportFixture());
    chmodSync(path, 0o444);
    try {
      const result = run(['--write', path]);
      assert.equal(result.code, 2, result.output);
      assert.match(result.output, /REFUSED the report cannot be written/);
    } finally {
      chmodSync(path, 0o644);
    }
  });

  test('--write alone writes the progress report under --root', () => {
    const root = join(tempDir, 'root');
    mkdirSync(join(root, dirname(REPORT_PATH)), { recursive: true });
    writeFileSync(join(root, REPORT_PATH), reportFixture());
    const result = run(['--write'], { root });
    assert.equal(result.code, 0, result.output);
    assert.match(readFileSync(join(root, REPORT_PATH), 'utf8'), /spent_dollars: 3\.10/);
  });

  const broken = [
    [
      'no block',
      reportFixture().replace(`${NOT_PROVISIONED_BLOCK}\n`, ''),
      /0 hosting-spend block/,
    ],
    [
      'two blocks',
      reportFixture().replace('---', `${NOT_PROVISIONED_BLOCK}\n\n---`),
      /2 hosting-spend block/,
    ],
    [
      'an unclosed block',
      reportFixture().replace('read_at: none\n-->', 'read_at: none'),
      /not closed/,
    ],
    ['no row', reportFixture().replace(`${NOT_PROVISIONED_ROW}\n`, ''), /0 "Hosting spend" row/],
    [
      'two rows',
      reportFixture().replace(
        NOT_PROVISIONED_ROW,
        `${NOT_PROVISIONED_ROW}\n${NOT_PROVISIONED_ROW}`,
      ),
      /2 "Hosting spend" row/,
    ],
    [
      'the row outside section 1',
      reportFixture()
        .replace(`${NOT_PROVISIONED_ROW}\n`, '')
        .replace('Text with', `${NOT_PROVISIONED_ROW}\nText with`),
      /not in section 1/,
    ],
  ];
  for (const [label, text, message] of broken) {
    test(`refuses (exit 2) a report with ${label}, leaving it unchanged`, () => {
      const path = writeTemp(text);
      const result = run(['--write', path]);
      assert.equal(result.code, 2, result.output);
      assert.match(result.output, message);
      assert.equal(readFileSync(path, 'utf8'), text);
      assert.throws(() => writeReport(text, notProvisioned('Fixora Development', 50)), message);
    });
  }

  test('refuses an unreadable report', () => {
    const result = run(['--write', join(tempDir, 'missing.md')]);
    assert.equal(result.code, 2);
    assert.match(result.output, /report cannot be read/);
  });
});

// ---------------------------------------------------------------------------------------------
// One budget shared by Fixora Development and Fixora Staging (FIX-DEP-002 D9)
// ---------------------------------------------------------------------------------------------

describe('a shared budget (FIX-DEP-002 D9)', () => {
  const stagingUsage = (overrides = {}) =>
    usageFixture({
      project: { id: STAGING_PROJECT, name: 'Fixora Staging', deletedAt: null },
      currentUsageDollars: 1.25,
      services: [
        { id: 's9', name: 'fixora-api', totalDollars: 0.75 },
        { id: 's8', name: 'postgres', totalDollars: 0.5 },
      ],
      ...overrides,
    });
  const bothListed = (stagingCreatedAt = '2026-10-30T14:05:00Z') => [
    ...listFixture(),
    {
      id: STAGING_PROJECT,
      name: 'Fixora Staging',
      createdAt: stagingCreatedAt,
      workspace: { id: WORKSPACE, name: WORKSPACE_NAME },
    },
  ];
  const bothFake = (options = {}) =>
    fakeRailway({
      list: bothListed(),
      usages: { [STAGING_PROJECT]: stagingUsage() },
      ...options,
    });
  const runBoth = (argv, options = {}) =>
    run(argv, { staging: stagingWith(STAGING_PROJECT), fake: bothFake(), ...options });

  test('both manifests carry the identical budget, shared by development and staging', () => {
    assert.deepEqual(manifestWith().budget, stagingWith().budget);
    assert.deepEqual(manifestWith().budget.shared, ['development', 'staging']);
  });

  test('reads each project once, exactly, then the project list once, and sums them', () => {
    const fake = bothFake();
    const result = run([], { staging: stagingWith(STAGING_PROJECT), fake });
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(fake.calls, [
      ['usage', 'projects', '--workspace', WORKSPACE, '--project', PROJECT, '--json'],
      ['usage', 'projects', '--workspace', WORKSPACE, '--project', STAGING_PROJECT, '--json'],
      ['list', '--json'],
    ]);
    // $3.10 + $1.25; each projected over its own window: $17.58 + $17.21.
    assert.match(
      result.output,
      new RegExp(`${SHARED}: \\$4\\.35 of the \\$50 monthly budget \\(8%\\)`),
    );
    assert.match(result.output, /projection: about \$34\.79 by 2026-11-27/);
    assert.match(result.output, /status: within-budget/);
  });

  test('printed lines carry the project name, since both use the same service names', () => {
    const result = runBoth([]);
    assert.match(result.output, /Fixora Development: \$3\.10\n/);
    assert.match(result.output, /Fixora Development service fixora-api: \$1\.20/);
    assert.match(result.output, /Fixora Staging: \$1\.25\n/);
    assert.match(result.output, /Fixora Staging service fixora-api: \$0\.75/);
    assert.equal(/^railway-spend service /m.test(result.output), false, 'no unnamed service line');
    for (const hidden of [
      'Acme',
      'fixorata',
      WORKSPACE_NAME,
      WORKSPACE,
      PROJECT,
      STAGING_PROJECT,
      '987.65',
      '{',
    ]) {
      assert.equal(result.output.includes(hidden), false, hidden);
    }
  });

  test('the status is judged on the sum: two projects each under the budget can be over it', () => {
    const fake = bothFake({
      usage: usageFixture({ currentUsageDollars: 30 }),
      usages: { [STAGING_PROJECT]: stagingUsage({ currentUsageDollars: 21 }) },
    });
    const result = run([], { staging: stagingWith(STAGING_PROJECT), fake });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /status: over-budget/);
  });

  test('the projection stays none while one provisioned project has under 24 hours', () => {
    const fake = bothFake({ list: bothListed('2026-11-01T00:00:00Z') });
    const result = run([], { staging: stagingWith(STAGING_PROJECT), fake });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /projection: too early/);
    const spend = computeSharedSpend({
      budget: 50,
      now: new Date(NOW),
      projects: [
        {
          project: 'Fixora Development',
          environment: 'development',
          usage: {
            spent: 3.1,
            periodStart: new Date(PERIOD.start),
            periodEnd: new Date(PERIOD.end),
            createdAt: new Date('2026-10-20T00:00:00Z'),
          },
        },
        {
          project: 'Fixora Staging',
          environment: 'staging',
          usage: {
            spent: 1.25,
            periodStart: new Date(PERIOD.start),
            periodEnd: new Date(PERIOD.end),
            createdAt: new Date('2026-11-01T00:00:00Z'),
          },
        },
      ],
    });
    assert.equal(spend.projected, null);
    assert.equal(spend.spent, 4.35);
  });

  test('an unprovisioned project adds nothing, is named, and is not called', () => {
    const fake = fakeRailway();
    const result = run([], { fake });
    assert.equal(result.code, 0, result.output);
    assert.equal(
      fake.calls.some((args) => args.includes(STAGING_PROJECT)),
      false,
    );
    assert.match(
      result.output,
      /Fixora Staging: not provisioned yet \(no project ID\); no Railway call made/,
    );
    assert.match(
      result.output,
      new RegExp(`${SHARED}: \\$3\\.10 of the \\$50 monthly budget \\(6%\\)`),
    );
  });

  test('the row splits the sum by project; the block keeps its ten keys', () => {
    const path = writeTemp(reportFixture());
    const result = runBoth(['--write', path]);
    assert.equal(result.code, 0, result.output);
    const written = readFileSync(path, 'utf8');
    assert.ok(
      written.includes(
        `| Hosting spend | Railway, ${SHARED}: $4.35 of the $50 monthly budget (8%; Development $3.10, Staging $1.25) in the billing period 2026-10-27 to 2026-11-27; on course for about $34.79; read 2026-11-01 14:05 UTC. A monitored budget, not a hard stop; usage before the workspace's included credit. |`,
      ),
      written,
    );
    const block = /<!-- hosting-spend\n([\s\S]*?)\n-->/.exec(written)[1];
    assert.deepEqual(
      block.split('\n').map((line) => line.split(':')[0]),
      [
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
      ],
    );
    assert.match(block, new RegExp(`^project: ${SHARED}$`, 'm'));
  });

  test("the progress site's report model parses the summed block, unchanged in format", () => {
    const path = writeTemp(reportFixture());
    runBoth(['--write', path]);
    const block = /<!-- hosting-spend\n([\s\S]*?)\n-->/.exec(readFileSync(path, 'utf8'))[1];
    const spend = Object.fromEntries(
      block
        .split('\n')
        .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]),
    );
    const { model, findings } = parseReport(makeReport({ spend }));
    assert.deepEqual(findings, []);
    assert.equal(model.spend.project, SHARED);
    assert.equal(model.spend.spent, 4.35);
    assert.equal(model.spend.projected, 34.79);
    assert.equal(model.spend.status, 'within-budget');
  });

  test('refuses (exit 2) a Staging answer naming another project, printing no figure', () => {
    const fake = bothFake({
      usages: {
        [STAGING_PROJECT]: stagingUsage({
          project: { id: 'prj-acme', name: 'Acme Client Production' },
        }),
      },
    });
    const result = run([], { staging: stagingWith(STAGING_PROJECT), fake });
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /names another workspace or project/);
    assert.doesNotMatch(result.output, /\$|status:|Acme/);
  });

  test('refuses (exit 2) differing billing periods, and a Staging project missing from the list', () => {
    const periods = bothFake({
      usages: {
        [STAGING_PROJECT]: stagingUsage({
          billingPeriod: { start: '2026-10-01T00:00:00Z', end: '2026-11-01T00:00:00Z' },
        }),
      },
    });
    const differ = run([], { staging: stagingWith(STAGING_PROJECT), fake: periods });
    assert.equal(differ.code, 2, differ.output);
    assert.match(differ.output, /billing periods differ/);
    const unlisted = run([], {
      staging: stagingWith(STAGING_PROJECT),
      fake: bothFake({ list: listFixture() }),
    });
    assert.equal(unlisted.code, 2, unlisted.output);
    assert.match(unlisted.output, /does not hold the manifest's project/);
  });

  test('refuses (exit 2) and calls nothing when the manifests carry different budgets', () => {
    for (const change of [
      (m) => (m.budget.monthlyDollars = 60),
      (m) => delete m.budget.shared,
      (m) => (m.budget.enforcement = 'hard'),
    ]) {
      const staging = stagingWith(STAGING_PROJECT);
      change(staging);
      const fake = bothFake();
      const result = run([], { staging, fake });
      assert.equal(result.code, 2, result.output);
      assert.match(result.output, /carry different budgets/);
      assert.deepEqual(fake.calls, []);
    }
  });

  test('refuses (exit 2) a Staging manifest that names another environment or no project', () => {
    const other = stagingWith(STAGING_PROJECT);
    other.environment.name = 'development';
    const named = run([], { staging: other, fake: bothFake() });
    assert.equal(named.code, 2);
    assert.match(named.output, /is not the staging manifest/);
    const nameless = stagingWith(STAGING_PROJECT);
    nameless.project.name = '';
    const unnamed = run([], { staging: nameless, fake: bothFake() });
    assert.equal(unnamed.code, 2);
    assert.match(unnamed.output, /staging names no project/);
  });

  test('a budget of one project keeps the single-project text', () => {
    const alone = manifestWith(PROJECT);
    delete alone.budget.shared;
    const path = writeTemp(reportFixture());
    const result = run(['--write', path], { manifest: alone });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /^railway-spend service fixora-api: \$1\.20$/m);
    const written = readFileSync(path, 'utf8');
    assert.match(written, /^project: Fixora Development$/m);
    assert.match(
      written,
      /\| Railway, Fixora Development: \$3\.10 of the \$50 monthly budget \(6%\) in/,
    );
  });

  test('--environment staging reads the Staging manifest, and Development from the repository', () => {
    const devId = JSON.parse(manifestText).project.id;
    const stagingId = JSON.parse(stagingText).project.id;
    const stagingUsage = usageFixture({
      project: { id: stagingId, name: 'Fixora Staging', deletedAt: null },
      currentUsageDollars: 1.25,
      services: [
        {
          id: 's9',
          name: 'postgres',
          cpuDollars: 0.25,
          memoryDollars: 1,
          egressDollars: 0,
          volumeDollars: 0,
          backupDollars: 0,
          totalDollars: 1.25,
        },
      ],
    });
    const list = listFixture().map((entry) =>
      entry.id === PROJECT ? { ...entry, id: devId } : entry,
    );
    list.push({
      ...list.find((entry) => entry.id === devId),
      id: stagingId,
      name: 'Fixora Staging',
    });
    const fake = fakeRailway({
      usages: {
        [devId]: usageFixture({
          project: { id: devId, name: 'Fixora Development', deletedAt: null },
        }),
        [stagingId]: stagingUsage,
      },
      list,
    });
    const lines = [];
    const code = main(['--environment', 'staging', '--now', NOW], {
      runner: fake.runner,
      out: (line) => lines.push(line),
      root: repoRoot,
    });
    const output = lines.join('\n');
    assert.equal(code, 0, output);
    // both manifests in the repository carry their provisioned IDs: each project is read once
    assert.equal(fake.calls.filter((args) => args[0] === 'usage').length, 2);
    assert.match(output, new RegExp(`${SHARED}: \\$4\\.35 of the \\$50 monthly budget`));
    assert.equal(output.includes(devId), false, 'no project ID printed');
    for (const argv of [
      ['--environment', 'production'],
      ['--environment', 'staging', '--manifest', 'x.json'],
    ]) {
      assert.equal(
        main(argv, { runner: fake.runner, out: (line) => lines.push(line), root: repoRoot }),
        2,
        argv.join(' '),
      );
    }
  });

  test('a manifest of the budget that cannot be read is a refusal (exit 2)', () => {
    const root = join(tempDir, 'no-staging');
    mkdirSync(root, { recursive: true });
    const lines = [];
    const code = main(['--now', NOW], {
      runner: fakeRailway().runner,
      out: (line) => lines.push(line),
      root,
      manifest: manifestWith(PROJECT),
    });
    assert.equal(code, 2);
    assert.match(
      lines.join('\n'),
      /deploy\/railway\/staging\.json, named by the shared budget, cannot be read/,
    );
  });
});
