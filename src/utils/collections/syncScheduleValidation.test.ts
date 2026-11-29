import { describe, expect, it } from 'vitest';
import { isRealDayMonth } from './syncScheduleValidation';

describe('isRealDayMonth', () => {
  it('accepts real dates including 29-02', () => {
    expect(isRealDayMonth('29-02')).toBe(true);
    expect(isRealDayMonth('31-12')).toBe(true);
    expect(isRealDayMonth('01-01')).toBe(true);
  });

  it('rejects impossible and blank dates', () => {
    expect(isRealDayMonth('31-04')).toBe(false);
    expect(isRealDayMonth('30-02')).toBe(false);
    expect(isRealDayMonth('00-05')).toBe(false);
    expect(isRealDayMonth('10-13')).toBe(false);
    expect(isRealDayMonth('')).toBe(false);
    expect(isRealDayMonth(undefined)).toBe(false);
  });
});
