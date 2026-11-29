import { describe, expect, it, vi } from 'vitest';

vi.mock('@server/lib/settings', () => ({
  getSettings: () => ({ main: {}, plex: {} }),
}));
vi.mock('@server/logger', () => ({
  default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { TemplateEngine } from './TemplateEngine';

describe('TemplateEngine placeholders', () => {
  const engine = new TemplateEngine();

  it('replaces {tagLabel}', () => {
    expect(
      engine.processTemplate('{tagLabel} Movies', { tagLabel: '4k-keep' })
    ).toBe('4k-keep Movies');
  });

  it('replaces the time placeholders', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 28, 12, 0, 0));
    try {
      expect(
        engine.processTemplate(
          '{currentDay} {currentDate} {currentMonth} {currentYear} {isWeekend}',
          {}
        )
      ).toBe('Saturday 28-11 November 2026 Weekend');
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves other brace text alone', () => {
    expect(engine.processTemplate('Archive {year} {nope}', {})).toBe(
      'Archive {year} {nope}'
    );
  });
});
