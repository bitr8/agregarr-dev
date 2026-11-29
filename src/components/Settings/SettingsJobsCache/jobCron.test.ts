import { expect, it } from 'vitest';
import { cronPartsToMinutes, minutesToCronParts } from './jobCron';

it('keeps sub-hour presets as a minute step', () => {
  expect(minutesToCronParts(15)).toEqual(['*/15', '*']);
});

it('turns whole-hour presets into an hour step, never a minute step above 59', () => {
  expect(minutesToCronParts(120)).toEqual(['0', '*/2']);
  expect(minutesToCronParts(360)).toEqual(['0', '*/6']);
});

it('round-trips every preset', () => {
  for (const m of [2, 5, 10, 15, 20, 30, 60, 120, 180, 240, 300, 360]) {
    const [mi, h] = minutesToCronParts(m);
    expect(cronPartsToMinutes(mi, h)).toBe(m);
  }
});
