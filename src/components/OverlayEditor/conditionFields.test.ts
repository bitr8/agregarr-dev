import { describe, expect, it } from 'vitest';
import { BOOLEAN_FIELDS, LIST_FIELDS, NUMERIC_FIELDS } from './conditionFields';
import { AVAILABLE_VARIABLES, CONDITION_FIELD_CATEGORIES } from './types';

const offered = Object.values(CONDITION_FIELD_CATEGORIES)
  .flat()
  .map((f) => f.field);

describe('condition field kinds', () => {
  it('classes the numeric and yes/no fields that were saved as text', () => {
    for (const f of [
      'totalSeasons',
      'episode4kPercent',
      'showBitDepth',
      'episodeHdCount',
      'episodeHdPercent',
      'episodeSdCount',
      'episodeSdPercent',
      'episodeUnknownResolutionCount',
    ]) {
      expect(NUMERIC_FIELDS.has(f)).toBe(true);
    }
    for (const f of ['showHdr', 'showDolbyVision']) {
      expect(BOOLEAN_FIELDS.has(f)).toBe(true);
    }
  });

  it('no field is both numeric and yes/no', () => {
    Array.from(NUMERIC_FIELDS).forEach((f) =>
      expect(BOOLEAN_FIELDS.has(f)).toBe(false)
    );
  });

  it('does not offer the Date fields', () => {
    for (const f of ['lastPlayed', 'dateAdded', 'lastEpisodeAddedDate']) {
      expect(offered).not.toContain(f);
    }
    expect(offered).toContain('daysSinceAdded');
  });
});

describe('list fields', () => {
  it('includes the country arrays', () => {
    expect(LIST_FIELDS.has('originCountries')).toBe(true);
    expect(LIST_FIELDS.has('productionCountries')).toBe(true);
  });
});

describe('Seerr fields', () => {
  const fields = ['seerr', 'seerr4k'].flatMap((p) => [
    `${p}Requested`,
    `${p}RequestStatus`,
    `${p}RequestedSeasons`,
    `${p}PendingSeasonCount`,
    `${p}ApprovedSeasonCount`,
    `${p}MediaStatus`,
  ]);

  it('are offered as conditions and as variables', () => {
    const variables = AVAILABLE_VARIABLES.seerr.map((v) => v.field);
    for (const f of fields) {
      expect(offered, f).toContain(f);
      expect(variables, f).toContain(f);
    }
  });

  it('are classed by kind for the condition editor', () => {
    expect(BOOLEAN_FIELDS.has('seerr4kRequested')).toBe(true);
    expect(NUMERIC_FIELDS.has('seerrPendingSeasonCount')).toBe(true);
    expect(NUMERIC_FIELDS.has('seerr4kApprovedSeasonCount')).toBe(true);
    expect(LIST_FIELDS.has('seerrRequestedSeasons')).toBe(true);
    expect(NUMERIC_FIELDS.has('seerrRequestStatus')).toBe(false);
  });
});
