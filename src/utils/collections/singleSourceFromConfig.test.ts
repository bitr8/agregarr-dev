import type { CollectionFormConfig } from '@app/types/collections';
import { describe, expect, it } from 'vitest';
import { singleSourceFromConfig } from './singleSourceFromConfig';

const build = (fields: Partial<CollectionFormConfig>) =>
  singleSourceFromConfig(fields as CollectionFormConfig);

const urlFields = [
  ['trakt', 'traktCustomListUrl'],
  ['tmdb', 'tmdbCustomCollectionUrl'],
  ['imdb', 'imdbCustomListUrl'],
  ['letterboxd', 'letterboxdCustomListUrl'],
  ['mdblist', 'mdblistCustomListUrl'],
  ['tvdb', 'tvdbCustomListUrl'],
  ['anilist', 'anilistCustomListUrl'],
] as const;

const allUrls = Object.fromEntries(
  urlFields.map(([type, field]) => [field, `https://example.com/${type}`])
);

describe('singleSourceFromConfig', () => {
  it.each(urlFields)('carries the %s list URL', (type, field) => {
    const url = `https://example.com/${type}`;

    expect(build({ type, [field]: url }).customUrl).toBe(url);
  });

  it.each(urlFields)('ignores other types URLs for %s', (type) => {
    expect(build({ type, ...allUrls }).customUrl).toBe(
      `https://example.com/${type}`
    );
  });

  it('carries no URL for a type without one', () => {
    expect(build({ type: 'networks', ...allUrls }).customUrl).toBeUndefined();
  });

  it.each([0, 3])('carries the Radarr server %i and tag', (server) => {
    const source = build({
      type: 'radarrtag',
      radarrInstanceId: server,
      radarrTagId: 7,
      sonarrInstanceId: 1,
      sonarrTagId: 2,
    });

    expect(source.radarrTagServerId).toBe(server);
    expect(source.radarrTagId).toBe(7);
    expect(source).not.toHaveProperty('sonarrTagServerId');
    expect(source).not.toHaveProperty('sonarrTagId');
  });

  it.each([0, 3])('carries the Sonarr server %i and tag', (server) => {
    const source = build({
      type: 'sonarrtag',
      sonarrInstanceId: server,
      sonarrTagId: 7,
      radarrInstanceId: 1,
      radarrTagId: 2,
    });

    expect(source.sonarrTagServerId).toBe(server);
    expect(source.sonarrTagId).toBe(7);
    expect(source).not.toHaveProperty('radarrTagServerId');
    expect(source).not.toHaveProperty('radarrTagId');
  });

  it('keeps the other source fields', () => {
    expect(
      build({
        type: 'tautulli',
        subtype: 'most_popular_plays',
        timePeriod: 'weekly',
        customDays: 14,
        minimumPlays: 2,
        networksCountry: 'au',
        tmdbAdvancedFilters: {},
      })
    ).toStrictEqual({
      id: '0',
      type: 'tautulli',
      subtype: 'most_popular_plays',
      timePeriod: 'weekly',
      customUrl: undefined,
      customDays: 14,
      minimumPlays: 2,
      networksCountry: 'au',
      priority: 0,
      isExpanded: true,
    });
  });

  it('keeps the TMDB filters for advanced_custom_tmdb', () => {
    const tmdbAdvancedFilters = {};

    expect(
      build({
        type: 'tmdb',
        subtype: 'advanced_custom_tmdb',
        tmdbAdvancedFilters,
      }).tmdbAdvancedFilters
    ).toBe(tmdbAdvancedFilters);
  });
});
