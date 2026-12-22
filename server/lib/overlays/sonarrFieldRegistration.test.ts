import { isOverlayNumberFormatField } from '@server/utils/numberFormats';
import { describe, expect, it } from 'vitest';
// eslint-disable-next-line no-relative-import-paths/no-relative-import-paths -- server tsconfig has no @app alias
import { NUMERIC_FIELDS } from '../../../src/components/OverlayEditor/conditionFields';
// eslint-disable-next-line no-relative-import-paths/no-relative-import-paths -- server tsconfig has no @app alias
import {
  AVAILABLE_VARIABLES,
  CONDITION_FIELD_CATEGORIES,
} from '../../../src/components/OverlayEditor/types';
import { isOverlayDateField } from './overlayDateFields';
import { createSampleOverlayContext } from './sampleOverlayContext';
import { SONARR_EPISODE_SUMMARY_FIELDS } from './sonarrEpisodeSummary';

const names = (groups: Record<string, readonly { field: string }[]>) =>
  new Set(
    Object.values(groups)
      .flat()
      .map((v) => v.field)
  );
const variables = names(AVAILABLE_VARIABLES);
const conditions = names(CONDITION_FIELD_CATEGORIES);
const sample = createSampleOverlayContext('show') as unknown as Record<
  string,
  unknown
>;

describe.each([...SONARR_EPISODE_SUMMARY_FIELDS])('%s', (field) => {
  it('is registered in the editor and the sample context', () => {
    expect(variables.has(field)).toBe(true);
    expect(conditions.has(field)).toBe(true);
    expect(sample[field]).toBeDefined();
  });

  it('is typed the way its sample value is', () => {
    const value = sample[field];
    expect(NUMERIC_FIELDS.has(field)).toBe(typeof value === 'number');
    expect(isOverlayDateField(field)).toBe(
      /Date$/.test(field) && typeof value === 'string'
    );
    if (/^daysSince|^daysUntil/.test(field)) {
      expect(isOverlayNumberFormatField(field)).toBe(true);
    }
  });
});

describe('labels', () => {
  const label = (field: string) =>
    (
      Object.values(AVAILABLE_VARIABLES).flat() as {
        field: string;
        label: string;
      }[]
    ).find((v) => v.field === field)?.label;

  it('names the level each field works on', () => {
    expect(label('episodesAiringToday')).toBe('Episodes Airing Today (TV)');
    expect(label('nextEpisodeDownloaded')).toBe(
      'Next Episode Already Downloaded (TV)'
    );
    expect(label('seasonReleaseStatus')).toMatch(/- Season Poster$/);
    expect(label('daysSinceEpisodeAired')).toMatch(/- Episode$/);
    expect(label('releasedSeasonCount')).toMatch(/- Show Poster$/);
  });
});
