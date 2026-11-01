import type { TelemetryExporter, TelemetryRecord } from './telemetry.js';

/**
 * Test-only (lint forbids this entry outside test files). The test exporter of FIX-OBS-002 AC-01: it
 * keeps every record it receives, in order.
 */
export interface MemoryExporter extends TelemetryExporter {
  readonly records: readonly TelemetryRecord[];
  clear(): void;
}

export function createMemoryExporter(): MemoryExporter {
  const records: TelemetryRecord[] = [];
  return {
    get records() {
      return records;
    },
    export(record: TelemetryRecord): void {
      records.push(record);
    },
    clear(): void {
      records.length = 0;
    },
  };
}
