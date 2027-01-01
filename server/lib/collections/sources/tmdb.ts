import type PlexAPI from '@server/api/plexapi';
import TmdbAPI from '@server/api/themoviedb';
import {
  isLastTmdbPage,
  TMDB_MAX_PAGE,
} from '@server/api/themoviedb/constants';
import { BaseCollectionSync } from '@server/lib/collections/core/BaseCollectionSync';
import {
  applyLabelExclusions,
  findPlexItemsByTmdbIds,
  getCollectionMediaType,
  processMissingItemsWithMode,
  type LibraryItemsCache,
} from '@server/lib/collections/core/CollectionUtilities';
import type {
  CollectionItem,
  CollectionSyncOptions,
  MissingItem,
  PlexCollection,
  PlexLookupResult,
  SyncResult,
  TmdbFranchiseSourceData,
  TmdbSourceData,
  TmdbTemplateContext,
} from '@server/lib/collections/core/types';
import { CollectionSyncErrorType } from '@server/lib/collections/core/types';
import { syncCacheService } from '@server/lib/collections/services/SyncCacheService';
import { applyFranchiseOverrides } from '@server/lib/collections/utils/franchiseOverrides';
import {
  countFranchiseParts,
  franchisesWithTooFewReleased,
} from '@server/lib/collections/utils/franchiseParts';
import {
  pickFranchisePoster,
  toImageLanguage,
} from '@server/lib/collections/utils/franchisePoster';
import {
  buildFranchiseSnapshot,
  writeFranchiseSnapshot,
} from '@server/lib/collections/utils/franchiseSnapshot';
import { RandomListManager } from '@server/lib/collections/utils/RandomListManager';
import type { CollectionConfig } from '@server/lib/settings';
import { getTmdbLanguage } from '@server/lib/settings';
import logger from '@server/logger';

// Same vote floors as TMDB's own Top Rated lists
const TOP_RATED_MIN_VOTES = { movie: '300', tv: '200' };

// TmdbSourceData interface is now imported from types.ts

/** Type for individual filter within a group */
interface TmdbAdvancedFilter {
  readonly id: string;
  readonly field: string;
  readonly operator: 'and' | 'or';
  readonly value: string | number | boolean | string[];
}

/** Type for filter group */
interface TmdbAdvancedFilterGroup {
  readonly id: string;
  readonly operator: 'and' | 'or';
  readonly filters: readonly TmdbAdvancedFilter[];
}

/**
 * TMDB Collection Sync - Simple implementation for trending/popular/top-rated content
 */
export class TmdbCollectionSync extends BaseCollectionSync<'tmdb'> {
  private tmdbClient: TmdbAPI;
  private dynamicRandomTitle: string | null = null;

  constructor() {
    super('tmdb');
    this.tmdbClient = new TmdbAPI();
  }

  protected async validateConfiguration(): Promise<void> {
    try {
      await this.tmdbClient.getMovieTrending({ page: 1, timeWindow: 'day' });
    } catch (error) {
      throw this.createSyncError(
        CollectionSyncErrorType.CONFIGURATION_ERROR,
        'TMDB API is not accessible'
      );
    }
  }

  public async fetchSourceData(
    config: CollectionConfig,
    options?: CollectionSyncOptions,
    libraryCache?: LibraryItemsCache
  ): Promise<TmdbSourceData[]> {
    const subtype = config.subtype || '';
    const statType = subtype.split('_')[0];
    const mediaType = getCollectionMediaType(config);
    const tmdbData: TmdbSourceData[] = [];

    switch (statType) {
      case 'trending': {
        const timeWindow = subtype.includes('week') ? 'week' : 'day';
        // Fetch pages in batches of 5 (100 items), check if we have enough Plex matches
        let currentPage = 1;
        let hasMorePages = true;
        const BATCH_SIZE = 5; // 5 pages = 100 items per batch

        while (hasMorePages) {
          // Fetch a batch of pages
          for (let i = 0; i < BATCH_SIZE && hasMorePages; i++) {
            if (mediaType === 'movie') {
              let data: Awaited<ReturnType<TmdbAPI['getMovieTrending']>>;
              try {
                data = await this.tmdbClient.getMovieTrending({
                  page: currentPage,
                  timeWindow,
                });
              } catch (error) {
                if (tmdbData.length === 0) throw error;
                logger.warn(
                  'TMDB trending request failed, keeping the pages already fetched',
                  {
                    label: 'Collection Sync',
                    page: currentPage,
                    error:
                      error instanceof Error ? error.message : String(error),
                  }
                );
                hasMorePages = false;
                break;
              }

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              tmdbData.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: 'movie' as const,
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }
            }
            if (mediaType === 'tv') {
              let data: Awaited<ReturnType<TmdbAPI['getTvTrending']>>;
              try {
                data = await this.tmdbClient.getTvTrending({
                  page: currentPage,
                  timeWindow,
                });
              } catch (error) {
                if (tmdbData.length === 0) throw error;
                logger.warn(
                  'TMDB trending request failed, keeping the pages already fetched',
                  {
                    label: 'Collection Sync',
                    page: currentPage,
                    error:
                      error instanceof Error ? error.message : String(error),
                  }
                );
                hasMorePages = false;
                break;
              }

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              tmdbData.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: 'tv' as const,
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }
            }
            currentPage++;
            if (currentPage > TMDB_MAX_PAGE) {
              hasMorePages = false;
            }
          }

          // Check if we have enough data - stop if we have 10x maxItems (safety buffer)
          if (
            config.maxItems &&
            config.maxItems > 0 &&
            tmdbData.length >= config.maxItems * 10
          ) {
            break;
          }
        }
        break;
      }
      case 'popular': {
        // Fetch pages in batches of 5 (100 items), check if we have enough
        let currentPage = 1;
        let hasMorePages = true;
        const BATCH_SIZE = 5;

        while (hasMorePages) {
          for (let i = 0; i < BATCH_SIZE && hasMorePages; i++) {
            if (mediaType === 'movie') {
              const data = await this.tmdbClient.getDiscoverMovies({
                sortBy: 'popularity.desc',
                page: currentPage,
              });

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              tmdbData.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: 'movie' as const,
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }
            }
            if (mediaType === 'tv') {
              const data = await this.tmdbClient.getDiscoverTv({
                sortBy: 'popularity.desc',
                page: currentPage,
              });

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              tmdbData.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: 'tv' as const,
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }
            }
            currentPage++;
            if (currentPage > TMDB_MAX_PAGE) {
              hasMorePages = false;
            }
          }

