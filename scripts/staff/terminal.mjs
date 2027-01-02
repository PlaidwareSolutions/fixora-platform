/** The one way the staff tools ask something at the terminal. Dependency free; no secret is kept. */

/**
 * The terminal for the whole run. Raw mode, so the terminal itself echoes nothing, is on before
 * anything is written and until `close`; this reader shows what may be shown. Input that arrived
 * before a question is kept for it, except for a `fresh` one.
 *
 * `errors.usage()` and `errors.interrupted()` make the tool's own errors. Control C ends the open
 * question; with none open it calls `onIdleInterrupt`, or, without one, only stops later questions
 * (`stopped`). Close it before a child process takes the terminal.
 */
export function openTerminal(stdin, stderr, errors, onIdleInterrupt) {
  if (!stdin.isTTY) throw errors.usage();
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  let waiting = [];
  let current;
  let value = '';
  let interrupted = false;
  const settle = (action) => {
    const asked = current;
    current = undefined;
    value = '';
    stderr.write('\n');
    action(asked);
  };
  const stop = () => {
    interrupted = true;
    waiting = [];
    if (current !== undefined) {
      settle(({ fail }) => fail(errors.interrupted()));
    }
  };
  const pump = () => {
    while (current !== undefined && waiting.length > 0) {
      const key = waiting.shift();
      if (key === '\r' || key === '\n') {
        const answer = value;
        settle(({ done }) => done(answer));
      } else if (key === '\u007f' || key === '\b') {
        if (value !== '' && !current.hidden) stderr.write('\b \b');
        value = value.slice(0, -1);
      } else if (key >= ' ') {
        value += key;
        if (!current.hidden) stderr.write(key);
      }
    }
  };
  const onData = (chunk) => {
    // a paste may arrive wrapped in the terminal's own marks
    const text = chunk.replaceAll('\u001b[200~', '').replaceAll('\u001b[201~', '');
    if (text.includes('\u0003')) {
      if (current === undefined && onIdleInterrupt !== undefined) onIdleInterrupt();
      else stop();
      return;
    }
    waiting.push(...text);
    pump();
  };
  stdin.on('data', onData);
  stdin.on('end', stop);
  stdin.resume();
  return {
    ask(question, { hidden = false, fresh = false } = {}) {
      if (interrupted) throw errors.interrupted();
      if (fresh) waiting = [];
      stderr.write(`${question}${hidden ? ' (hidden)' : ''}: `);
      return new Promise((done, fail) => {
        current = { done, fail, hidden };
        pump();
      });
    },
    stop,
    stopped: () => interrupted,
    close() {
      stdin.off('data', onData);
      stdin.off('end', stop);
      stdin.setRawMode(false);
      stdin.pause();
    },
  };
}

/** For the end of a run: a terminal that is gone has no echo to turn on again. */
export function closeQuietly(terminal) {
  try {
    terminal?.close();
  } catch {
    // nothing is left to restore
  }
}
