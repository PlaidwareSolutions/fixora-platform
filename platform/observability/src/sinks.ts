import type { LogRecord } from './record.js';

/**
 * Where records go (approved decisions S-13 and S-14). No vendor or transport is prescribed by
 * any source and the final observability provider is an unresolved decision (Architecture
 * Constitution section 33), so a sink is an interface with a test fake and a JSON-line writer. A
 * sink may throw; the logger contains it.
 */
export interface LogSink {
  write(record: LogRecord): void;
}

/** The test fake: keeps every record it receives. */
export interface MemorySink extends LogSink {
  readonly records: readonly LogRecord[];
  clear(): void;
}

export function createMemorySink(): MemorySink {
  const records: LogRecord[] = [];
  return {
    records,
    write(record) {
      records.push(record);
    },
    clear() {
      records.length = 0;
    },
  };
}

/**
 * One JSON object per line (Initial Deployment Specification section 45: structured JSON logs),
 * handed to the given writer. Records are already JSON-safe, so serialisation cannot fail on
 * their content.
 */
export function createJsonLineSink(write: (line: string) => void): LogSink {
  if (typeof write !== 'function') {
    throw new TypeError('createJsonLineSink: write must be a function');
  }
  return {
    write(record) {
      write(`${JSON.stringify(record)}\n`);
    },
  };
}

/**
 * JSON lines on the process's standard output, which the deployment platform captures. Writes
 * are best effort: nothing is buffered or retried here, and a failing write surfaces through the
 * logger's `onSinkError` hook.
 */
export function createStdoutSink(): LogSink {
  return createJsonLineSink((line) => {
    process.stdout.write(line);
  });
}
