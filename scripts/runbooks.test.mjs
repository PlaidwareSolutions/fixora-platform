/**
 * FIX-PROD-006: the incident runbooks of IDS section 57 against their template (OD-W11-19 A) and the
 * index, and every runbook against AC-3. The text is read; whether a step is right is a reviewer's work.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = join(root, 'docs', 'runbooks');
const read = (path) => readFileSync(join(root, path), 'utf8');

/** The template's sections, in order. A runbook may hold more between them. */
const SECTIONS = [
  'Symptom',
  'Detection',
  'First five minutes',
  'Steps',
  'Verification',
  'Customers',
];

/** What is wrong with one incident runbook; empty when it follows the template. */
export function templateProblems(text) {
  const problems = [];
  const firstSection = text.search(/^## /m);
  const header = (firstSection < 0 ? text : text.slice(0, firstSection)).replace(/\s+/g, ' ');
  for (const field of ['Owner', 'Record', 'Applies to', 'Last drilled', 'Escalation']) {
    if (!header.includes(`**${field}:**`)) problems.push(`the header has no "${field}"`);
  }
  if (
    !/\*\*Escalation:\*\* the [\w-]+ on-call role; person (not named \(FD-15|named by )/.test(
      header,
    )
  ) {
    problems.push('the escalation is not a role with a person, or "person not named (FD-15"');
  }
  if (!header.includes('Steps marked **[owner]** need the owner')) {
    problems.push('the header does not say what [owner] means');
  }
  const parts = text.split(/^## /m).slice(1);
  let at = -1;
  for (const name of SECTIONS) {
    const next = parts.findIndex((part) => new RegExp(`^${name}\\b`).test(part));
    if (next < 0) problems.push(`no section "${name}"`);
    else if (next < at) problems.push(`section "${name}" is out of order`);
    else at = next;
  }
  const section = (name) => parts.find((part) => part.startsWith(name)) ?? '';
  if (!/^\| Alert +\|/m.test(section('Detection'))) problems.push('Detection has no "Alert" row');
  if ((section('Detection').match(/^\| /gm) ?? []).length < 4) {
    problems.push('Detection names no signal'); // the heading, its rule, the alert and one signal
  }
  if (!section('Steps').includes('**[owner]**')) problems.push('no step is marked [owner]');
  if (!text.includes('Production') && !header.includes('every environment')) {
    problems.push('it does not say how it applies to Production');
  }
  return problems;
}

/** What no runbook may hold (AC-3). A sentence that forbids or describes a change names no statement. */
export function forbiddenIn(text) {
  const rules = [
    [
      'a statement that changes a table',
      new RegExp(
        [
          String.raw`\b(?:INSERT\s+INTO|DELETE\s+FROM|(?:ALTER|DROP)\s+(?:TABLE|SCHEMA))\s+[\w"]`,
          String.raw`\bUPDATE\s+(?:ONLY\s+)?[\w."]+(?:\s+(?:AS\s+)?\w+)?\s+SET\s+[\w."]+\s*=`,
          // The bare word is also used in sentences: a name with its schema, or a name that ends the statement.
          String.raw`\bTRUNCATE[ \t]+(?:(?:TABLE|ONLY)\b|[\w"]+\.\w|[\w"]+[ \t]*(?:[;\x60]|$|CASCADE|RESTART))`,
        ].join('|'),
        'im',
      ),
    ],
    ['a connection string with a password', /\b\w+:\/\/[^\s:/@]+:[^\s@]+@/],
    ['an e-mail address', /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/i],
    [
      'a telephone number',
      /(?<![\w-])(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\w-])/,
    ],
  ];
  return rules.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

/** The rows of the index's incident table: name, linked file, owner. */
function indexed() {
  const text = read('docs/runbooks/README.md');
  const table = text.slice(text.indexOf('## Incident runbooks'));
  return [...table.matchAll(/^\| ([^|]+?) +\| ([^|]+)\| ([^|]*?) *\|$/gm)]
    .map(([, name, where, owner]) => ({
      name,
      file: /\]\(([\w-]+\.md)\)/.exec(where)?.[1],
      owner,
    }))
    .filter(({ name }) => !/^(?:-+|IDS section 57 runbook)$/.test(name));
}

/** The names IDS section 57 lists. */
function required() {
  const text = read('docs/02-architecture/initial-deployment-specification.md');
  const from = text.indexOf('# 57. Disaster Recovery Runbooks');
  assert.ok(from > 0, 'IDS section 57 is not where it was');
  const list = text.slice(from, text.indexOf('\n---', from));
  return [...list.matchAll(/^- (.+)$/gm)].map(([, name]) => name);
}

describe('the incident runbooks (IDS section 57, FIX-PROD-006)', () => {
  test('every one that IDS section 57 asks for is indexed once, with its owner and its escalation role', () => {
    const names = required();
    assert.equal(names.length, 12);
    assert.deepEqual(
      indexed()
        .map(({ name }) => name)
        .sort(),
      [...names].sort(),
    );
    for (const { name, file, owner } of indexed()) {
      assert.ok(file !== undefined && existsSync(join(directory, file)), `${name}: no file`);
      assert.match(owner, /\S.*\([\w-]+ on-call\)$/, name);
    }
  });

  for (const { name, file } of indexed()) {
    test(`${name} follows the template`, () => {
      assert.deepEqual(templateProblems(read(`docs/runbooks/${file}`)), []);
    });
  }

  test('every runbook in the folder is in the index', () => {
    const index = read('docs/runbooks/README.md');
    const missing = readdirSync(directory).filter(
      (file) => file.endsWith('.md') && file !== 'README.md' && !index.includes(`(${file})`),
    );
    assert.deepEqual(missing, []);
  });

  test('no runbook holds a change of a table, a password or contact data (AC-3)', () => {
    for (const file of readdirSync(directory).filter((name) => name.endsWith('.md'))) {
      assert.deepEqual(forbiddenIn(read(`docs/runbooks/${file}`)), [], file);
    }
  });
});

describe('the rules themselves', () => {
  const good = read('docs/runbooks/postgresql-unavailable.md');
  for (const [problem, from, to] of [
    ['the header has no "Last drilled"', '**Last drilled:**', 'Drilled:'],
    [
      'the escalation is not a role with a person, or "person not named (FD-15"',
      'person not',
      'ask',
    ],
    ['no section "Verification"', '## Verification', '## After'],
    ['section "Steps" is out of order', '## Symptom', '## Steps\n\n**[owner]**\n\n## Symptom'],
    ['Detection has no "Alert" row', '| Alert |', '| Later |'],
    ['no step is marked [owner]', /(## Steps[\s\S]*)/, (all) => all.replaceAll('**[owner]**', '')],
    ['the header does not say what [owner] means', 'Steps marked **[owner]**', 'Some steps'],
  ]) {
    test(`a runbook without it is reported: ${problem}`, () => {
      assert.ok(templateProblems(good.replace(from, to)).includes(problem));
    });
  }

  test('a forbidden text is found, and a sentence about it is not', () => {
    for (const text of [
      'UPDATE platform.outbox_events SET published_at = now()',
      'UPDATE platform.outbox_events e SET published_at = now()',
      'UPDATE platform.outbox_events AS e SET published_at = now()',
      'delete from home.properties where id = 1',
      'TRUNCATE platform.outbox_events',
      'TRUNCATE outbox_events CASCADE',
      'TRUNCATE outbox_events',
      'DROP TABLE platform.outbox_events',
      ['postgres://user', 'word@host/db'].join(':'),
      ['someone', 'example.com'].join('@'),
      ['555', '010', '1234'].join('-'),
    ]) {
      assert.equal(forbiddenIn(text).length, 1, text);
    }
    for (const text of [
      'Never edit a table by hand.',
      'The table refuses UPDATE and DELETE.',
      'Every table refuses DELETE and TRUNCATE. It cannot TRUNCATE or drop a table.',
      'Redeploy the update and set it again.',
      'run 2026-12-28 on @fixora/api',
    ]) {
      assert.deepEqual(forbiddenIn(text), [], text);
    }
  });
});
