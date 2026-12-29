import type {
  LabelReaderPort,
  LabelReadingComposition,
} from '@fixora/domain-diagnosis-ai/application';

/** Test-only: a day with room for every read, for a test that is not about the day's limits. */
export const ROOM_FOR_THE_DAY: Pick<
  LabelReadingComposition,
  'dailyReadLimit' | 'dailySpendLimitMicroUsd' | 'dayAllowance'
> = Object.freeze({
  dailyReadLimit: 1_000_000,
  dailySpendLimitMicroUsd: 1_000_000_000,
  dayAllowance: { take: () => Promise.resolve('ALLOWED' as const) },
});

/** Test-only: answers what the test scripted and keeps no photo. It is in no shipped module. */
export interface ScriptedLabelReader extends LabelReaderPort {
  readonly calls: number;
}

export function createScriptedLabelReader(
  answer: (...call: Parameters<LabelReaderPort['readLabel']>) => unknown,
): ScriptedLabelReader {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async readLabel(...call) {
      calls += 1;
      return Promise.resolve(answer(...call));
    },
  };
}
