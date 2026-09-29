import { describe, expect, test, vi } from 'vitest';

import type { LogRecord } from './record.js';
import { createJsonLineSink, createMemorySink, createStdoutSink } from './sinks.js';

const record: LogRecord = Object.freeze({
  timestamp: '2026-01-01T00:00:00.000Z',
  level: 'info',
  message: 'hello',
  service_name: 'fixora-api',
  service_version: 'v1',
  environment: 'development',
  request_id: 'r-1',
});

describe('sinks (S-13, S-14)', () => {
  test('the memory sink keeps records and clears', () => {
    const sink = createMemorySink();
    sink.write(record);
    sink.write(record);
    expect(sink.records).toEqual([record, record]);
    sink.clear();
    expect(sink.records).toEqual([]);
  });

  test('the JSON line sink writes one JSON object per line', () => {
    const lines: string[] = [];
    const sink = createJsonLineSink((line) => lines.push(line));
    sink.write(record);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.endsWith('\n')).toBe(true);
    expect(lines[0]?.split('\n')).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? '')).toEqual(record);
    expect(() => createJsonLineSink(undefined as never)).toThrow(TypeError);
  });

  test('the stdout sink writes the line to process.stdout', () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      createStdoutSink().write(record);
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0]?.[0]).toBe(`${JSON.stringify(record)}\n`);
    } finally {
      write.mockRestore();
    }
  });
});
