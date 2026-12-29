/**
 * FIX-PROD-007 - the register is current, in this repository. Unlike the tests of the check itself,
 * this one reads the real tree and runs in `pnpm workspace:test`, so in CI: a change that adds,
 * lifts or rewords a gate or a placeholder updates the register in the same pull request. Open gates
 * do not fail it: only the owner decides those (OD-W11-13).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  CHECKLIST_PATH,
  REGISTER_PATH,
  checklistDrift,
  checklistRows,
  compare,
  findAll,
  registerProblems,
} from './check.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const finds = findAll(ROOT);
const register = () => JSON.parse(readFileSync(resolve(ROOT, REGISTER_PATH), 'utf8'));
/** The first gate of the register with sites of this kind: no test here names one. */
const gateWith = (entries, kind) =>
  entries.find((entry) => entry.class === 'gate' && (entry[kind] ?? []).length > 0);
const checklist = () => readFileSync(resolve(ROOT, CHECKLIST_PATH), 'utf8');

/** What is not current, as text for the person whose change caused it; empty when all is. */
function notCurrent({ entries }, markdown) {
  const unsound = registerProblems({ entries });
  const { states, unregistered, stale } = compare(finds, { entries });
  const drift = checklistDrift(checklistRows(markdown), states);
  const fresh = new Map();
  for (const { file, line, path, copies } of unregistered) {
    // which of several equal lines is the new one cannot be told: they are one item
    const key = copies === undefined ? `${file} ${path ?? line}` : file;
    const place = path ?? `line ${String(line)}`;
    const extra =
      copies === undefined ? '' : ` (equal lines, ${String(copies)} more than registered)`;
    fresh.set(key, { places: [...(fresh.get(key)?.places ?? []), place], file, extra });
  }
  const lines = [
    ...unsound.map((sentence) => `UNSOUND  ${sentence}`),
    ...[...fresh.values()].map(
      ({ file, places, extra }) => `NOT REGISTERED  ${file}: ${places.join(', ')}${extra}`,
    ),
    ...stale.map(
      ({ id, file, path }) =>
        `STALE  ${id}, ${file}${path === undefined ? '' : ` ${path}`}: registered, no longer found`,
    ),
    ...drift.map((sentence) => `CHECKLIST  ${sentence}`),
  ];
  if (lines.length === 0) return '';
  return [
    `${REGISTER_PATH} is not current:`,
    ...lines.map((line) => `  ${line}`),
    'What to do (scripts/README.md, section release-gates):',
    '  Reworded or moved to another file: put the new line into the same entry in place of the old one.',
    '  New: decide what it is, then add it to the entry it belongs to, or to a new one that says why,',
    '    who acts and which stage it holds back. A new gate also needs a row in the checklist.',
    '    Never call something neutral only to pass this test.',
    '  Unsound: correct that entry. The check itself stops on it (exit 2), because it can hide a gate.',
    '  Lifted or removed: take it out of the register and update its checklist row with the evidence.',
    '  See the whole list: node scripts/release-gates/check.mjs',
  ].join('\n');
}

describe('the release gate register, in this repository', () => {
  it('holds every gate and placeholder the check finds, and nothing that is gone', () => {
    const message = notCurrent(register(), checklist());
    assert.ok(message === '', message);
  });

  it('would fail on a line nobody registered, and says where it is and what to do', () => {
    const { entries } = register();
    const [site] = gateWith(entries, 'code').code.splice(0, 1);
    const message = notCurrent({ entries }, checklist());
    assert.match(message, /NOT REGISTERED/);
    assert.ok(message.includes(site.file), message);
    assert.match(message, /add it to the entry it belongs to/);
    assert.ok(!message.includes(site.text), 'no code line is printed');
  });

  it('would fail on one more copy of a registered line, once and not per copy', () => {
    const { entries } = register();
    // a line the tree holds more than twice today, so that several copies stay registered
    const copies = Map.groupBy(finds.source, ({ file, text }) => JSON.stringify([file, text]));
    const [{ file, text }] = [...copies.values()].find((equal) => equal.length > 2);
    const site = entries
      .flatMap(({ code = [] }) => code)
      .find((candidate) => candidate.file === file && candidate.text === text);
    site.count -= 1;
    const said = notCurrent({ entries }, checklist())
      .split('\n')
      .filter((line) => line.includes(site.file));
    assert.equal(said.length, 1);
    assert.match(said[0], /NOT REGISTERED .*equal lines, 1 more than registered/);
  });

  it('would fail on a setting nobody registered', () => {
    const { entries } = register();
    const [{ file }] = gateWith(entries, 'settings').settings.splice(0, 1);
    const message = notCurrent({ entries }, checklist());
    assert.ok(message.includes(`NOT REGISTERED  ${file}: `), message);
  });

  it('would fail on an entry whose line is gone', () => {
    const { entries } = register();
    const gate = gateWith(entries, 'code');
    gate.code.push({ file: gate.code[0].file, text: 'a line that was reworded' });
    const message = notCurrent({ entries }, checklist());
    assert.ok(message.includes(`STALE  ${gate.id}, ${gate.code[0].file}: `), message);
    assert.match(message, /in place of the old one/);
  });

  it('would fail on an entry that calls another file a permanent refusal', () => {
    const { entries } = register();
    const gate = gateWith(entries, 'code');
    const site = gate.code.pop();
    entries.push({ id: 'PM-99', class: 'permanent', title: 'Made up', why: 'x', code: [site] });
    const message = notCurrent({ entries }, checklist());
    assert.ok(message.includes(`UNSOUND  PM-99: ${site.file} is not a permanent refusal`), message);
  });

  it('would fail on a gate that does not say who acts', () => {
    const { entries } = register();
    const gate = gateWith(entries, 'code');
    delete gate.who;
    const message = notCurrent({ entries }, checklist());
    assert.ok(message.includes(`UNSOUND  ${gate.id}: a gate names who acts`), message);
  });

  it('would fail on a registered gate without a checklist row', () => {
    const { id } = gateWith(register().entries, 'code');
    const rows = checklist().split('\n');
    const without = rows.filter((row) => !row.startsWith(`| ${id} `)).join('\n');
    assert.ok(notCurrent(register(), without).includes(`CHECKLIST  ${id} has no row`));
  });
});
