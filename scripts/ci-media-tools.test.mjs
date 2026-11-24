/** FIX-DIAG-009 (security review M3): the FFmpeg install step runs exactly two apt commands. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { INSTALL_COMMANDS, main } from './ci-media-tools.mjs';

test('installs the distribution ffmpeg package only, then records its version', () => {
  const calls = [];
  const lines = [];
  const code = main(
    (command, args) => {
      calls.push([command, ...args]);
      return command === '/usr/bin/ffmpeg' ? 'ffmpeg version 6.1.1-3ubuntu5\nbuilt with gcc' : '';
    },
    (line) => lines.push(line),
  );
  assert.equal(code, 0);
  assert.deepEqual(calls, [
    ['sudo', 'apt-get', 'update', '-qq'],
    ['sudo', 'apt-get', 'install', '-y', '-qq', '--no-install-recommends', 'ffmpeg'],
    ['/usr/bin/ffmpeg', '-hide_banner', '-version'],
  ]);
  assert.equal(INSTALL_COMMANDS.length, 2);
  assert.deepEqual(lines, ['ci-media-tools OK ffmpeg version 6.1.1-3ubuntu5']);
});

test('a failed install fails the step', () => {
  const code = main(
    () => {
      throw new Error('apt failed');
    },
    () => undefined,
  );
  assert.equal(code, 1);
});
