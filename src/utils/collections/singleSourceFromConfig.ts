import type {
  CollectionFormConfig,
  CollectionSourceConfig,
} from '@app/types/collections';

const urlFields: Partial<
  Record<
    NonNullable<CollectionFormConfig['type']>,
    (config: CollectionFormConfig) => string | undefined
  >
> = {
  trakt: (config) => config.traktCustomListUrl,
  tmdb: (config) => config.tmdbCustomCollectionUrl,
  imdb: (config) => config.imdbCustomListUrl,
  letterboxd: (config) => config.letterboxdCustomListUrl,
  mdblist: (config) => config.mdblistCustomListUrl,
  tvdb: (config) => config.tvdbCustomListUrl,
  anilist: (config) => config.anilistCustomListUrl,
};

export function singleSourceFromConfig(
  config: CollectionFormConfig
): CollectionSourceConfig {
  return {
    id: '0',
    type: config.type,
    subtype: config.subtype,
    timePeriod: config.timePeriod,
    customUrl: config.type && urlFields[config.type]?.(config),
    customDays: config.customDays,
    minimumPlays: config.minimumPlays,
    networksCountry: config.networksCountry,
    ...(config.subtype === 'advanced_custom_tmdb' && {
      tmdbAdvancedFilters: config.tmdbAdvancedFilters,
    }),
    ...(config.type === 'radarrtag' && {
      radarrTagServerId: config.radarrInstanceId,
      radarrTagId: config.radarrTagId,
    }),
    ...(config.type === 'sonarrtag' && {
      sonarrTagServerId: config.sonarrInstanceId,
      sonarrTagId: config.sonarrTagId,
    }),
    priority: 0,
    isExpanded: true,
  } as CollectionSourceConfig;
}
