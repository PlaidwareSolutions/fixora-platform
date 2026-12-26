import type { LabelReaderPort } from '@fixora/domain-diagnosis-ai/application';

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
