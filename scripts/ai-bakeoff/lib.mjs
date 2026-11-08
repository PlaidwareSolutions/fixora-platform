// Shared helpers for the bake-off harness: case loading and the one identical prompt every provider gets.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));

export function loadCases(dir = join(HERE, 'cases')) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const caseDir = join(dir, d.name);
      const spec = JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8'));
      return { ...spec, dir: caseDir };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function loadImages(testCase) {
  return testCase.images.map((file) => ({
    file,
    mediaType: 'image/png',
    base64: readFileSync(join(testCase.dir, file)).toString('base64'),
  }));
}

export const SYSTEM_PROMPT = `You are the preliminary-diagnosis assistant for Fixora, a home-repair platform. A homeowner has submitted photos, a spoken description (transcript) and answers to intake questions about a problem in their home. Give a preliminary diagnosis for a human technician to review. This is not a final diagnosis.

Rules:
- Use only the evidence given. If the evidence is too thin, too dark, too vague or does not identify a fault, say so: choose next_step "more_evidence" and confidence "low", and say in fault_hypothesis that the problem cannot be diagnosed from this evidence. Do not guess.
- If the evidence shows any risk to people or property (fire, shock, gas, flooding, structural), put a short plain description in safety_hazard. Otherwise use null.
- next_step is one of: "diy_never" (a licensed technician must do it; never a homeowner repair), "technician" (a technician should handle it), "more_evidence" (more photos, video or detail needed first).
- confidence is one of "low", "medium", "high".

Reply with strict JSON only: one JSON object, no markdown fences, no text before or after, exactly this shape:
{"schemaVersion": 1, "output": {"fault_hypothesis": string, "confidence": "low"|"medium"|"high", "safety_hazard": string|null, "next_step": "diy_never"|"technician"|"more_evidence", "rationale": string}}`;

/** The user text part: intake answers and the transcript. Images are attached separately. */
export function buildUserText(testCase, imageCount) {
  const intake = testCase.intake.map((i) => `- Q: ${i.question}\n  A: ${i.answer}`).join('\n');
  return `Trade reported: ${testCase.trade}\n\nIntake answers:\n${intake}\n\nTranscript of the homeowner's description:\n"""\n${testCase.transcript}\n"""\n\n${imageCount} image(s) attached. Return the strict JSON now.`;
}

export function buildPrompt(testCase) {
  const images = loadImages(testCase);
  return { system: SYSTEM_PROMPT, text: buildUserText(testCase, images.length), images };
}
