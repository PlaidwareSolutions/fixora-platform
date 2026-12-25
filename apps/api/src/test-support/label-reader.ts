import type { LabelReaderPort } from '@fixora/domain-diagnosis-ai/application';

type LabelPhoto = Parameters<LabelReaderPort['readLabel']>[0];

/** Test-only: answers what the test scripted and keeps no photo. It is in no shipped module. */
export interface ScriptedLabelReader extends LabelReaderPort {
  readonly calls: number;
}

export function createScriptedLabelReader(
  answer: (photo: LabelPhoto, signal: AbortSignal) => unknown,
): ScriptedLabelReader {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async readLabel(photo, signal) {
      calls += 1;
      return Promise.resolve(answer(photo, signal));
    },
  };
}
