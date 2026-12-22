import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIN_WIDTH,
  fitColumnWidth,
  sanitizeSavedWidths,
} from './useColumnWidths';

// One pixel per character keeps the arithmetic readable.
const measure = (text: string) => text.length;

describe('fitColumnWidth', () => {
  it('fits the longest cell plus padding', () => {
    expect(
      fitColumnWidth(
        { key: 'name', header: 'Name', cells: ['x'.repeat(100)] },
        measure
      )
    ).toBe(124);
  });

  it('wraps the header a word per line instead of widening for it', () => {
    expect(
      fitColumnWidth(
        { key: 'h', header: 'Minimum RT Audience Rating', min: 0 },
        measure
      )
    ).toBe('Audience'.length + 24 + 16);
  });

  it('keeps to the min and max', () => {
    expect(fitColumnWidth({ key: 'a', header: 'A' }, measure)).toBe(
      DEFAULT_MIN_WIDTH
    );
    expect(
      fitColumnWidth({ key: 'n', header: 'N', cells: ['x'], min: 192 }, measure)
    ).toBe(192);
    expect(
      fitColumnWidth(
        { key: 'n', header: 'N', cells: ['x'.repeat(900)], max: 360 },
        measure
      )
    ).toBe(360);
  });
});

describe('sanitizeSavedWidths', () => {
  const columns = [
    { key: 'name', header: 'Name', min: 192 },
    { key: 'type', header: 'Type' },
  ];

  it('keeps known columns with finite numbers', () => {
    expect(sanitizeSavedWidths({ name: 250, type: 90 }, columns)).toEqual({
      name: 250,
      type: 90,
    });
  });

  it('clamps each column to its minimum, so Name never drops below 192', () => {
    expect(sanitizeSavedWidths({ name: 40, type: 1 }, columns)).toEqual({
      name: 192,
      type: DEFAULT_MIN_WIDTH,
    });
  });

  it('drops unknown keys, strings and non-finite values', () => {
    expect(
      sanitizeSavedWidths(
        { name: '300', type: Infinity, stale: 120, other: NaN },
        columns
      )
    ).toEqual({});
  });

  it('ignores a value that is not an object', () => {
    expect(sanitizeSavedWidths('garbage', columns)).toEqual({});
    expect(sanitizeSavedWidths(null, columns)).toEqual({});
  });
});