          if (
            config.maxItems &&
            config.maxItems > 0 &&
            tmdbData.length >= config.maxItems * 10
          ) {
            break;
          }
        }
        break;
      }
      case 'top': {
        // Fetch pages in batches of 5 (100 items), check if we have enough
        let currentPage = 1;
        let hasMorePages = true;
        const BATCH_SIZE = 5;

        while (hasMorePages) {
          for (let i = 0; i < BATCH_SIZE && hasMorePages; i++) {
            if (mediaType === 'movie') {
              const data = await this.tmdbClient.getDiscoverMovies({
                sortBy: 'vote_average.desc',
                voteCountGte: TOP_RATED_MIN_VOTES.movie,
                page: currentPage,
              });

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              tmdbData.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: 'movie' as const,
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }
            }
            if (mediaType === 'tv') {
              const data = await this.tmdbClient.getDiscoverTv({
                sortBy: 'vote_average.desc',
                voteCountGte: TOP_RATED_MIN_VOTES.tv,
                page: currentPage,
              });

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              tmdbData.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: 'tv' as const,
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }
            }
            currentPage++;
            if (currentPage > TMDB_MAX_PAGE) {
              hasMorePages = false;
            }
          }

          if (
            config.maxItems &&
            config.maxItems > 0 &&
            tmdbData.length >= config.maxItems * 10
          ) {
            break;
          }
        }
        break;
      }
      case 'custom': {
        if (!config.tmdbCustomCollectionUrl) {
          throw this.createSyncError(
            CollectionSyncErrorType.CONFIGURATION_ERROR,
            'Custom TMDB URL required'
          );
        }

        // Check if it's a collection URL
        const collectionMatch = config.tmdbCustomCollectionUrl.match(
          /themoviedb\.org\/collection\/(\d+)/
        );

        // Check if it's a list URL
        const listMatch = config.tmdbCustomCollectionUrl.match(
          /themoviedb\.org\/list\/(\d+)/
        );

        // Check if it's a network URL
        const networkMatch = config.tmdbCustomCollectionUrl.match(
          /themoviedb\.org\/network\/(\d+)/
        );

        // Check if it's a company URL (with movie or tv suffix)
        const companyMatch = config.tmdbCustomCollectionUrl.match(
          /themoviedb\.org\/company\/(\d+)(?:-[^/]+)?\/(movie|tv)/
        );

        if (collectionMatch) {
          // Handle TMDB Collection
          const collectionData = await this.tmdbClient.getCollection({
            collectionId: parseInt(collectionMatch[1], 10),
          });
          if (collectionData.parts) {
            tmdbData.push(
              ...collectionData.parts.map((item) => ({
                ...item,
                media_type: 'movie' as const,
              }))
            );
          }
        } else if (listMatch) {
          // Handle TMDB List with pagination (fetch ALL items like Trakt does)
          const listId = listMatch[1];
          let currentPage = 1;
          const allItems: TmdbSourceData[] = [];

          // Fetch ALL pages of the list (maxItems filtering happens later in applyFilteringToMappedItems)
          let hasMorePages = true;
          while (hasMorePages) {
            const listData = await this.tmdbClient.getList({
              listId,
              page: currentPage,
            });

            if (!listData.items || listData.items.length === 0) {
              hasMorePages = false;
              break; // No more items
            }

            // Add items from this page
            const normalizedItems = listData.items.map((item) => ({
              ...item,
              // Normalize media_type - lists can contain both movies and TV shows
              media_type:
                item.media_type === 'movie' || item.media_type === 'tv'
                  ? item.media_type
                  : ((item.title ? 'movie' : 'tv') as 'movie' | 'tv'),
            }));

            allItems.push(...normalizedItems);

            if (isLastTmdbPage(currentPage, listData, listData.items.length)) {
              hasMorePages = false;
            }

            currentPage++;
            if (currentPage > TMDB_MAX_PAGE) {
              hasMorePages = false;
            }
          }

          tmdbData.push(...allItems);
        } else if (networkMatch) {
          // Handle TMDB Network - TV shows only
          const networkId = parseInt(networkMatch[1], 10);
          let currentPage = 1;
          let hasMorePages = true;
          const BATCH_SIZE = 5;

          while (hasMorePages) {
            for (let i = 0; i < BATCH_SIZE && hasMorePages; i++) {
              const data = await this.tmdbClient.getDiscoverTv({
                network: networkId,
                sortBy: 'popularity.desc',
                page: currentPage,
              });

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              tmdbData.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: 'tv' as const,
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }

              currentPage++;
              if (currentPage > TMDB_MAX_PAGE) {
                hasMorePages = false;
              }
            }

            if (
              config.maxItems &&
              config.maxItems > 0 &&
              tmdbData.length >= config.maxItems * 10
            ) {
              break;
            }
          }
        } else if (companyMatch) {
          // Handle TMDB Company - movies or TV based on URL
          const companyId = parseInt(companyMatch[1], 10);
          const companyMediaType = companyMatch[2]; // 'movie' or 'tv'
          let currentPage = 1;
          let hasMorePages = true;
          const BATCH_SIZE = 5;

          while (hasMorePages) {
            for (let i = 0; i < BATCH_SIZE && hasMorePages; i++) {
              if (companyMediaType === 'movie') {
                const data = await this.tmdbClient.getDiscoverMovies({
                  studio: companyId.toString(),
                  sortBy: 'popularity.desc',
                  page: currentPage,
                });

                if (!data.results || data.results.length === 0) {
                  hasMorePages = false;
                  break;
                }

                tmdbData.push(
                  ...data.results.map((item) => ({
                    ...item,
                    media_type: 'movie' as const,
                  }))
                );

                if (isLastTmdbPage(currentPage, data, data.results.length)) {
                  hasMorePages = false;
                }
              } else {
                // TV shows
                const data = await this.tmdbClient.getDiscoverTv({
                  company: companyId,
                  sortBy: 'popularity.desc',
                  page: currentPage,
                });

                if (!data.results || data.results.length === 0) {
                  hasMorePages = false;
                  break;
                }

                tmdbData.push(
                  ...data.results.map((item) => ({
                    ...item,
                    media_type: 'tv' as const,
                  }))
                );

                if (isLastTmdbPage(currentPage, data, data.results.length)) {
                  hasMorePages = false;
                }
              }

              currentPage++;
              if (currentPage > TMDB_MAX_PAGE) {
                hasMorePages = false;
              }
            }

            if (
              config.maxItems &&
              config.maxItems > 0 &&
              tmdbData.length >= config.maxItems * 10
            ) {
              break;
            }
          }
        } else {
          throw this.createSyncError(
            CollectionSyncErrorType.CONFIGURATION_ERROR,
            'Invalid TMDB URL - must be a collection, list, network, or company URL'
          );
        }
        break;
      }
      case 'advanced': {
        // Handle TMDB Custom Advanced Filters - subtype should be "advanced_custom_tmdb"
        const groups: readonly TmdbAdvancedFilterGroup[] =
          (config.tmdbAdvancedFilters
            ?.filterGroups as readonly TmdbAdvancedFilterGroup[]) ?? [];

        const hasNonEmptyValue = (value: unknown): boolean => {
          if (value === undefined || value === null) return false;
          if (Array.isArray(value)) {
            return value.map(String).some((v) => v.trim().length > 0);
          }
          if (typeof value === 'string') return value.trim().length > 0;
          return true;
        };

        const hasAdvancedWatchProviders = groups.some(
          (group: TmdbAdvancedFilterGroup) =>
            (group?.filters ?? []).some((filter: TmdbAdvancedFilter) => {
              const field =
                typeof filter?.field === 'string' ? filter.field.trim() : '';
              return (
                field === 'with_watch_providers' &&
                hasNonEmptyValue(filter?.value)
              );
            })
        );

        const watchRegion = (() => {
          for (const group of groups) {
            for (const filter of group?.filters ?? []) {
              const field =
                typeof filter?.field === 'string' ? filter.field.trim() : '';
              const value = filter?.value;
              if (field !== 'watch_region') continue;
              if (!hasNonEmptyValue(value)) continue;
              const region = Array.isArray(value)
                ? String(value[0] ?? '').trim()
                : String(value).trim();
              if (!region) continue;
              return region.split(/[|,]/)[0]?.trim();
            }
          }
          return undefined;
        })();

        const mediaType = getCollectionMediaType(config);
        if (mediaType !== 'movie' && mediaType !== 'tv') {
          throw this.createSyncError(
            CollectionSyncErrorType.CONFIGURATION_ERROR,
            'Unsupported media type for TMDB Custom Advanced Filters collections'
          );
        }

        const normalizeDiscoverField = (field: string): string => {
          const trimmed = field.trim();

          if (mediaType === 'tv') {
            const tvAliases: Record<string, string> = {
              // "Release" year/date equivalents for TV discover
              release_year: 'first_air_date_year',
              releaseYear: 'first_air_date_year',
              primaryReleaseYear: 'first_air_date_year',
              primary_release_year: 'first_air_date_year',
              'primary_release_date.gte': 'first_air_date.gte',
              'primary_release_date.lte': 'first_air_date.lte',
            };
            return tvAliases[trimmed] ?? trimmed;
          }

          const movieAliases: Record<string, string> = {
            release_year: 'primary_release_year',
            releaseYear: 'primary_release_year',
            primaryReleaseYear: 'primary_release_year',
          };
          return movieAliases[trimmed] ?? trimmed;
        };

        const coerceDiscoverValue = (
          field: string,
          value: unknown
        ): unknown => {
          if (typeof value === 'string') {
            const numericFields = new Set([
              'primary_release_year',
              'year',
              'first_air_date_year',
              'vote_count.gte',
              'vote_count.lte',
              'vote_average.gte',
              'vote_average.lte',
              'with_runtime.gte',
              'with_runtime.lte',
              'with_networks', // TMDB requires integer for TV networks
            ]);

            const looksNumeric = /^-?\d+(?:\.\d+)?$/.test(value.trim());
            if (
              (numericFields.has(field) ||
                field.endsWith('.gte') ||
                field.endsWith('.lte')) &&
              looksNumeric
            ) {
              const asNumber = Number(value);
              return Number.isFinite(asNumber) ? asNumber : value;
            }
          }

          return value;
        };

        const MULTIVALUE_SEPARATOR_FIELDS = new Set([
          'with_cast',
          'with_companies',
          'with_crew',
          'with_genres',
          'with_keywords',
          'with_people',
          'with_release_type',
          'with_watch_monetization_types',
          'with_watch_providers',
          'with_status', // TV-only: comma (AND) or pipe (OR) separated
          'with_type', // TV-only: comma (AND) or pipe (OR) separated
          'with_networks',
          'with_origin_country',
          'certification',
        ]);

        // An item has only one status, type or certification, so AND never matches
        const MATCH_ANY_ONLY_FIELDS = new Set([
          'with_status',
          'with_type',
          'certification',
        ]);

        type AdvancedDiscoverFilters = NonNullable<
          CollectionConfig['tmdbAdvancedFilters']
        >;
        type AdvancedDiscoverFilterGroup = NonNullable<
          NonNullable<AdvancedDiscoverFilters['filterGroups']>
        >[number];

        // Base discover params for this subtype.
        // If providers are used, TMDB expects watch_region; default to US if omitted.
        const baseFilters: Record<string, unknown> = {};

        const normalizeLogicalOperator = (
          op: unknown
        ): 'and' | 'or' | 'not' | undefined => {
          if (typeof op !== 'string') return undefined;
          const v = op.trim().toLowerCase();
          if (v === 'and' || v === 'or' || v === 'not') return v;
          return undefined;
        };

        const sortBySelectionRaw =
          mediaType === 'tv' ? config.tmdbTvSortBy : config.tmdbMovieSortBy;
        const sortBySelection =
          typeof sortBySelectionRaw === 'string'
            ? sortBySelectionRaw.trim()
            : undefined;
        const isRandomSelection = sortBySelection === 'random';

        // Always have an effective sort to apply when combining groups.
        // Random intentionally uses popularity ordering.
        const effectiveSortBy =
          !sortBySelection || isRandomSelection
            ? 'popularity.desc'
            : sortBySelection;

        // If random is selected, we intentionally DO NOT set sort_by, letting the TMDB client
        // default to popularity.desc.
        if (!isRandomSelection) {
          baseFilters.sort_by = effectiveSortBy;
        }

        if (hasAdvancedWatchProviders) {
          baseFilters.watch_region = watchRegion || 'US';
        }

        const buildGroupFilters = (
          group: AdvancedDiscoverFilterGroup
        ): Record<string, unknown> => {
          const groupFilters: Record<string, unknown> = {};

          const ID_ONLY_FIELDS = new Set([
            'with_cast',
            'with_crew',
            'with_people',
            'with_companies',
            'with_keywords',
            'with_watch_providers',
          ]);

          const extractNumericIds = (
            tokens: unknown[],
            separator: ',' | '|'
          ): string | undefined => {
            const ids: string[] = [];
            const seen = new Set<string>();

            for (const token of tokens) {
              const str = String(token).trim();
              if (!str) continue;
              const match = str.match(/(\d+)/);
              const id = match?.[1];
              if (!id) continue;
              if (seen.has(id)) continue;
              seen.add(id);
              ids.push(id);
            }

            if (ids.length === 0) return undefined;
            return ids.join(separator);
          };

          const isSupportedForMediaType = (field: string): boolean => {
            if (mediaType === 'tv') {
              // TMDB TV discover does NOT support these filters (movie-only)
              if (field === 'with_cast') return false;
              if (field === 'with_crew') return false;
              if (field === 'with_people') return false;
              if (field === 'include_video') return false;
              if (field === 'with_release_type') return false;
              if (field === 'year') return false;
              if (field === 'primary_release_year') return false;
              if (field === 'region') return false;
              if (field.startsWith('certification')) return false;
              if (field.startsWith('release_date')) return false;
              if (field.startsWith('primary_release_date')) return false;
              return true;
            }

            // movie
            if (field === 'include_null_first_air_dates') return false;
            if (field === 'screened_theatrically') return false;
            if (field === 'with_networks') return false;
            if (field === 'with_status') return false;
            if (field === 'with_type') return false;
            if (field === 'timezone') return false;
            if (field === 'first_air_date_year') return false;
            if (field.startsWith('first_air_date')) return false;
            if (field.startsWith('air_date')) return false;
            return true;
          };

          for (const filter of group.filters) {
            if (!filter.field) continue;
            if (!hasNonEmptyValue(filter.value)) continue;

            const field = normalizeDiscoverField(filter.field);
            if (!field) continue;

            const filterLogicalOperator = MATCH_ANY_ONLY_FIELDS.has(field)
              ? 'or'
              : normalizeLogicalOperator(filter.operator);
            if (!isSupportedForMediaType(field)) continue;
            let rawValue: unknown = coerceDiscoverValue(field, filter.value);

            // ID-based fields: accept full TMDB slugs (e.g. "53714-rachel-mcadams")
            // but normalize to numeric IDs for the actual TMDB API call.
            if (ID_ONLY_FIELDS.has(field)) {
              const separator: ',' | '|' =
                filterLogicalOperator === 'or' ? '|' : ',';

              if (Array.isArray(rawValue)) {
                const numeric = extractNumericIds(rawValue, separator);
                if (!numeric) continue;
                rawValue = numeric;
              } else if (typeof rawValue === 'string') {
                const parts = rawValue
                  .split(/[\s,|]+/)
                  .map((p) => p.trim())
                  .filter(Boolean);
                const numeric = extractNumericIds(parts, separator);
                if (!numeric) continue;
                rawValue = numeric;
              } else if (typeof rawValue === 'number') {
                rawValue = String(rawValue);
              }
            }

            // UI chip components may send arrays; serialize to TMDB format.
            if (Array.isArray(rawValue)) {
              const parts = rawValue
                .map((v) => String(v).trim())
                .filter((v) => v.length > 0);
              if (parts.length === 0) continue;

              if (MULTIVALUE_SEPARATOR_FIELDS.has(field)) {
                rawValue = parts.join(
                  filterLogicalOperator === 'or' ? '|' : ','
                );
              } else {
                rawValue = parts[0];
              }
            }

            if (
              typeof rawValue === 'string' &&
              MULTIVALUE_SEPARATOR_FIELDS.has(field) &&
              (rawValue.includes(',') || rawValue.includes('|'))
            ) {
              // Only these TMDB fields support comma (AND) / pipe (OR) semantics
              if (filterLogicalOperator === 'or') {
                groupFilters[field] = rawValue.replace(/,/g, '|');
              } else {
                groupFilters[field] = rawValue.replace(/\|/g, ',');
              }
            } else {
              groupFilters[field] = rawValue;
            }
          }

          // TMDB ignores a rating without a country; the picker shows US ratings
          if (
            !groupFilters.certification_country &&
            Object.keys(groupFilters).some((k) => k.startsWith('certification'))
          ) {
            groupFilters.certification_country = 'US';
          }

          return groupFilters;
        };

        const fetchDiscoverResults = async (
          discoverFilters: Record<string, unknown>
        ): Promise<TmdbSourceData[]> => {
          const results: TmdbSourceData[] = [];
          let currentPage = 1;
          let hasMorePages = true;
          const BATCH_SIZE = 5;
          const MAX_RETRIES = 3;

          const fetchPage = async (page: number) => {
            let lastError: unknown;
            for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
              if (attempt > 0) {
                const delayMs = 1000 * Math.pow(2, attempt - 1); // 1s, 2s, 4s
                logger.warn(
                  `TMDB advanced discover retry ${attempt}/${MAX_RETRIES} for page ${page} after ${delayMs}ms`,
                  { label: 'Collection Sync', page, attempt }
                );
                await new Promise((resolve) => setTimeout(resolve, delayMs));
              }
              try {
                return mediaType === 'tv'
                  ? await this.tmdbClient.getAdvancedDiscoverTv({
                      ...(discoverFilters as Parameters<
                        typeof this.tmdbClient.getAdvancedDiscoverTv
                      >[0]),
                      page,
                    })
                  : await this.tmdbClient.getAdvancedDiscoverMovies({
                      ...(discoverFilters as Parameters<
                        typeof this.tmdbClient.getAdvancedDiscoverMovies
                      >[0]),
                      page,
                    });
              } catch (err) {
                lastError = err;
                // Only retry on transient server/gateway errors (5xx)
                const status =
                  err != null &&
                  typeof err === 'object' &&
                  'response' in err &&
                  err.response != null &&
                  typeof err.response === 'object' &&
                  'status' in err.response
                    ? (err.response as { status: number }).status
                    : undefined;
                if (status !== undefined && status < 500) {
                  throw err; // 4xx — no point retrying
                }
              }
            }
            throw lastError;
          };

          while (hasMorePages) {
            for (let i = 0; i < BATCH_SIZE && hasMorePages; i++) {
              let data: Awaited<ReturnType<typeof fetchPage>>;
              try {
                data = await fetchPage(currentPage);
              } catch (fetchError) {
                if (currentPage === 1) {
                  throw this.createSyncError(
                    CollectionSyncErrorType.API_ERROR,
                    'TMDB advanced discover request failed on the first page',
                    { page: currentPage },
                    fetchError instanceof Error
                      ? fetchError
                      : new Error(String(fetchError))
                  );
                }
                logger.warn(
                  'TMDB advanced discover request failed after retries, stopping pagination',
                  {
                    label: 'Collection Sync',
                    page: currentPage,
                    error:
                      fetchError instanceof Error
                        ? fetchError.message
                        : String(fetchError),
                  }
                );
                hasMorePages = false;
                break;
              }

              if (!data.results || data.results.length === 0) {
                hasMorePages = false;
                break;
              }

              results.push(
                ...data.results.map((item) => ({
                  ...item,
                  media_type: (mediaType === 'tv' ? 'tv' : 'movie') as
                    | 'movie'
                    | 'tv',
                }))
              );

              if (isLastTmdbPage(currentPage, data, data.results.length)) {
                hasMorePages = false;
              }
              currentPage++;
              if (currentPage > TMDB_MAX_PAGE) {
                hasMorePages = false;
              }
            }

            if (
              config.maxItems &&
              config.maxItems > 0 &&
              results.length >= config.maxItems * 10
            ) {
              break;
            }
          }

          return results;
        };

        const effectiveGroups: AdvancedDiscoverFilterGroup[] =
          groups.length > 0
            ? (groups as AdvancedDiscoverFilterGroup[]).filter(
                // A later group with nothing to send would join the whole Discover list
                (group, i) =>
                  i === 0 || Object.keys(buildGroupFilters(group)).length > 0
              )
            : ([{ filters: [] }] as unknown as AdvancedDiscoverFilterGroup[]);

        // Fetch each group separately and then AND/OR join results between groups
        const groupResults: TmdbSourceData[][] = [];

        for (
          let groupIndex = 0;
          groupIndex < effectiveGroups.length;
          groupIndex++
        ) {
          const group = effectiveGroups[groupIndex];
          const groupFilters = buildGroupFilters(group);
          const discoverParams = { ...baseFilters, ...groupFilters };

          logger.debug('TMDB Advanced discover params (group)', {
            label: 'Collection Sync',
            groupIndex,
            groupId: group.id,
            groupOperator: group.operator,
            discoverParams,
          });

          groupResults.push(await fetchDiscoverResults(discoverParams));
        }

        // Combine results
        const getId = (item: TmdbSourceData): number | undefined =>
          typeof item?.id === 'number' ? item.id : undefined;

        // Start with the first group's ordering
        let combinedOrdered: TmdbSourceData[] = groupResults[0] ?? [];
        let combinedIds = new Set<number>(
          combinedOrdered
            .map(getId)
            .filter((id): id is number => typeof id === 'number')
        );

        for (let i = 1; i < groupResults.length; i++) {
          const currentGroup = effectiveGroups[i];
          const op = normalizeLogicalOperator(currentGroup.operator) ?? 'and';

          const current = groupResults[i] ?? [];
          const currentIds = new Set<number>(
            current
              .map(getId)
              .filter((id): id is number => typeof id === 'number')
          );

          if (op === 'or') {
            // Union: keep existing order, then append new unique items in current order
            for (const item of current) {
              const id = getId(item);
              if (id === undefined) continue;
              if (!combinedIds.has(id)) {
                combinedIds.add(id);
                combinedOrdered.push(item);
              }
            }
          } else if (op === 'not') {
            // NOT: set difference — remove items that appear in this group
            combinedOrdered = combinedOrdered.filter((item) => {
              const id = getId(item);
              return id !== undefined && !currentIds.has(id);
            });
            combinedIds = new Set<number>(
              combinedOrdered
                .map(getId)
                .filter((id): id is number => typeof id === 'number')
            );
          } else {
            // AND (default): intersection, preserve existing order
            combinedOrdered = combinedOrdered.filter((item) => {
              const id = getId(item);
              return id !== undefined && currentIds.has(id);
            });
            combinedIds = new Set<number>(
              combinedOrdered
                .map(getId)
                .filter((id): id is number => typeof id === 'number')
            );
          }
        }

        const parseSortBy = (
          sortBy: string | undefined
        ): { field?: string; direction?: 'asc' | 'desc' } => {
          if (!sortBy || typeof sortBy !== 'string') return {};
          const trimmed = sortBy.trim();
          if (!trimmed) return {};
          const match = trimmed.match(/^(.*)\.(asc|desc)$/);
          if (!match) return {};
          return {
            field: match[1]?.trim(),
            direction: match[2] as 'asc' | 'desc',
          };
        };

        const toTime = (value: unknown): number | undefined => {
          if (typeof value !== 'string') return undefined;
          const trimmed = value.trim();
          if (!trimmed) return undefined;
          const t = Date.parse(trimmed);
          return Number.isFinite(t) ? t : undefined;
        };

        const compareNullable = (
          a: number | string | undefined,
          b: number | string | undefined,
          direction: 'asc' | 'desc'
        ): number => {
          const aU = a === undefined || a === null;
          const bU = b === undefined || b === null;
          if (aU && bU) return 0;
          if (aU) return 1;
          if (bU) return -1;

          if (typeof a === 'number' && typeof b === 'number') {
            const diff = a - b;
            return direction === 'desc' ? -diff : diff;
          }

          const as = String(a).toLowerCase();
          const bs = String(b).toLowerCase();
          const diff = as.localeCompare(bs);
          return direction === 'desc' ? -diff : diff;
        };

        const { field: sortField, direction: sortDirection } =
          parseSortBy(effectiveSortBy);

        const getSortValue = (
          item: TmdbSourceData
        ): number | string | undefined => {
          if (!sortField || !sortDirection) return undefined;

          switch (sortField) {
            case 'popularity':
              return typeof item.popularity === 'number'
                ? item.popularity
                : undefined;
            case 'vote_average':
              return typeof item.vote_average === 'number'
                ? item.vote_average
                : undefined;
            case 'vote_count':
              return typeof item.vote_count === 'number'
                ? item.vote_count
                : undefined;
            case 'release_date':
            case 'primary_release_date':
              return toTime(item.release_date);
            case 'first_air_date':
              return toTime(item.first_air_date);
            case 'title':
              return item.title;
            case 'original_title':
              return item.original_title;
            case 'name':
              return item.name;
            case 'original_name':
              return item.original_name;
            default:
              return undefined;
          }
        };

        // Discover results carry no revenue, so a revenue sort keeps TMDB's order
        if (sortField && sortDirection && sortField !== 'revenue') {
          combinedOrdered.sort((a, b) => {
            const av = getSortValue(a);
            const bv = getSortValue(b);
            const primary = compareNullable(av, bv, sortDirection);
            if (primary !== 0) return primary;

            // Tie-breakers to avoid starving later OR groups when many values are equal/undefined.
            const ap =
              typeof a.popularity === 'number' ? a.popularity : undefined;
            const bp =
              typeof b.popularity === 'number' ? b.popularity : undefined;
            const secondary = compareNullable(ap, bp, 'desc');
            if (secondary !== 0) return secondary;

            const aid = getId(a) ?? 0;
            const bid = getId(b) ?? 0;
            return aid - bid;
          });
        }

        // Keep the same overall cap behavior, but apply it after merge+sort
        // so later OR groups can contribute.
        if (config.maxItems && config.maxItems > 0) {
          combinedOrdered = combinedOrdered.slice(0, config.maxItems * 10);
        }

        tmdbData.push(...combinedOrdered);
        break;
      }
      case 'random': {
        // Get a random URL from RandomListManager with media type validation
        const mediaType = getCollectionMediaType(config);
        const randomResult = await RandomListManager.getRandomUrlWithTitle(
          'tmdb',
          9999,
          mediaType,
          libraryCache,
          config.id
        );
        if (!randomResult) {
          logger.warn(
            `No random TMDB collections available with ${mediaType} content`,
            {
              label: 'TMDB Collections',
              collection: config.name,
              mediaType,
            }
          );
          return tmdbData;
        }

        const { url: randomUrl, title: listTitle } = randomResult;

        // Store the dynamic title for use in generateCollectionNameWithCustom
        if (config.template === 'DYNAMIC_RANDOM_TITLE') {
          this.dynamicRandomTitle = listTitle;
          const prefix = config.dynamicTitlePrefix || '';
          const prefixedName = prefix ? `${prefix} ${listTitle}` : listTitle;
          this.updateCollectionConfigField(config.id, { name: prefixedName });
        }

        logger.info(`Using random TMDB collection: ${randomUrl}`, {
          label: 'TMDB Collections',
          collection: config.name,
          randomUrl,
          listTitle,
        });

        // Parse TMDB collection URL to get collection ID (same as custom)
        const urlMatch = randomUrl.match(/themoviedb\.org\/collection\/(\d+)/);
        if (!urlMatch) {
          throw this.createSyncError(
            CollectionSyncErrorType.CONFIGURATION_ERROR,
            `Invalid TMDB collection URL: ${randomUrl}`
          );
        }

        const collectionData = await this.tmdbClient.getCollection({
          collectionId: parseInt(urlMatch[1], 10),
        });
        if (collectionData.parts) {
          tmdbData.push(
            ...collectionData.parts.map((item) => ({
              ...item,
              media_type: 'movie' as const,
            }))
          );
        }
        break;
      }
    }

    return tmdbData;
  }

  public async mapSourceDataToItems(
    sourceData: TmdbSourceData[],
    config: CollectionConfig,
    plexClient?: PlexAPI,
    libraryCache?: LibraryItemsCache
  ) {
    const mappedItems: CollectionItem[] = [];
    const missingItems: MissingItem[] = [];

    // Extract all TMDB IDs and prepare lookup data
    const tmdbLookups: {
      tmdbId: number;
      mediaType: 'movie' | 'tv';
      title: string;
      year?: number;
      originalPosition: number;
    }[] = [];
    for (let index = 0; index < sourceData.length; index++) {
      const item = sourceData[index];
      const tmdbId = item.id;
      const mediaType = item.media_type || (item.title ? 'movie' : 'tv');
      const title = item.title || item.name || 'Unknown';

      // Extract year from release_date (movies) or first_air_date (TV shows)
      let year: number | undefined;
      if (item.release_date) {
        year = parseInt(item.release_date.substring(0, 4));
      } else if (item.first_air_date) {
        year = parseInt(item.first_air_date.substring(0, 4));
      }

      tmdbLookups.push({
        tmdbId,
        mediaType,
        title,
        year,
        originalPosition: index + 1,
      });
    }

    if (tmdbLookups.length === 0) {
      const stats = this.createFilteringStats(sourceData.length, 0, {
        'invalid data': sourceData.length,
      });
      return { items: mappedItems, missingItems, stats };
    }

    // Use direct Plex queries instead of Media table
    let plexLookup: Map<string, PlexLookupResult> = new Map();

    if (plexClient) {
      // Pass target library ID to limit search scope to only the collection's target library
      const targetLibraryId = Array.isArray(config.libraryId)
        ? config.libraryId[0]
        : config.libraryId;
      plexLookup = await findPlexItemsByTmdbIds(
        plexClient,
        tmdbLookups,
        targetLibraryId,
        libraryCache, // OPTIMIZATION: Pass library cache to avoid repeated API calls
        false // Library-scoped search for collection creation
      );
    } else {
      logger.warn('No Plex client provided to mapSourceDataToItems', {
        label: 'TMDB Collections',
      });
    }

    // Process items using the Plex lookup map
    for (const lookup of tmdbLookups) {
      const key = `${lookup.tmdbId}-${lookup.mediaType}`;
      const plexItem = plexLookup.get(key);

      if (plexItem) {
        mappedItems.push({
          ratingKey: plexItem.ratingKey,
          title: lookup.title,
          type: lookup.mediaType,
          tmdbId: lookup.tmdbId,
          tvdbId: plexItem.tvdbId,
          addedAt: plexItem.addedAt,
          releaseDate: plexItem.releaseDate,
          metadata: {
            libraryKey: plexItem.libraryKey,
            originalPosition: lookup.originalPosition, // CRITICAL: Preserve source order for multi-source interleaving
          },
        });
      } else {
        // Item exists in TMDB but not in Plex
        missingItems.push({
          tmdbId: lookup.tmdbId,
          mediaType: lookup.mediaType,
          title: lookup.title,
          year: lookup.year,
          originalPosition: lookup.originalPosition,
          source: this.source,
        });
      }
    }

    const stats = this.createFilteringStats(
      sourceData.length,
      mappedItems.length,
      {
        'missing from plex': missingItems.length,
        'invalid data': sourceData.length - tmdbLookups.length,
      }
    );

    return {
      items: mappedItems,
      missingItems,
      stats,
    };
  }

  public async generateCollectionNameWithCustom(
    config: CollectionConfig,
    mediaType: 'movie' | 'tv',
    libraryCache?: LibraryItemsCache
  ): Promise<string> {
    // Handle DYNAMIC_RANDOM_TITLE using stored title from fetchSourceData
    if (config.template === 'DYNAMIC_RANDOM_TITLE' && this.dynamicRandomTitle) {
      const prefix = config.dynamicTitlePrefix || '';
      return prefix
        ? `${prefix} ${this.dynamicRandomTitle}`
        : this.dynamicRandomTitle;
    }

    // Fall back to base implementation for other templates
    return super.generateCollectionNameWithCustom(
      config,
      mediaType,
      libraryCache
    );
  }

  protected async createTemplateContext(
    config: CollectionConfig,
    mediaType: 'movie' | 'tv'
  ): Promise<TmdbTemplateContext> {
    return this.templateEngine.createTmdbContext(
      mediaType,
      config.subtype?.split('_')[0] || 'popular'
    ) as TmdbTemplateContext;
  }

  protected async processConfiguration(
    config: CollectionConfig,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    processedCollectionKeys?: Set<string>,
    libraryCache?: LibraryItemsCache,
    options?: CollectionSyncOptions
  ) {
    // Route to franchise processing if subtype is auto_franchise
    if (config.subtype === 'auto_franchise') {
      return await this.processFranchiseCollections(
        config,
        plexClient,
        allCollections,
        processedCollectionKeys,
        libraryCache
      );
    }

    const sourceData = await this.fetchSourceData(
      config,
      options,
      libraryCache
    );

    const mappedResult = await this.mapSourceDataToItems(
      sourceData,
      config,
      plexClient,
      libraryCache // OPTIMIZATION: Pass library cache to eliminate repeated API calls
    );

    // If TMDB sort is "random", use the general sortOrder mechanism to shuffle
    // (TMDB API doesn't support random, so we fetch by popularity then shuffle)
    const mediaType = getCollectionMediaType(config);
    const tmdbSortBy =
      mediaType === 'tv' ? config.tmdbTvSortBy : config.tmdbMovieSortBy;
    const configForFiltering =
      tmdbSortBy === 'random'
        ? { ...config, sortOrder: 'random' as const }
        : config;

    const { items, missingItems, mappingStats, filteringStats } =
      await this.applyFilteringToMappedItems(mappedResult, configForFiltering);

    // Log processing stats if available
    if (mappingStats || filteringStats) {
      logger.debug('TMDB collection processing stats', {
        label: 'TMDB Collections',
        collection: config.name,
        mappingStats,
        filteringStats,
      });
    }

    // Tag existing items in Radarr/Sonarr (if enabled)
    await this.tagExistingItemsInArr(items, config);

    // Handle placeholder cleanup and process missing items
    const placeholderItems = await this.handlePlaceholdersAndMissingItems(
      items,
      missingItems,
      config,
      plexClient,
      libraryCache,
      missingItems && missingItems.length > 0
        ? () => this.handleAutoRequests(missingItems, config)
        : undefined
    );

    // Add placeholder items to the collection
    let finalItems = items;
    if (placeholderItems.length > 0) {
      finalItems = this.mergePlaceholders(
        items,
        placeholderItems,
        missingItems,
        config
      );
    }

    if (finalItems.length === 0) return { created: 0, updated: 0 };

    // Use the new media type processing strategy
    return await this.processWithMediaTypeStrategy(
      finalItems,
      config,
      plexClient,
      allCollections,
      processedCollectionKeys,
      undefined, // userInfo
      libraryCache,
      missingItems
    );
  }

  protected async createCollection(
    items: CollectionItem[],
    mediaType: 'movie' | 'tv',
    collectionName: string,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    config: CollectionConfig,
    processedCollectionKeys?: Set<string>
  ) {
    // Use the new standardized approach via BaseCollectionSync
    const result = await this.createOrUpdateCollectionStandardized(
      items,
      collectionName,
      mediaType,
      config,
      plexClient,
      allCollections,
      processedCollectionKeys
    );

    return result;
  }

  /**
   * Process franchise collections (1 config = many collections pattern)
   * Discovers all franchises in the library and creates a collection for each
   */
  private async processFranchiseCollections(
    config: CollectionConfig,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    processedCollectionKeys?: Set<string>,
    libraryCache?: LibraryItemsCache
  ): Promise<SyncResult> {
    logger.info('Starting TMDB Auto Franchise Collections discovery', {
      label: 'TMDB Franchise',
      configId: config.id,
      library: config.libraryId,
    });

    // 1. Get all movies from target library via libraryCache
    const libraryMovies = await this.getLibraryMovies(
      config.libraryId,
      libraryCache,
      plexClient
    );

    if (libraryMovies.length === 0) {
      logger.warn('No movies found in library for franchise discovery', {
        label: 'TMDB Franchise',
        libraryId: config.libraryId,
      });
      return { created: 0, updated: 0 };
    }

    logger.debug(`Found ${libraryMovies.length} movies in library`, {
      label: 'TMDB Franchise',
    });

    // 2. Extract TMDB IDs from Plex library items
    const tmdbIds = this.extractTmdbIdsFromLibrary(libraryMovies);

    if (tmdbIds.length === 0) {
      logger.warn('No TMDB IDs found in library movies', {
        label: 'TMDB Franchise',
      });
      return { created: 0, updated: 0 };
    }

    logger.debug(`Extracted ${tmdbIds.length} TMDB IDs from library`, {
      label: 'TMDB Franchise',
    });

    // 3. Fetch TMDB movie details and extract franchise info
    const language = await getTmdbLanguage(config.libraryId);
    const { franchiseMap: tmdbFranchises, failedCount } =
      await this.discoverFranchises(tmdbIds, language);

    logger.info(`Discovered ${tmdbFranchises.size} unique franchises`, {
      label: 'TMDB Franchise',
    });

    // The user's added and excluded movies, so every step below counts them
    const franchiseMap = await applyFranchiseOverrides(
      tmdbFranchises,
      config.franchiseOverrides,
      (tmdbId) => this.resolveFranchiseMovie(tmdbId, language)
    );

    // 4. Pre-filter on TMDB parts; the library-count gate follows
    const libraryOwned = new Set(tmdbIds.map(Number));
    const validFranchises = this.filterFranchisesByMinItems(
      franchiseMap,
      2,
      !!config.franchiseCountReleasedOnly,
      libraryOwned
    );
    // Excludes can take a franchise under two parts; keeping it lets the gate remove its collection
    for (const franchiseId of this.filterFranchisesByMinItems(
      tmdbFranchises,
      2,
      !!config.franchiseCountReleasedOnly,
      libraryOwned
    ).keys()) {
      const franchiseData = franchiseMap.get(franchiseId);
      if (franchiseData && !validFranchises.has(franchiseId)) {
        validFranchises.set(franchiseId, franchiseData);
      }
    }

    // A skipped franchise never gets a collection, whatever its size
    const skipped = [...validFranchises.keys()].filter(
      (franchiseId) => config.franchiseOverrides?.[String(franchiseId)]?.skip
    );
    for (const franchiseId of skipped) validFranchises.delete(franchiseId);

    logger.info(
      `${validFranchises.size} franchises have 2+ movies in TMDB parts`,
      {
        label: 'TMDB Franchise',
      }
    );

    // 5. Library-count gate. A franchise is only treated as below the minimum when a
    // fresh, complete library read confirms it; otherwise the per-franchise lookup decides.
    const minimumItems = this.getFranchiseMinimumItems(config);
    const countOwned = (
      franchiseData: TmdbFranchiseSourceData,
      owned: Set<number>
    ) =>
      franchiseData.movies.filter((movie) => owned.has(Number(movie.tmdbId)))
        .length;

    const candidates = [...validFranchises].filter(
      ([, franchiseData]) =>
        countOwned(franchiseData, libraryOwned) < minimumItems
    );

    const belowMin = new Map<number, number>();
    if (candidates.length > 0 && failedCount === 0) {
      const freshOwned = await this.readOwnedTmdbIdsTwice(
        plexClient,
        config.libraryId
      );
      if (freshOwned) {
        for (const [franchiseId, franchiseData] of candidates) {
          const ownedCount = countOwned(franchiseData, freshOwned);
          if (ownedCount < minimumItems) belowMin.set(franchiseId, ownedCount);
        }
      }
    }

    const qualifying = new Map(
      [...validFranchises].filter(([franchiseId]) => !belowMin.has(franchiseId))
    );

    logger.info(
      `${qualifying.size} franchises kept, ${belowMin.size} below the minimum of ${minimumItems}`,
      {
        label: 'TMDB Franchise',
        unconfirmed: candidates.length - belowMin.size,
      }
    );

    // TMDB's own parts, so the settings screen can show excluded movies unticked.
    // Kept is not built: an unconfirmed count stays kept, and the per-franchise lookup skips it.
    writeFranchiseSnapshot(
      config.id,
      buildFranchiseSnapshot(
        config.libraryId,
        tmdbFranchises,
        new Set(
          [...qualifying]
            .filter(
              ([, franchiseData]) =>
                countOwned(franchiseData, libraryOwned) >= minimumItems
            )
            .map(([franchiseId]) => franchiseId)
        ),
        libraryOwned
      )
    );

    // 6. Placeholder cleanup: one call for the whole config (MultiSourceOrchestrator
    // shape), not once per franchise - every franchise shares one configId, so the
    // membership set must cover every kept franchise's movies or a later franchise's
    // pass would treat an earlier franchise's placeholders as orphaned. Below-minimum
    // franchises drop out only when their counts were confirmed.
    let allFranchiseTmdbIds: Set<number> | undefined;

    if (failedCount > 0) {
      // discoverFranchises absorbs per-movie/per-collection TMDB failures, so any
      // union built from franchiseMap may be missing movies from franchises we never
      // discovered. Skip orphan cleanup rather than delete placeholders against an
      // incomplete membership set - a bounded, reversible leak beats an irreversible
      // delete.
      logger.warn(
        `Skipping franchise orphan cleanup this sync: ${failedCount} TMDB lookup(s) failed during discovery, franchise membership may be incomplete`,
        { label: 'TMDB Franchise', configId: config.id, failedCount }
      );
    } else if (qualifying.size > 0) {
      allFranchiseTmdbIds = new Set<number>();
      for (const franchiseData of qualifying.values()) {
        for (const movie of franchiseData.movies) {
          // Placeholders are keyed by the numeric id they had at creation; coerce so
          // a string-typed id from upstream still matches instead of getting dropped.
          const numericTmdbId = Number(movie.tmdbId);
          if (Number.isFinite(numericTmdbId) && numericTmdbId > 0) {
            allFranchiseTmdbIds.add(numericTmdbId);
          }
        }
      }

      const { handlePlaceholderCleanup } = await import(
        '@server/lib/placeholders/services/PlaceholderCleanup'
      );
      await handlePlaceholderCleanup(
        config,
        plexClient,
        libraryCache,
        allFranchiseTmdbIds
      );
    }

    // 7. Remove collections for franchises now below the minimum (positive evidence only)
    let deleted = 0;
    if (belowMin.size > 0) {
      deleted = await this.removeBelowMinimumFranchiseCollections(
        config,
        plexClient,
        allCollections,
        belowMin,
        minimumItems
      );
    }
    if (config.franchiseCountReleasedOnly && failedCount === 0) {
      const tooFewReleased = franchisesWithTooFewReleased(
        franchiseMap,
        validFranchises,
        2,
        libraryOwned
      );
      if (tooFewReleased.size > 0) {
        deleted += await this.removeBelowMinimumFranchiseCollections(
          config,
          plexClient,
          allCollections,
          tooFewReleased,
          2,
          'released in TMDB',
          2
        );
      }
    }

    deleted += await this.removeSkippedFranchiseCollections(
      config,
      plexClient,
      allCollections,
      skipped
    );

    if (qualifying.size === 0) {
      logger.info(
        `No franchises with ${minimumItems}+ movies in library found`,
        { label: 'TMDB Franchise' }
      );
      return deleted > 0
        ? { created: 0, updated: 0, mutated: true }
        : { created: 0, updated: 0 };
    }

    // 8. Create Plex collection for each franchise
    let created = 0;
    let updated = 0;

    for (const [franchiseId, franchiseData] of qualifying) {
      try {
        const excludedIds = new Set(
          config.franchiseOverrides?.[String(franchiseId)]?.exclude ?? []
        );
        const result = await this.processSingleFranchise(
          franchiseData,
          config,
          plexClient,
          allCollections,
          processedCollectionKeys,
          libraryCache,
          allFranchiseTmdbIds,
          new Set(
            libraryMovies
              .filter((movie) => movie.tmdbId && excludedIds.has(movie.tmdbId))
              .map((movie) => movie.ratingKey)
          )
        );
        created += result.created;
        updated += result.updated;
      } catch (error) {
        logger.error(
          `Error processing franchise ${franchiseData.franchiseName} (ID: ${franchiseId})`,
          {
            label: 'TMDB Franchise',
            error: error instanceof Error ? error.message : String(error),
          }
        );
      }
    }

    logger.info(
      `TMDB Auto Franchise Collections complete: ${created} created, ${updated} updated, ${deleted} removed`,
      {
        label: 'TMDB Franchise',
      }
    );

    return deleted > 0
      ? { created, updated, mutated: true }
      : { created, updated };
  }

  // Two matching reads rule out a library change landing between page requests
  private async readOwnedTmdbIdsTwice(
    plexClient: PlexAPI,
    libraryId: string
  ): Promise<Set<number> | undefined> {
    const first = await this.readOwnedTmdbIds(plexClient, libraryId);
    if (!first) return undefined;
    const second = await this.readOwnedTmdbIds(plexClient, libraryId);
    if (!second) return undefined;
    if (
      first.size !== second.size ||
      [...first].some((id) => !second.has(id))
    ) {
      logger.info(
        'Franchise collections are not removed this sync: library changed between reads',
        { label: 'TMDB Franchise', libraryId }
      );
      return undefined;
    }
    return first;
  }

  /**
   * Undefined unless every page was read, the total held steady, each page overlapped
   * the previous one on the same item, and every item carried a TMDB id.
   */
  private async readOwnedTmdbIds(
    plexClient: PlexAPI,
    libraryId: string
  ): Promise<Set<number> | undefined> {
    const owned = new Set<number>();
    const pageSize = 500;
    let expectedTotal: number | undefined;
    let read = 0;
    let lastRatingKey: string | undefined;
    let unidentified = 0;
    let problem: string | undefined;

    try {
      do {
        const overlap = read > 0 ? 1 : 0;
        const { totalSize, items } = await plexClient.getLibraryContents(
          libraryId,
          { offset: read - overlap, size: pageSize + overlap }
        );
        if (expectedTotal === undefined) expectedTotal = totalSize;
        if (totalSize !== expectedTotal) {
          problem = 'library size changed';
          break;
        }
        if (overlap && items[0]?.ratingKey !== lastRatingKey) {
          problem = 'library shifted';
          break;
        }
        const fresh = items.slice(overlap);
        if (fresh.length === 0) {
          problem = 'page came back empty';
          break;
        }
        for (const item of fresh) {
          const tmdbId = this.extractTmdbIdFromGuid(item.Guid);
          if (tmdbId) owned.add(tmdbId);
          else unidentified++;
        }
        read += fresh.length;
        lastRatingKey = fresh[fresh.length - 1].ratingKey;
      } while (read < expectedTotal);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }

    if (!problem && read !== expectedTotal) problem = 'incomplete read';
    if (!problem && unidentified > 0) {
      problem = `${unidentified} items without a TMDB id`;
    }
    if (problem) {
      logger.info(
        `Franchise collections are not removed this sync: ${problem}`,
        { label: 'TMDB Franchise', libraryId, read, expectedTotal }
      );
      return undefined;
    }
    return owned;
  }

  private getFranchiseMinimumItems(config: CollectionConfig): number {
    const value = Number(config.franchiseMinimumItems);
    return Number.isInteger(value) && value >= 1 ? value : 2;
  }

  private async removeBelowMinimumFranchiseCollections(
    config: CollectionConfig,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    belowMin: Map<number, number>,
    minimumItems: number,
    countedAs = 'in library',
    onlyBelowItems?: number
  ): Promise<number> {
    let deleted = 0;

    for (const [franchiseId, realCount] of belowMin) {
      const label =
        `AgregarrAutoFranchise-${config.id}-${franchiseId}`.toLowerCase();

      for (const collection of allCollections) {
        if (collection.libraryKey !== config.libraryId) continue;
        const labels = Array.isArray(collection.labels)
          ? collection.labels
          : [];
        const hasLabel = labels.some((entry) => {
          const text = typeof entry === 'string' ? entry : entry?.tag;
          return !!text && text.toLowerCase() === label;
        });
        if (!hasLabel) continue;
        if (onlyBelowItems !== undefined) {
          const childCount = Number(
            (await plexClient.getCollectionMetadataSafe(collection.ratingKey))
              ?.childCount
          );
          if (!Number.isFinite(childCount) || childCount >= onlyBelowItems) {
            logger.info(
              `Keeping franchise collection "${collection.title}": Plex reports ${childCount} items`,
              {
                label: 'TMDB Franchise',
                ratingKey: collection.ratingKey,
                franchiseId,
              }
            );
            continue;
          }
        }

        try {
          await plexClient.deleteCollection(collection.ratingKey);
          deleted++;
          logger.info(
            `Removed franchise collection below minimum (${realCount} ${countedAs}, minimum ${minimumItems}): ${collection.title}`,
            {
              label: 'TMDB Franchise',
              ratingKey: collection.ratingKey,
              franchiseId,
            }
          );
        } catch (error) {
          logger.warn(
            `Failed to remove franchise collection "${collection.title}"`,
            {
              label: 'TMDB Franchise',
              ratingKey: collection.ratingKey,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }
    }

    return deleted;
  }

  // Removes the collections of franchises the user skipped
  private async removeSkippedFranchiseCollections(
    config: CollectionConfig,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    skipped: number[]
  ): Promise<number> {
    let deleted = 0;
    for (const franchiseId of skipped) {
      const label =
        `AgregarrAutoFranchise-${config.id}-${franchiseId}`.toLowerCase();
      for (const collection of allCollections) {
        if (collection.libraryKey !== config.libraryId) continue;
        const labels = Array.isArray(collection.labels)
          ? collection.labels
          : [];
        const hasLabel = labels.some((entry) => {
          const text = typeof entry === 'string' ? entry : entry?.tag;
          return !!text && text.toLowerCase() === label;
        });
        if (!hasLabel) continue;
        try {
          await plexClient.deleteCollection(collection.ratingKey);
          deleted++;
          logger.info(
            `Removed franchise collection skipped in settings: ${collection.title}`,
            {
              label: 'TMDB Franchise',
              ratingKey: collection.ratingKey,
              franchiseId,
            }
          );
        } catch (error) {
          logger.warn(
            `Failed to remove franchise collection "${collection.title}"`,
            {
              label: 'TMDB Franchise',
              ratingKey: collection.ratingKey,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }
    }
    return deleted;
  }

  /**
   * Get all movies from the specified library
   */
  private async getLibraryMovies(
    libraryId: string,
    libraryCache: LibraryItemsCache | undefined,
    plexClient: PlexAPI
  ): Promise<CollectionItem[]> {
    if (libraryCache && libraryCache[libraryId]) {
      // Use cache if available - convert cached items to CollectionItem format
      // Note: No need to filter by type as library is already movie-specific
      const cachedLibrary = libraryCache[libraryId];
      return cachedLibrary.map((item) => ({
        ratingKey: item.ratingKey,
        title: item.title,
        type: 'movie' as const,
        tmdbId: this.extractTmdbIdFromGuid(item.Guid),
      }));
    }

    // Fetch from Plex if cache not available
    const items = await plexClient.getAllLibraryContents(libraryId);
    const movies = items
      .filter((item) => item.type === 'movie')
      .map((item) => ({
        ratingKey: item.ratingKey,
        title: item.title,
        type: 'movie' as const,
        year: item.year,
        tmdbId: this.extractTmdbIdFromGuid(item.Guid),
      }));

    return movies;
  }

  /**
   * Extract TMDB ID from Plex GUID array
   */
  private extractTmdbIdFromGuid(
    guids: { id: string }[] | undefined
  ): number | undefined {
    if (!guids || guids.length === 0) return undefined;

    for (const guid of guids) {
      if (guid.id.startsWith('tmdb://')) {
        const tmdbId = parseInt(guid.id.replace('tmdb://', ''), 10);
        if (!isNaN(tmdbId)) {
          return tmdbId;
        }
      }
    }

    return undefined;
  }

  /**
   * Extract TMDB IDs from library items
   */
  private extractTmdbIdsFromLibrary(libraryMovies: CollectionItem[]): number[] {
    const tmdbIds: number[] = [];

    for (const movie of libraryMovies) {
      if (movie.tmdbId) {
        tmdbIds.push(movie.tmdbId);
      }
    }

    return tmdbIds;
  }

  /**
   * Discover franchises by fetching TMDB movie details
   * Uses caching to minimize API calls (48h TTL)
   */
  private async discoverFranchises(
    tmdbIds: number[],
    language = 'en'
  ): Promise<{
    franchiseMap: Map<number, TmdbFranchiseSourceData>;
    failedCount: number;
  }> {
    const franchiseMap = new Map<number, TmdbFranchiseSourceData>();
    const processedTmdbIds = new Set<number>(); // Track which movies we've already handled
    let cacheHits = 0;
    let movieApiCalls = 0;
    let collectionApiCalls = 0;
    let failedCount = 0;

    for (const tmdbId of tmdbIds) {
      // Skip if we've already processed this movie (from a franchise collection fetch)
      if (processedTmdbIds.has(tmdbId)) {
        continue;
      }

      try {
        // Check cache first (48h TTL)
        let movieDetails = syncCacheService.getTmdbMovieDetails(tmdbId);

        if (movieDetails) {
          cacheHits++;
        } else {
          // Fetch from TMDB API
          movieDetails = await this.tmdbClient.getMovie({
            movieId: tmdbId,
            language,
          });
          movieApiCalls++;

          // Cache the result with 48h TTL
          syncCacheService.setTmdbMovieDetails(tmdbId, movieDetails);
        }

        // Mark this movie as processed
        processedTmdbIds.add(tmdbId);

        // If this movie belongs to a franchise, fetch the entire collection immediately
        if (
          movieDetails.belongs_to_collection &&
          movieDetails.belongs_to_collection.id
        ) {
          const franchiseId = movieDetails.belongs_to_collection.id;

          // Skip if we've already fetched this franchise
          if (franchiseMap.has(franchiseId)) {
            continue;
          }

          // Fetch the complete collection (includes all movies in correct order)
          const collectionData = await this.tmdbClient.getCollection({
            collectionId: franchiseId,
            language,
          });
          collectionApiCalls++;

          // A null/missing/empty parts response is indistinguishable from a dropped
          // API call - count it as a failed discovery rather than recording a
          // spurious empty franchise, so the placeholder-cleanup union below (gated
          // on failedCount) doesn't treat it as authoritative.
          if (!collectionData.parts || collectionData.parts.length === 0) {
            failedCount++;
            logger.warn(
              `TMDB collection ${franchiseId} returned no parts data`,
              { label: 'TMDB Franchise', franchiseId }
            );
            continue;
          }

          // Extract movies from collection and sort by release date
          // (TMDB parts order is not guaranteed to be release-date order)
          const movies = collectionData.parts.map((part) => ({
            tmdbId: part.id,
            title: part.title || 'Unknown',
            releaseDate: part.release_date,
          }));

          movies.sort((a, b) => {
            const dateA = a.releaseDate || '';
            const dateB = b.releaseDate || '';
            if (!dateA && !dateB) return 0;
            if (!dateA) return 1;
            if (!dateB) return -1;
            return dateA.localeCompare(dateB);
          });

          // Mark all movies in this franchise as processed to avoid redundant API calls
          for (const movie of movies) {
            processedTmdbIds.add(movie.tmdbId);
          }

          franchiseMap.set(franchiseId, {
            franchiseId,
            franchiseName: collectionData.name,
            franchisePosterPath: collectionData.poster_path,
            franchiseBackdropPath: collectionData.backdrop_path,
            movies,
          });

          logger.debug(
            `Fetched franchise "${collectionData.name}" with ${movies.length} movies, marked ${movies.length} movie IDs as processed`,
            {
              label: 'TMDB Franchise',
              franchiseId,
            }
          );
        }
      } catch (error) {
        failedCount++;
        logger.warn(`Error processing TMDB movie ID ${tmdbId}`, {
          label: 'TMDB Franchise',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logger.info(
      `TMDB franchise discovery complete: ${movieApiCalls} movie API calls, ${collectionApiCalls} collection API calls (${
        tmdbIds.length - processedTmdbIds.size
      } movies skipped)`,
      {
        label: 'TMDB Franchise',
        totalMovies: tmdbIds.length,
        processedMovies: processedTmdbIds.size,
        skippedMovies: tmdbIds.length - processedTmdbIds.size,
        cacheHits,
        failedCount,
      }
    );

    return { franchiseMap, failedCount };
  }

  // A movie the user added to a franchise, read through the same cache as discovery
  private async resolveFranchiseMovie(
    tmdbId: number,
    language: string
  ): Promise<TmdbFranchiseSourceData['movies'][number] | undefined> {
    try {
      let movieDetails = syncCacheService.getTmdbMovieDetails(tmdbId);
      if (!movieDetails) {
        movieDetails = await this.tmdbClient.getMovie({
          movieId: tmdbId,
          language,
        });
        syncCacheService.setTmdbMovieDetails(tmdbId, movieDetails);
      }
      return {
        tmdbId,
        title: movieDetails.title || 'Unknown',
        releaseDate: movieDetails.release_date,
      };
    } catch (error) {
      logger.warn(`Could not look up added franchise movie ${tmdbId}`, {
        label: 'TMDB Franchise',
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * Filter franchises to only include those with minimum number of movies
   */
  private filterFranchisesByMinItems(
    franchiseMap: Map<number, TmdbFranchiseSourceData>,
    minItems: number,
    releasedOnly = false,
    owned: ReadonlySet<number> = new Set()
  ): Map<number, TmdbFranchiseSourceData> {
    const filtered = new Map<number, TmdbFranchiseSourceData>();

    for (const [franchiseId, franchiseData] of franchiseMap) {
      if (
        countFranchiseParts(
          franchiseData.movies,
          releasedOnly,
          undefined,
          owned
        ) >= minItems
      ) {
        filtered.set(franchiseId, franchiseData);
      }
    }

    return filtered;
  }

  // /collection/{id}?language= falls back to TMDB's primary poster in any language
  private async resolveFranchisePosterPath(
    franchiseData: TmdbFranchiseSourceData,
    libraryId: string
  ): Promise<string | undefined> {
    try {
      const language = await getTmdbLanguage(libraryId);
      const images = await this.tmdbClient.getCollectionImages({
        collectionId: franchiseData.franchiseId,
        languages: [...new Set([toImageLanguage(language), 'en', 'null'])].join(
          ','
        ),
      });
      const picked = pickFranchisePoster(images.posters ?? [], language);
      if (picked) return picked;
    } catch (error) {
      logger.debug(
        `Franchise poster language lookup failed for ${franchiseData.franchiseName}, using TMDB default`,
        {
          label: 'TMDB Franchise',
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }
    return franchiseData.franchisePosterPath;
  }

  /**
   * Process a single franchise collection
   */
  private async processSingleFranchise(
    franchiseData: TmdbFranchiseSourceData,
    config: CollectionConfig,
    plexClient: PlexAPI,
    allCollections: PlexCollection[],
    processedCollectionKeys?: Set<string>,
    libraryCache?: LibraryItemsCache,
    sourceTmdbIds?: Set<number>,
    excludedRatingKeys?: ReadonlySet<string>
  ): Promise<SyncResult> {
    // Generate collection name using template engine
    const context = this.templateEngine.createFranchiseContext(franchiseData);

    // Handle custom template selection - franchise collections are movie-only
    const template = (() => {
      if (config.template === 'custom') {
        return config.customMovieTemplate || config.name || '{franchiseName}';
      }
      return config.template || '{franchiseName}';
    })();

    const collectionName = await this.templateEngine.processTemplate(
      template,
      context
    );

    // Create label for tracking auto-managed franchise collections
    // Format: AgregarrAutoFranchise-{configId}-{franchiseId}
    // This allows us to distinguish auto-managed from manually-created collections
    const customLabel = `AgregarrAutoFranchise-${config.id}-${franchiseData.franchiseId}`;

    logger.debug(`Processing franchise: ${collectionName}`, {
      label: 'TMDB Franchise',
      franchiseId: franchiseData.franchiseId,
      movieCount: franchiseData.movies.length,
      customLabel,
    });

    const plexItems = await this.findPlexItemsForFranchise(
      franchiseData,
      config.libraryId,
      plexClient,
      libraryCache
    );

    // Also catches the lookup's swallowed Plex errors, which come back empty
    const minimumItems = this.getFranchiseMinimumItems(config);
    if (plexItems.length < minimumItems) {
      logger.debug(
        `Franchise ${collectionName} has ${plexItems.length} of ${minimumItems} required items in Plex, skipping`,
        { label: 'TMDB Franchise' }
      );
      return { created: 0, updated: 0 };
    }

    logger.debug(
      `Found ${plexItems.length} Plex items for franchise ${collectionName}`,
      {
        label: 'TMDB Franchise',
      }
    );

    // Identify missing movies from the franchise
    const plexTmdbIds = new Set(plexItems.map((item) => item.tmdbId));
    const missingItems: MissingItem[] = [];

    for (let index = 0; index < franchiseData.movies.length; index++) {
      const movie = franchiseData.movies[index];
      if (!plexTmdbIds.has(movie.tmdbId)) {
        // Extract year from release date (format: YYYY-MM-DD)
        let year: number | undefined;
        if (movie.releaseDate) {
          year = parseInt(movie.releaseDate.substring(0, 4));
        }

        missingItems.push({
          tmdbId: movie.tmdbId,
          mediaType: 'movie',
          title: movie.title,
          year,
          originalPosition: index + 1,
          source: this.source,
        });
      }
    }

    if (missingItems.length > 0) {
      logger.info(
        `Franchise ${collectionName}: ${missingItems.length} missing movies identified`,
        {
          label: 'TMDB Franchise',
          foundInPlex: plexItems.length,
          missingCount: missingItems.length,
          totalFranchiseMovies: franchiseData.movies.length,
        }
      );
    }

    // Tag existing items in Radarr/Sonarr (if enabled)
    await this.tagExistingItemsInArr(plexItems, config);

    // Placeholder cleanup already ran once for the whole config in
    // processFranchiseCollections - only create placeholders for this franchise's
    // missing items here.
    const placeholderItems = await this.processMissingItems(
      missingItems,
      config,
      plexClient,
      missingItems.length > 0
        ? () => this.handleAutoRequests(missingItems, config)
        : undefined,
      sourceTmdbIds
    );

    // Merge Plex items and placeholders in TMDB franchise order
    let finalItems: CollectionItem[];
    if (placeholderItems.length > 0) {
      const plexByTmdbId = new Map(
        plexItems
          .filter(
            (item): item is CollectionItem & { tmdbId: number } =>
              item.tmdbId != null
          )
          .map((item) => [item.tmdbId, item])
      );
      const placeholderByTmdbId = new Map(
        placeholderItems
          .filter(
            (item): item is CollectionItem & { tmdbId: number } =>
              item.tmdbId != null
          )
          .map((item) => [item.tmdbId, item])
      );

      finalItems = [];
      for (const movie of franchiseData.movies) {
        const plex = plexByTmdbId.get(movie.tmdbId);
        if (plex) {
          finalItems.push(plex);
        } else {
          const placeholder = placeholderByTmdbId.get(movie.tmdbId);
          if (placeholder) {
            finalItems.push(placeholder);
          }
        }
      }

      logger.debug(
        `Merged ${placeholderItems.length} placeholder items into franchise ${collectionName} in TMDB order`,
        {
          label: 'TMDB Franchise',
          plexItems: plexItems.length,
          placeholderItems: placeholderItems.length,
          total: finalItems.length,
        }
      );
    } else {
      finalItems = plexItems;
    }
    finalItems = await applyLabelExclusions(
      finalItems,
      config,
      plexClient,
      this.source
    );

    const franchisePosterPath = config.useTmdbFranchisePoster
      ? await this.resolveFranchisePosterPath(franchiseData, config.libraryId)
      : franchiseData.franchisePosterPath;

    // Check if we should skip auto-poster generation
    // Only skip if useTmdbFranchisePoster is enabled AND the poster is actually available
    const shouldSkipAutoPoster =
      config.useTmdbFranchisePoster && !!franchisePosterPath;

    const configForProcessing = shouldSkipAutoPoster
      ? { ...config, autoPoster: false }
      : config;

    // Create or update collection with custom label for tracking
    // Label-based tracking is the primary method (like Overseerr),
    // with name as fallback for user-created collections
    const result = await this.createOrUpdateCollectionStandardized(
      finalItems,
      collectionName,
      'movie',
      configForProcessing,
      plexClient,
      allCollections,
      processedCollectionKeys,
      {
        customLabel, // Enables findExistingCollection() to track by label
        // An excluded movie was taken out on purpose, so it is not stale
        skipStaleLabelKeys: excludedRatingKeys,
      },
      missingItems // Enable Quick Sync for franchise collections
    );

    // Handle poster upload and collection mode
    const collectionRatingKey = result.collectionRatingKey;
    if (collectionRatingKey) {
      // Set collection mode if hideIndividualItems is enabled
      if (config.hideIndividualItems) {
        try {
          await plexClient.updateCollectionMode(collectionRatingKey, 1);
          logger.debug(
            `Set collectionMode=1 (hide items) for franchise: ${collectionName}`,
            {
              label: 'TMDB Franchise',
              collectionRatingKey,
            }
          );
        } catch (error) {
          logger.warn(
            `Failed to set collection mode for ${collectionName}, continuing`,
            {
              label: 'TMDB Franchise',
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }

      // Try to use TMDB franchise poster if enabled
      if (config.useTmdbFranchisePoster) {
        let tmdbPosterSuccess = false;

        if (franchisePosterPath) {
          try {
            const tmdbPosterUrl = `https://image.tmdb.org/t/p/original${franchisePosterPath}`;
            const posterManager = plexClient['posterManager'];

            logger.debug(
              `Uploading TMDB franchise poster for ${collectionName}`,
              {
                label: 'TMDB Franchise',
                tmdbPosterUrl,
                collectionRatingKey,
              }
            );

            await posterManager.uploadPosterFromUrl(
              collectionRatingKey,
              tmdbPosterUrl
            );
            await posterManager.lockPoster(collectionRatingKey);

            logger.info(
              `Successfully uploaded TMDB franchise poster for ${collectionName}`,
              {
                label: 'TMDB Franchise',
              }
            );
            tmdbPosterSuccess = true;
          } catch (error) {
            logger.error(
              `Error uploading TMDB franchise poster for ${collectionName}, will fallback to auto-poster`,
              {
                label: 'TMDB Franchise',
                error: error instanceof Error ? error.message : String(error),
              }
            );
          }
        } else {
          logger.warn(
            `No TMDB franchise poster available for ${collectionName}, will fallback to auto-poster`,
            {
              label: 'TMDB Franchise',
              franchiseId: franchiseData.franchiseId,
            }
          );
        }

        // Fallback to auto-poster if TMDB poster failed or unavailable
        if (!tmdbPosterSuccess) {
          try {
            await this.generateAutoPoster(
              collectionName,
              config,
              collectionRatingKey,
              plexClient,
              finalItems,
              { customLabel }
            );
          } catch (error) {
            logger.error(
              `Error generating fallback auto-poster for ${collectionName}`,
              {
                label: 'TMDB Franchise',
                error: error instanceof Error ? error.message : String(error),
              }
            );
          }
        }
      }
      // Use auto-poster by default if useTmdbFranchisePoster is not enabled
      // (This is already handled by createOrUpdateCollectionStandardized based on autoPoster config)
    }

    return result;
  }

  /**
   * Find Plex items for a franchise using TMDB IDs
   */
  private async findPlexItemsForFranchise(
    franchiseData: TmdbFranchiseSourceData,
    libraryId: string,
    plexClient: PlexAPI,
    libraryCache?: LibraryItemsCache
  ): Promise<CollectionItem[]> {
    // Build TMDB lookup array
    const tmdbLookups = franchiseData.movies.map((movie) => ({
      tmdbId: movie.tmdbId,
      mediaType: 'movie' as const,
      title: movie.title,
    }));

    // Use existing utility to find Plex items by TMDB IDs
    const matchedItems = await findPlexItemsByTmdbIds(
      plexClient,
      tmdbLookups,
      libraryId,
      libraryCache,
      false
    );

    // Convert to CollectionItem array, preserving franchiseData.movies order
    const items: CollectionItem[] = [];
    for (const movie of franchiseData.movies) {
      const key = `${movie.tmdbId}-movie`;
      const plexItem = matchedItems.get(key);

      if (plexItem) {
        items.push({
          ratingKey: plexItem.ratingKey,
          title: plexItem.title,
          type: 'movie',
          tmdbId: movie.tmdbId,
          tvdbId: plexItem.tvdbId,
          addedAt: plexItem.addedAt,
          releaseDate: plexItem.releaseDate,
        });
      }
    }

    return items;
  }

  private async handleAutoRequests(
    missingItems: MissingItem[],
    config: CollectionConfig
  ): Promise<void> {
    // Use the unified download service (routes to Overseerr or direct *arr based on config)
    await processMissingItemsWithMode(missingItems, config, 'tmdb');
  }
}

export default TmdbCollectionSync;
