import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, test } from 'node:test';

import { closeQuietly, openTerminal } from './terminal.mjs';

const SECRET = 'canary-typed-secret-0123456789';
const coded = (code) => Object.assign(new Error(code), { code });
const ERRORS = { usage: () => coded('USAGE'), interrupted: () => coded('INTERRUPTED') };

describe('the terminal', () => {
  function fakeTerminal() {
    const events = [];
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode: (on) => events.push(on ? 'RAW' : 'COOKED'),
      setEncoding: () => undefined,
      resume: () => undefined,
      pause: () => undefined,
    });
    const shown = () => events.filter((one) => one !== 'RAW' && one !== 'COOKED').join('');
    return { stdin, stderr: { write: (text) => events.push(text) }, events, shown };
  }

  test('the echo is off before anything is written and until the end', async () => {
    const fake = fakeTerminal();
    const terminal = openTerminal(fake.stdin, fake.stderr, ERRORS);
    assert.deepEqual(fake.events, ['RAW']);
    // a paste that is faster than the question
    fake.stdin.emit('data', `\u001b[200~${SECRET}\u001b[201~\r`);
    assert.equal(await terminal.ask('Secret', { hidden: true }), SECRET);
    const next = terminal.ask('Email');
    fake.stdin.emit('data', 'ab\u007fc\r');
    assert.equal(await next, 'ac');
    terminal.close();
    assert.deepEqual(
      fake.events.filter((one) => one === 'RAW' || one === 'COOKED'),
      ['RAW', 'COOKED'],
    );
    assert.equal(fake.shown(), 'Secret (hidden): \nEmail: ab\b \bc\n');
  });

  test('a fresh question drops what was typed before it', async () => {
    const fake = fakeTerminal();
    const terminal = openTerminal(fake.stdin, fake.stderr, ERRORS);
    fake.stdin.emit('data', `${SECRET}\r${SECRET}\ryes\r`);
    assert.equal(await terminal.ask('Secret', { hidden: true }), SECRET);
    const confirm = terminal.ask('Type yes', { fresh: true });
    fake.stdin.emit('data', 'no\r');
    assert.equal(await confirm, 'no');
    assert.doesNotMatch(fake.shown(), new RegExp(SECRET));
  });

  test('Control C and a closed input end the question and every later one', async () => {
    for (const end of [(stdin) => stdin.emit('data', '\u0003'), (stdin) => stdin.emit('end')]) {
      const fake = fakeTerminal();
      const terminal = openTerminal(fake.stdin, fake.stderr, ERRORS);
      const asked = terminal.ask('Secret', { hidden: true });
      end(fake.stdin);
      await assert.rejects(asked, { code: 'INTERRUPTED' });
      assert.equal(terminal.stopped(), true);
      assert.throws(() => terminal.ask('Email'), { code: 'INTERRUPTED' });
    }
  });

  test('Control C with no question open goes to the tool, when it wants it', async () => {
    const fake = fakeTerminal();
    let idle = 0;
    const terminal = openTerminal(fake.stdin, fake.stderr, ERRORS, () => {
      idle += 1;
    });
    fake.stdin.emit('data', '\u0003');
    assert.equal(idle, 1);
    assert.equal(terminal.stopped(), false);
    const asked = terminal.ask('Secret', { hidden: true });
    fake.stdin.emit('data', '\u0003');
    await assert.rejects(asked, { code: 'INTERRUPTED' });
    assert.equal(idle, 1);
  });

  test('without a terminal it is a usage error, and closing nothing is fine', () => {
    assert.throws(() => openTerminal({ isTTY: false }, {}, ERRORS), { code: 'USAGE' });
    closeQuietly(undefined);
    closeQuietly({
      close: () => {
        throw new Error('gone');
      },
    });
  });
});

test('no staff tool reads the terminal in a way of its own', () => {
  for (const name of readdirSync(new URL('.', import.meta.url))) {
    if (!name.endsWith('.mjs') || name.endsWith('.test.mjs') || name === 'terminal.mjs') continue;
    const text = readFileSync(new URL(name, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /setRawMode|node:readline|stdin\.(on|read|resume)\b/, name);
  }
});

describe('each tool turns the echo off before its first line and on again at the end', () => {
  const run = (tool, argv) => {
    const program = `
      import { EventEmitter } from 'node:events';
      const events = [];
      const stdin = Object.assign(new EventEmitter(), {
        isTTY: true, setEncoding() {}, resume() {}, pause() {},
        setRawMode: (on) => events.push(on ? 'RAW' : 'COOKED'),
      });
      Object.defineProperty(process, 'stdin', { value: stdin });
      for (const stream of [process.stdout, process.stderr]) {
        stream.write = (text) => { events.push(String(text)); return true; };
      }
      globalThis.fetch = async () => { throw new Error('no network in a test'); };
      const { main } = await import(${JSON.stringify(new URL(tool, import.meta.url).href)});
      const ended = main(${JSON.stringify(argv)}, {});
      // pasted as soon as the tool listens: twice, and with a yes
      stdin.emit('data', ${JSON.stringify(`${SECRET}\r${SECRET}\ryes\r`)});
      const timer = setInterval(() => stdin.emit('data', ${JSON.stringify(`${SECRET}\r`)}), 20);
      await ended;
      clearInterval(timer);
      (await import('node:fs')).writeSync(1, JSON.stringify(events));
      process.exit(0);`;
    const ended = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(ended.status, 0, ended.stderr);
    return JSON.parse(ended.stdout);
  };
  for (const [tool, argv] of [
    ['./staff-sign-in.mjs', ['--environment', 'staging']],
    ['./staff-remove-authenticator.mjs', ['--environment', 'staging']],
    ['./staff-call.mjs', ['call', 'getCurrentUserContext', '--environment', 'staging']],
  ]) {
    test(tool, () => {
      const events = run(tool, argv);
      assert.equal(events[0], 'RAW');
      assert.ok(events.some((one) => one.includes('(hidden): ')));
      assert.equal(events.filter((one) => one === 'COOKED').length, 1);
      assert.doesNotMatch(events.join(''), new RegExp(SECRET));
    });
  }
});
