/**
 * The committed SYNTHETIC case of the controlled real-provider run (FIX-VS-002 Part 2, step 5;
 * founder round 16: synthetic media only). Nothing here is, or is derived from, a real household,
 * address, person or photograph; it is invented text about a kitchen tap that drips. No digit
 * stands for a price, a time or a count (the household-answer rule of the product).
 *
 * The case is text only: a transcript of an invented narration and invented intake answers. The
 * adapter sends images only as a **derived** image behind a signed read link, so an image can join
 * the run only when the person running it supplies a link to a synthetic picture (see
 * `controlled-run.ts`); no binary is committed.
 */
export const SYNTHETIC_CASE = Object.freeze({
  label: 'SYNTHETIC - not a customer case',
  assetId: '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a',
  transcript:
    'This is a made-up narration for a test. The cold tap in the kitchen sink drips slowly, even when it is turned off as far as it goes. The drip is steady and the sink has a small stain under the spout. Nothing else in the room is wet.',
  intakeAnswers: Object.freeze([
    Object.freeze({ questionKey: 'what_is_the_problem', answer: 'A kitchen tap that drips.' }),
    Object.freeze({ questionKey: 'is_water_near_electrics', answer: false }),
  ]),
});
