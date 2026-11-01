/**
 * Tests for the "Now" helper (now.mjs) with a fake `gh` runner: it replaces an existing block,
 * appends one to a body without, keeps five log lines, passes the new body on stdin, refuses bad
 * input before any `gh` call, and never edits when validation fails or a call fails.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { nowBody } from '../test-support/github-fixture.mjs';
import { NOW_TEXT_MAX, parseNowBlock } from './live-now.mjs';
import { REPOSITORY, firstErrorLine, main, readOptions } from './now.mjs';

const NOW = Date.parse('2026-11-01T15:30:42Z');

/** A fake `gh`: answers `pr view` with `body` and records every call with its stdin. */
function fakeGh({ body = '', viewStatus = 0, editStatus = 0, viewStdout, stderr = '' } = {}) {
  const calls = [];
  const runner = (args, { input = '' } = {}) => {
    calls.push({ args, input });
    if (args[0] === 'pr' && args[1] === 'view') {
      return { status: viewStatus, stdout: viewStdout ?? JSON.stringify({ body }), stderr };
    }
    if (args[0] === 'pr' && args[1] === 'edit') return { status: editStatus, stdout: '', stderr };
    return { status: 1, stdout: '', stderr };
  };
  return { runner, calls };
}

function run(argv, gh) {
  const lines = [];
  const code = main(argv, { runner: gh.runner, out: (line) => lines.push(line), now: () => NOW });
  return { code, lines, edit: gh.calls.find((call) => call.args[1] === 'edit') };
}

