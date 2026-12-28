import { describe, expect, it } from 'vitest';

import { NO_EDIT, isEdited, outputType, planPhoto, turned } from './photo-edit';

describe('photo edits before sending', () => {
  it('an untouched photo keeps its size and its middle', () => {
    expect(planPhoto(400, 300, NO_EDIT)).toEqual({
      width: 400,
      height: 300,
      centreX: 200,
      centreY: 150,
      scale: 1,
    });
    expect(isEdited(NO_EDIT)).toBe(false);
  });

  it('a quarter turn swaps the sides; four turns or a turn and back change nothing', () => {
    const once = turned(NO_EDIT, 1);
    expect(planPhoto(400, 300, once)).toMatchObject({ width: 300, height: 400 });
    expect(isEdited(once)).toBe(true);
    expect(turned(turned(turned(once, 1), 1), 1)).toEqual(NO_EDIT);
    expect(turned(once, -1)).toEqual(NO_EDIT);
  });

  it('a crop cuts its own sides only, and moves the middle by what the left and top lost', () => {
    const plan = planPhoto(400, 300, { ...NO_EDIT, left: 25, top: 10 });
    expect(plan).toMatchObject({ width: 300, height: 270, centreX: 100, centreY: 120 });
  });

  it('what was cut away stays cut away when the photo is turned after', () => {
    // the left side of the photo is its top after a turn to the right
    expect(turned({ ...NO_EDIT, left: 30 }, 1)).toMatchObject({ top: 30, left: 0, turns: 1 });
    expect(turned({ ...NO_EDIT, left: 30 }, -1)).toMatchObject({ bottom: 30, left: 0, turns: 3 });
  });

  it('a very large photo is made smaller, in proportion', () => {
    const plan = planPhoto(8000, 4000, NO_EDIT, 4000);
    expect(plan).toMatchObject({ width: 4000, height: 2000, centreX: 2000, centreY: 1000 });
  });

  it('the type is kept when it can be, replaced by one the server takes, or refused', () => {
    expect(outputType('image/png', ['image/jpeg', 'image/png'])).toBe('image/png');
    expect(outputType('image/heic', ['image/heic', 'image/jpeg'])).toBe('image/jpeg');
    expect(outputType('image/heic', ['image/heic'])).toBeUndefined();
  });
});
