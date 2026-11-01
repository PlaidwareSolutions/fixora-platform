/**
 * Tests for the "Now" status block format (live-now.mjs): parsing, every malformed case with its
 * stable code, the text and log limits, formatting, the body update the helper performs, selection
 * across open pull requests, and the view model the Worker builds from it.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { NOW_MS, nowBody } from '../test-support/github-fixture.mjs';
import {
  NOW_FUTURE_MAX_MS,
  NOW_LOG_MAX,
  NOW_STEPS,
  NOW_TEXT_MAX,
  NOW_TRACK,
  NowFormatError,
  findNowBlocks,
  formatNowBlock,
  formatStamp,
  parseNowBlock,
  parseStamp,
  selectNowBlock,
  textProblem,
  updateNowBody,
} from './live-now.mjs';
import { STALL_AFTER_MS, nowOf } from './live-model.mjs';

const VALID = [
  'step: research',
  'detail: 2 of 3 research agents done; plan draft and critique follow',
  'updated: 2026-11-01T15:10Z',
  'log: 2026-11-01T14:52Z research | research started',
  'log: 2026-11-01T15:10Z plan | plan draft started',
];
const block = (lines) => `<!-- fixora-now\n${lines.join('\n')}\n-->`;
const codeOf = (body) => parseNowBlock(body).error;
const at = (iso) => Date.parse(iso);

describe('parseNowBlock', () => {
  test('reads a valid block anywhere in a body, with CRLF line endings too', () => {
    const body = `## Summary\n\nText.\n\n${block(VALID)}\n\nMore text.`;
    const { block: parsed, error } = parseNowBlock(body);
    assert.equal(error, null);
    assert.deepEqual(parsed, {
      step: 'research',
      detail: '2 of 3 research agents done; plan draft and critique follow',
      updated: '2026-11-01T15:10Z',
      log: [
        { at: '2026-11-01T14:52Z', step: 'research', text: 'research started' },
        { at: '2026-11-01T15:10Z', step: 'plan', text: 'plan draft started' },
      ],
    });
    assert.deepEqual(parseNowBlock(body.replace(/\n/g, '\r\n')).block, parsed);
    assert.deepEqual(
      parseNowBlock(block(['  step: plan', '', ...VALID.slice(1)])).block.step,
      'plan',
    );
  });

  test('accepts a waiting step with its question and a block without log lines', () => {
    const waiting = parseNowBlock(
      block([
        'step: waiting',
        'detail: spend approval',
        'updated: 2026-11-01T15:10Z',
        'waiting: Approve the $50 cap?',
      ]),
    );
    assert.equal(waiting.error, null);
    assert.equal(waiting.block.waiting, 'Approve the $50 cap?');
    assert.deepEqual(waiting.block.log, []);
    for (const step of NOW_STEPS.filter((name) => name !== 'waiting')) {
      assert.equal(codeOf(block([`step: ${step}`, ...VALID.slice(1)])), null, step);
    }
  });

  test('absent blocks are not errors', () => {
    for (const body of [null, undefined, 42, '', 'plain text', '<!-- another comment -->']) {
      assert.deepEqual(parseNowBlock(body), { block: null, error: null });
    }
    // A marker not alone on its line is not a block.
    assert.deepEqual(parseNowBlock('<!-- fixora-now step: plan -->'), { block: null, error: null });
  });

  test('reads only a marker at the start of its line, outside fenced code', () => {
    const inner = `${VALID.join('\n')}\n-->`;
    for (const body of [
      `Example: <!-- fixora-now\n${inner}`,
      `  <!-- fixora-now\n${inner}`,
      `> <!-- fixora-now\n${inner}`,
      `Intro\n\n\`\`\`text\n<!-- fixora-now\n${inner}\n\`\`\`\n`,
      `~~~~\n<!-- fixora-now\n${inner}\n~~~~\n`,
      // An unclosed fence runs to the end of the body.
      `\`\`\`\n<!-- fixora-now\n${inner}\n`,
      // A shorter or different closing fence does not close it.
      `\`\`\`\`\n\`\`\`\n~~~~\n<!-- fixora-now\n${inner}\n`,
    ]) {
      assert.deepEqual(findNowBlocks(body), [], body);
      assert.deepEqual(parseNowBlock(body), { block: null, error: null }, body);
    }
    // A fenced example does not hide or duplicate the real block after the fence.
    const real = `\`\`\`text\n${block(VALID)}\n\`\`\`\n\n${block(VALID)}\r\nAfter`;
    assert.equal(findNowBlocks(real).length, 1);
    assert.equal(parseNowBlock(real).block.step, 'research');
    // An inline code span with a backtick fence-like start is not a fence.
    const inline = `\`\`\`not a fence\` here\n${block(VALID)}`;
    assert.equal(parseNowBlock(inline).error, null);
    assert.equal(parseNowBlock(inline).block.step, 'research');
  });

  test('with the reader clock, a time more than ten minutes ahead is invalid', () => {
    const updatedAt = (stamp, extra = []) =>
      block([VALID[0], VALID[1], `updated: ${stamp}`, ...extra]);
    const nowMs = at('2026-11-01T15:00:30Z');
    assert.equal(NOW_FUTURE_MAX_MS, 10 * 60_000);
    assert.equal(parseNowBlock(updatedAt('2026-11-01T15:10Z'), { nowMs }).error, null);
    assert.equal(
      parseNowBlock(updatedAt('2026-11-01T15:11Z'), { nowMs }).error,
      'LIVE_NOW_TIME_INVALID',
    );
    assert.equal(
      parseNowBlock(updatedAt('2026-11-01T14:00Z', ['log: 2026-11-02T09:00Z plan | x']), {
        nowMs,
      }).error,
      'LIVE_NOW_TIME_INVALID',
    );
    // Without a clock (format checks only) the same block parses.
    assert.equal(parseNowBlock(updatedAt('2030-01-01T00:00Z')).error, null);
  });

  test('every malformed case has a stable code', () => {
    const cases = [
      [`${block(VALID)}\n${block(VALID)}`, 'LIVE_NOW_DUPLICATE'],
      [`<!-- fixora-now\n${VALID.join('\n')}\n`, 'LIVE_NOW_UNCLOSED'],
      [block([...VALID, 'not a key value line']), 'LIVE_NOW_LINE_INVALID'],
      [block([...VALID, 'owner: someone']), 'LIVE_NOW_LINE_INVALID'],
      [block([...VALID, 'step: plan']), 'LIVE_NOW_LINE_INVALID'],
      [block([...VALID, 'log: 2026-11-01T15:10Z plan without a bar']), 'LIVE_NOW_LINE_INVALID'],
      [block(VALID.filter((line) => !line.startsWith('detail'))), 'LIVE_NOW_KEY_MISSING'],
      [block(VALID.filter((line) => !line.startsWith('updated'))), 'LIVE_NOW_KEY_MISSING'],
      [block(VALID.filter((line) => !line.startsWith('step'))), 'LIVE_NOW_KEY_MISSING'],
      [block(['step: deploy', ...VALID.slice(1)]), 'LIVE_NOW_STEP_UNKNOWN'],
      [block(['step: Research', ...VALID.slice(1)]), 'LIVE_NOW_STEP_UNKNOWN'],
      [block([...VALID, 'log: 2026-11-01T15:11Z deploy | x']), 'LIVE_NOW_STEP_UNKNOWN'],
      [block([VALID[0], VALID[1], 'updated: 2026-11-01T15:10:00Z']), 'LIVE_NOW_TIME_INVALID'],
      [block([VALID[0], VALID[1], 'updated: 2026-02-31T15:10Z']), 'LIVE_NOW_TIME_INVALID'],
      [block([VALID[0], VALID[1], 'updated: yesterday']), 'LIVE_NOW_TIME_INVALID'],
      [block([...VALID, 'log: 2026-11-01 plan | x']), 'LIVE_NOW_TIME_INVALID'],
      [block([VALID[0], 'detail:', VALID[2]]), 'LIVE_NOW_TEXT_INVALID'],
      [
        block([VALID[0], `detail: ${'x'.repeat(NOW_TEXT_MAX + 1)}`, VALID[2]]),
        'LIVE_NOW_TEXT_INVALID',
      ],
      [block([...VALID, 'log: 2026-11-01T15:11Z plan |']), 'LIVE_NOW_TEXT_INVALID'],
      [block(['step: waiting', VALID[1], VALID[2]]), 'LIVE_NOW_WAITING_MISSING'],
      [block([...VALID, 'waiting: a question']), 'LIVE_NOW_WAITING_UNEXPECTED'],
      [
        block([...VALID, ...Array.from({ length: 4 }, () => 'log: 2026-11-01T15:10Z plan | x')]),
        'LIVE_NOW_LOG_LIMIT',
      ],
    ];
    for (const [body, code] of cases) assert.equal(codeOf(body), code, body);
  });

  test('length caps: exactly the maximum is accepted, one more is refused', () => {
    const max = 'x'.repeat(NOW_TEXT_MAX);
    assert.equal(codeOf(block([VALID[0], `detail: ${max}`, VALID[2]])), null);
    assert.equal(textProblem(max), null);
    assert.match(textProblem(`${max}x`), /longer than 200/);
    const five = Array.from({ length: NOW_LOG_MAX }, () => 'log: 2026-11-01T15:10Z plan | x');
    assert.equal(codeOf(block([...VALID.slice(0, 3), ...five])), null);
  });

  test('refuses text the page could not show or the comment could not hold', () => {
    const address = ['someone', 'example.test'].join('@');
    for (const text of [
      'see https://example.invalid/page',
      'x onerror=alert(1)',
      'javascript:alert(1)',
      `ask ${address}`,
      'ends the comment -->',
      'opens <!-- another',
      'tab\there',
      'bidi \u202e text',
      ' padded',
    ]) {
      assert.notEqual(textProblem(text), null, text);
    }
    for (const text of [
      '<script>alert(1)</script> "q" & <b>b</b>',
      'a | bar is fine',
      'see https://github.com/PlaidwareSolutions/fixora-platform/pull/120',
    ]) {
      assert.equal(textProblem(text), null, text);
    }
  });
});

describe('stamps', () => {
  test('minute precision, real calendar minutes only', () => {
    assert.equal(formatStamp(at('2026-11-01T15:10:59.999Z')), '2026-11-01T15:10Z');
    assert.equal(parseStamp('2026-11-01T15:10Z'), at('2026-11-01T15:10:00Z'));
    for (const bad of ['2026-11-01T24:00Z', '2026-13-01T10:00Z', '2026-11-01T15:10', null]) {
      assert.equal(parseStamp(bad), null, String(bad));
    }
  });
});

describe('formatNowBlock and updateNowBody', () => {
  const nowMs = at('2026-11-01T15:30:42Z');

  test('formats canonically and round-trips', () => {
    const { block: parsed } = parseNowBlock(block(VALID));
    const text = formatNowBlock(parsed);
    assert.equal(text, block(VALID));
    assert.deepEqual(parseNowBlock(text).block, parsed);
    assert.throws(() => formatNowBlock({ ...parsed, step: 'nope' }), NowFormatError);
  });

  test('replaces an existing block in place and keeps the rest of the body', () => {
    const body = `Intro\r\n\r\n${block(VALID)}\r\n\r\nOutro`;
    const result = updateNowBody(body, { step: 'implement', detail: 'writing the parser', nowMs });
    assert.ok(result.body.startsWith('Intro\r\n\r\n<!-- fixora-now\nstep: implement\n'));
    assert.ok(result.body.endsWith('-->\r\n\r\nOutro'));
    assert.equal(result.previousError, null);
    const parsed = parseNowBlock(result.body).block;
    assert.equal(parsed.updated, '2026-11-01T15:30Z');
    assert.deepEqual(parsed.log.at(-1), {
      at: '2026-11-01T15:30Z',
      step: 'implement',
      text: 'writing the parser',
    });
    assert.equal(parsed.log.length, 3);
  });

  test('appends a block to a body without one, or to an empty body', () => {
    const appended = updateNowBody('## Summary\n\nText.\n\n', {
      step: 'plan',
      detail: 'plan draft',
      logText: 'plan started',
      nowMs,
    });
    assert.ok(appended.body.startsWith('## Summary\n\nText.\n\n<!-- fixora-now\nstep: plan\n'));
    assert.equal(parseNowBlock(appended.body).block.log[0].text, 'plan started');
    for (const empty of ['', null]) {
      const fresh = updateNowBody(empty, { step: 'plan', detail: 'plan draft', nowMs });
      assert.ok(fresh.body.startsWith('<!-- fixora-now\n'));
      assert.equal(parseNowBlock(fresh.body).block.log.length, 1);
    }
  });

  test('keeps the newest five log lines and logs the question while waiting', () => {
    let body = '';
    for (let index = 0; index < 7; index += 1) {
      body = updateNowBody(body, {
        step: NOW_TRACK[index],
        detail: `step ${index}`,
        nowMs: nowMs + index * 60_000,
      }).body;
    }
    const parsed = parseNowBlock(body).block;
    assert.equal(parsed.log.length, NOW_LOG_MAX);
    assert.deepEqual(
      parsed.log.map((entry) => entry.text),
      ['step 2', 'step 3', 'step 4', 'step 5', 'step 6'],
    );
    const waiting = updateNowBody(body, {
      step: 'waiting',
      detail: 'paused',
      waiting: 'Approve the plan?',
      nowMs,
    });
    assert.equal(parseNowBlock(waiting.body).block.log.at(-1).text, 'Approve the plan?');
  });

  test('replaces duplicates and malformed blocks, reporting the old error', () => {
    const duplicate = updateNowBody(`A\n${block(VALID)}\nB\n${block(VALID)}\nC`, {
      step: 'checks',
      detail: 'running checks',
      nowMs,
    });
    assert.equal(duplicate.previousError, 'LIVE_NOW_DUPLICATE');
    assert.equal(findNowBlocks(duplicate.body).length, 1);
    assert.ok(
      duplicate.body.startsWith('A\n<!-- fixora-now') && duplicate.body.endsWith('\nB\n\nC'),
    );
    assert.equal(parseNowBlock(duplicate.body).block.log.length, 1);

    const malformed = updateNowBody(`A\n${block(['step: nonsense'])}\nB`, {
      step: 'checks',
      detail: 'running checks',
      nowMs,
    });
    assert.equal(malformed.previousError, 'LIVE_NOW_KEY_MISSING');
    assert.ok(malformed.body.endsWith('-->\nB'));
  });

  test('refuses an unclosed block instead of deleting the text after it', () => {
    for (const body of [
      'A\n<!-- fixora-now\nstep: plan\n\n## Testing\n\nThe rest of the description.',
      `A\n${block(VALID)}\n<!-- fixora-now\nstep: plan\nMore text.`,
    ]) {
      assert.throws(
        () => updateNowBody(body, { step: 'checks', detail: 'running checks', nowMs }),
        (error) => error instanceof NowFormatError && error.code === 'LIVE_NOW_UNCLOSED',
      );
    }
  });

  test('always writes the current time, replacing a block dated in the future', () => {
    const future = block([VALID[0], VALID[1], 'updated: 2026-11-02T09:00Z']);
    const result = updateNowBody(`A\n${future}\nB`, {
      step: 'implement',
      detail: 'writing the parser',
      nowMs,
    });
    assert.equal(result.previousError, 'LIVE_NOW_TIME_INVALID');
    const parsed = parseNowBlock(result.body, { nowMs }).block;
    assert.equal(parsed.updated, formatStamp(nowMs));
    assert.deepEqual(
      parsed.log.map((entry) => entry.at),
      [formatStamp(nowMs)],
    );
    assert.ok(result.body.endsWith('-->\nB'));
  });

  test('throws for an invalid new block', () => {
    const bad = [
      { step: 'deploy', detail: 'x' },
      { step: 'plan', detail: '' },
      { step: 'waiting', detail: 'x' },
      { step: 'plan', detail: 'x', waiting: 'why?' },
      { step: 'plan', detail: 'x', logText: 'y'.repeat(NOW_TEXT_MAX + 1) },
    ];
    for (const options of bad) {
      assert.throws(() => updateNowBody('', { ...options, nowMs }), NowFormatError);
    }
    assert.throws(() => updateNowBody('', { step: 'plan', detail: 'x' }), TypeError);
  });
});

describe('selectNowBlock and nowOf', () => {
  const pull = (number, updated, pullUpdated = '2026-10-31T17:00:00Z', extra = {}) => ({
    number,
    title: `FIX-DEP-00${number % 10} something`,
    head: { ref: `req/FIX-DEP-00${number % 10}-x` },
    updated_at: pullUpdated,
    body: updated
      ? nowBody(['step: plan', `detail: block of #${number}`, `updated: ${updated}`])
      : 'no block here',
    ...extra,
  });

  test('picks the most recently updated valid block and lists malformed ones', () => {
    const pulls = [
      pull(1, '2026-10-31T17:10Z'),
      pull(2, '2026-10-31T17:40Z'),
      pull(3, null),
      { ...pull(4, '2026-10-31T17:59Z'), body: nowBody(['step: plan']) },
      { number: 5, body: null },
      { number: 'x', body: nowBody() },
    ];
    const selected = selectNowBlock(pulls);
    assert.equal(selected.pull.number, 2);
    assert.equal(selected.block.detail, 'block of #2');
    assert.deepEqual(selected.issues, [{ number: 4, code: 'LIVE_NOW_KEY_MISSING' }]);
    assert.deepEqual(selectNowBlock(null), { pull: null, block: null, issues: [] });
  });

  test('a block dated in the future neither wins nor hides staleness', () => {
    const pulls = [pull(1, '2026-10-31T13:00Z'), pull(2, '2026-11-01T09:00Z')];
    const selected = selectNowBlock(pulls, { nowMs: NOW_MS });
    assert.equal(selected.pull.number, 1);
    assert.deepEqual(selected.issues, [{ number: 2, code: 'LIVE_NOW_TIME_INVALID' }]);
    // Without the clock the future block would have won.
    assert.equal(selectNowBlock(pulls).pull.number, 2);
    const { item } = nowOf({ openPulls: { data: pulls } }, NOW_MS);
    assert.equal(item.number, 1);
    assert.equal(item.stale, true);
    assert.deepEqual(nowOf({ openPulls: { data: [pulls[1]] } }, NOW_MS), {
      item: null,
      issue: { number: 2, code: 'LIVE_NOW_TIME_INVALID' },
    });
    // Within the ten-minute skew it is accepted and reads as just updated.
    const skewed = nowOf({ openPulls: { data: [pull(3, '2026-10-31T18:10Z')] } }, NOW_MS);
    assert.equal(skewed.item.idleMs, 0);
    assert.equal(skewed.item.stale, false);
  });

  test('breaks ties by pull request update time, then number', () => {
    const same = '2026-10-31T17:40Z';
    assert.equal(
      selectNowBlock([pull(6, same, '2026-10-31T17:00:00Z'), pull(7, same, '2026-10-31T17:50:00Z')])
        .pull.number,
      7,
    );
    assert.equal(selectNowBlock([pull(9, same), pull(8, same)]).pull.number, 9);
  });

  test('nowOf builds the tile model, marks staleness strictly past the limit', () => {
    const snapshot = (updated) => ({ openPulls: { data: [pull(4, updated)] } });
    const fresh = nowOf(snapshot('2026-10-31T17:52Z'), NOW_MS);
    assert.equal(fresh.issue, null);
    assert.equal(fresh.item.requirementId, 'FIX-DEP-004');
    assert.equal(fresh.item.url, 'https://github.com/PlaidwareSolutions/fixora-platform/pull/4');
    assert.equal(fresh.item.stepLabel, 'Plan');
    assert.equal(fresh.item.trackIndex, 1);
    assert.equal(fresh.item.stale, false);
    const boundary = nowOf(snapshot('2026-10-31T14:00Z'), NOW_MS);
    assert.equal(boundary.item.idleMs, STALL_AFTER_MS);
    assert.equal(boundary.item.stale, false);
    assert.equal(nowOf(snapshot('2026-10-31T13:59Z'), NOW_MS).item.stale, true);

    const malformed = nowOf({ openPulls: { data: [pull(4, 'bad')] } }, NOW_MS);
    assert.deepEqual(malformed, {
      item: null,
      issue: { number: 4, code: 'LIVE_NOW_TIME_INVALID' },
    });
    assert.deepEqual(nowOf({ openPulls: { error: 'LIVE_GITHUB_HTTP_500' } }, NOW_MS), {
      item: null,
      issue: null,
    });
  });

  test('while waiting, the track shows the newest track step of the log, newest first', () => {
    const body = nowBody([
      'step: waiting',
      'detail: plan decision D3 is an owner decision',
      'updated: 2026-10-31T17:55Z',
      'waiting: Approve a staging environment?',
      'log: 2026-10-31T17:20Z research | research started',
      'log: 2026-10-31T17:50Z plan | plan drafted',
      'log: 2026-10-31T17:55Z waiting | Approve a staging environment?',
    ]);
    const { item } = nowOf({ openPulls: { data: [{ ...pull(4, null), body }] } }, NOW_MS);
    assert.equal(item.waiting, 'Approve a staging environment?');
    assert.equal(item.stepLabel, 'Waiting on you');
    assert.equal(item.trackIndex, NOW_TRACK.indexOf('plan'));
    assert.equal(item.paused, false);
    assert.deepEqual(
      item.log.map((entry) => entry.iso),
      ['2026-10-31T17:55Z', '2026-10-31T17:50Z', '2026-10-31T17:20Z'],
    );
  });

  test('while waiting with no track step in the log, no step is current and the item is paused', () => {
    const body = nowBody([
      'step: waiting',
      'detail: blocked before research',
      'updated: 2026-10-31T17:55Z',
      'waiting: Which requirement comes next?',
      'log: 2026-10-31T17:55Z waiting | Which requirement comes next?',
    ]);
    const { item } = nowOf({ openPulls: { data: [{ ...pull(4, null), body }] } }, NOW_MS);
    assert.equal(item.trackIndex, -1);
    assert.equal(item.paused, true);
    const working = nowOf({ openPulls: { data: [pull(4, '2026-10-31T17:52Z')] } }, NOW_MS);
    assert.equal(working.item.paused, false);
  });
});