describe('now.mjs', () => {
  test('replaces an existing block and writes the body on stdin', () => {
    const gh = fakeGh({ body: nowBody() });
    const { code, lines, edit } = run(
      ['--pr', '120', '--step', 'plan', '--detail', 'plan draft and critique'],
      gh,
    );
    assert.equal(code, 0, lines.join('\n'));
    assert.deepEqual(gh.calls[0].args, ['pr', 'view', '120', '-R', REPOSITORY, '--json', 'body']);
    assert.equal(gh.calls[0].input, '');
    assert.deepEqual(edit.args, ['pr', 'edit', '120', '-R', REPOSITORY, '--body-file', '-']);
    assert.equal(REPOSITORY, 'PlaidwareSolutions/fixora-platform');
    assert.ok(edit.input.startsWith('## Summary\n\nFixture description.\n\n<!-- fixora-now\n'));
    const { block, error } = parseNowBlock(edit.input);
    assert.equal(error, null);
    assert.equal(block.step, 'plan');
    assert.equal(block.updated, '2026-11-01T15:30Z');
    assert.equal(block.log.length, 3);
    assert.deepEqual(block.log.at(-1), {
      at: '2026-11-01T15:30Z',
      step: 'plan',
      text: 'plan draft and critique',
    });
    assert.ok(lines.at(-1).startsWith('progress-now OK #120 plan at 2026-11-01T15:30Z'));
  });

  test('appends a block to a body without one, and to an empty description', () => {
    for (const body of ['## Summary\n\nNo block yet.', null]) {
      const gh = fakeGh({ body });
      const { code, edit } = run(
        ['--pr', '7', '--step', 'research', '--detail', 'reading sources', '--log', 'started'],
        gh,
      );
      assert.equal(code, 0);
      const { block } = parseNowBlock(edit.input);
      assert.equal(block.log[0].text, 'started');
      if (body) assert.ok(edit.input.startsWith('## Summary\n\nNo block yet.\n\n<!-- fixora-now'));
    }
  });

  test('keeps the newest five log lines across repeated updates', () => {
    let body = '';
    for (const [index, step] of [
      'research',
      'plan',
      'implement',
      'checks',
      'review',
      'fixes',
      'ready',
    ].entries()) {
      const gh = fakeGh({ body });
      const { code, edit } = run(['--pr', '7', '--step', step, '--detail', `step ${index}`], gh);
      assert.equal(code, 0);
      body = edit.input;
    }
    const { block } = parseNowBlock(body);
    assert.equal(block.log.length, 5);
    assert.deepEqual(
      block.log.map((entry) => entry.step),
      ['implement', 'checks', 'review', 'fixes', 'ready'],
    );
  });

  test('records a question waiting on the owner', () => {
    const gh = fakeGh({ body: nowBody() });
    const { code, edit } = run(
      ['--pr', '7', '--step', 'waiting', '--detail', 'spend', '--waiting', 'Approve the cap?'],
      gh,
    );
    assert.equal(code, 0);
    const { block } = parseNowBlock(edit.input);
    assert.equal(block.waiting, 'Approve the cap?');
    assert.equal(block.log.at(-1).text, 'Approve the cap?');
  });

  test('refuses bad input with exit 2 and never calls gh', () => {
    const cases = [
      [],
      ['--pr', '7', '--step', 'deploy', '--detail', 'x'],
      ['--pr', 'abc', '--step', 'plan', '--detail', 'x'],
      ['--pr', '0', '--step', 'plan', '--detail', 'x'],
      ['--pr', '7', '--step', 'plan'],
      ['--pr', '7', '--step', 'plan', '--detail', ''],
      ['--pr', '7', '--step', 'plan', '--detail', 'x'.repeat(NOW_TEXT_MAX + 1)],
      ['--pr', '7', '--step', 'plan', '--detail', 'see https://example.invalid/'],
      ['--pr', '7', '--step', 'plan', '--detail', 'ends -->'],
      ['--pr', '7', '--step', 'plan', '--detail', 'x', '--log', ''],
      ['--pr', '7', '--step', 'waiting', '--detail', 'x'],
      ['--pr', '7', '--step', 'plan', '--detail', 'x', '--waiting', 'why?'],
      ['--pr', '7', '--step', 'plan', '--detail', 'x', '--unknown', 'y'],
      ['--pr', '7', '--step', 'plan', '--detail', 'x', 'positional'],
    ];
    for (const argv of cases) {
      const gh = fakeGh({ body: nowBody() });
      const { code, lines } = run(argv, gh);
      assert.equal(code, 2, argv.join(' '));
      assert.equal(gh.calls.length, 0, argv.join(' '));
      assert.ok(lines[0].startsWith('progress-now REFUSED '), lines[0]);
    }
    assert.equal(typeof readOptions(['--pr', '7', '--step', 'plan', '--detail', 'x']), 'object');
  });

  test('a failed or unreadable view never edits; a failed edit exits 1', () => {
    for (const gh of [fakeGh({ viewStatus: 1 }), fakeGh({ viewStdout: 'not json' })]) {
      const { code, edit } = run(['--pr', '7', '--step', 'plan', '--detail', 'x'], gh);
      assert.equal(code, 1);
      assert.equal(edit, undefined);
    }
    const gh = fakeGh({ editStatus: 1 });
    const { code, lines } = run(['--pr', '7', '--step', 'plan', '--detail', 'x'], gh);
    assert.equal(code, 1);
    assert.ok(lines.at(-1).startsWith('progress-now FAIL gh pr edit 7'));
  });

  test('replaces a malformed previous block and says so', () => {
    const gh = fakeGh({ body: nowBody(['step: nonsense']) });
    const { code, lines, edit } = run(['--pr', '7', '--step', 'plan', '--detail', 'x'], gh);
    assert.equal(code, 0);
    assert.ok(lines.some((line) => line.includes('NOTE the previous block could not be read')));
    assert.equal(parseNowBlock(edit.input).block.log.length, 1);
  });

  test('keeps the text after a closed block', () => {
    const body = `${nowBody()}\n## Testing\n\n- node --test\n`;
    const gh = fakeGh({ body });
    const { code, edit } = run(['--pr', '7', '--step', 'checks', '--detail', 'running'], gh);
    assert.equal(code, 0);
    assert.ok(edit.input.startsWith('## Summary\n\nFixture description.\n\n<!-- fixora-now\n'));
    assert.ok(edit.input.endsWith('-->\n\n## Testing\n\n- node --test\n'), edit.input);
    assert.equal(parseNowBlock(edit.input).block.step, 'checks');
  });

  test('refuses a description with an unclosed block and never edits it', () => {
    const body = '## Summary\n\n<!-- fixora-now\nstep: plan\n\n## Testing\n\nMust survive.\n';
    const gh = fakeGh({ body });
    const { code, lines, edit } = run(['--pr', '7', '--step', 'checks', '--detail', 'x'], gh);
    assert.equal(code, 2);
    assert.equal(edit, undefined);
    assert.equal(gh.calls.length, 1);
    assert.ok(lines[0].startsWith('progress-now REFUSED LIVE_NOW_UNCLOSED '), lines[0]);
    assert.ok(!lines.join('\n').includes('Must survive'));
  });

  test('a failed gh call prints the first stderr line, never the description', () => {
    const view = fakeGh({
      viewStatus: 1,
      stderr: '\nGraphQL: Could not resolve to a PullRequest with the number of 999.\nmore detail',
    });
    const viewed = run(['--pr', '999', '--step', 'plan', '--detail', 'x'], view);
    assert.equal(viewed.code, 1);
    assert.equal(
      viewed.lines.at(-1),
      'progress-now FAIL gh pr view 999 exited 1: GraphQL: Could not resolve to a PullRequest with the number of 999.',
    );
    const edit = fakeGh({
      body: `${nowBody()}SECRET-BODY-TEXT`,
      editStatus: 4,
      stderr: 'To get started with GitHub CLI, please run:  gh auth login\n',
    });
    const edited = run(['--pr', '7', '--step', 'plan', '--detail', 'x'], edit);
    assert.equal(edited.code, 1);
    assert.equal(
      edited.lines.at(-1),
      'progress-now FAIL gh pr edit 7 exited 4: To get started with GitHub CLI, please run:  gh auth login',
    );
    assert.ok(!edited.lines.join('\n').includes('SECRET-BODY-TEXT'));
    const quiet = run(['--pr', '7', '--step', 'plan', '--detail', 'x'], fakeGh({ viewStatus: 1 }));
    assert.equal(quiet.lines.at(-1), 'progress-now FAIL gh pr view 7 exited 1');
    assert.equal(firstErrorLine(`bad\u001b[31m line ${'x'.repeat(300)}`).length, 200);
    assert.equal(firstErrorLine(undefined), '');
  });

  test('the operating model places the live Now status rule in section 7, cited by step 2', () => {
    const model = readFileSync(
      new URL(
        '../../docs/00-governance/claude-led-engineering-operating-model.md',
        import.meta.url,
      ),
      'utf8',
    );
    const rule = model.indexOf('**Live Now status.**');
    assert.equal(model.indexOf('**Live Now status.**', rule + 1), -1, 'stated once');
    assert.ok(rule > model.indexOf('\n# 7. Progress reporting'), 'after the section 7 heading');
    assert.ok(rule < model.indexOf('\n# 8. '), 'before section 8');
    const stepTwo = model.slice(model.indexOf('2. **Plan.**'), model.indexOf('3. **Decisions.**'));
    assert.ok(stepTwo.includes('(live Now status, section 7)'), stepTwo);
  });
});
