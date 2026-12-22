import { fetchAnimeMappingData } from './animeIds';

export interface AnimeProviderIds {
  tvdb?: string;
  tmdb?: string;
  imdb?: string;
  specialsOnly?: boolean;
}

type MediaType = 'movie' | 'tv';
// An absent media type has no target. A null target has conflicting provider IDs.
type AnimeMapping = Partial<Record<MediaType, AnimeProviderIds | null>> & {
  // null means this MAL row covers multiple AniList titles.
  anilistId?: string | null;
};

let mappings = new Map<string, AnimeMapping>();
let loadedAt = 0;
let loadInFlight: Promise<void> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseProviderTarget(target: string) {
  const match = /^(tmdb|tvdb|imdb)_(movie|show):([^:]+)(?::s(\d+))?$/.exec(
    target
  );
  if (!match) return;

  const [, provider, kind, id, season] = match;
  if (kind === 'movie' && season !== undefined) return;
  const validId =
    provider === 'imdb'
      ? /^tt\d+$/.test(id)
      : /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
  if (!validId) return;

  const mediaType: MediaType = kind === 'show' ? 'tv' : 'movie';
  return {
    mediaType,
    provider: provider as 'tmdb' | 'tvdb' | 'imdb',
    id,
    season,
  };
}

function parseEpisodeMappings(
  targets: Record<string, unknown>,
  isMalRow: boolean
): AnimeMapping {
  const mapping: AnimeMapping = {};
  for (const [target, ranges] of Object.entries(targets)) {
    if (!isRecord(ranges)) continue;
    const hasEpisodes = Object.values(ranges).some(
      (range) => typeof range === 'string' && range.length > 0
    );
    if (!hasEpisodes) continue;

    const alias = isMalRow && /^anilist:([1-9]\d*)$/.exec(target);
    if (alias) {
      mapping.anilistId = mapping.anilistId === undefined ? alias[1] : null;
      continue;
    }
    const parsed = parseProviderTarget(target);
    if (!parsed) continue;
    const { mediaType, provider, id, season } = parsed;
    const ids = mapping[mediaType];
    if (ids === null) continue;

    // Different seasons can name the same series. Conflicting titles block this media type.
    if (ids?.[provider] && ids[provider] !== id) {
      mapping[mediaType] = null;
    } else {
      const providers: AnimeProviderIds = (mapping[mediaType] ??= {});
      providers[provider] = id;
      if (!ids && season === '0') providers.specialsOnly = true;
      if (season !== '0') delete providers.specialsOnly;
    }
  }
  return mapping;
}

function parseMappings(data: unknown): Map<string, AnimeMapping> {
  if (
    !isRecord(data) ||
    !isRecord(data.$meta) ||
    typeof data.$meta.schema_version !== 'string' ||
    !data.$meta.schema_version.startsWith('3.')
  ) {
    throw new Error('Unsupported AniBridge mapping schema');
  }

  const result = new Map<string, AnimeMapping>();
  let aniListCount = 0;
  let malCount = 0;
  for (const [source, targets] of Object.entries(data)) {
    if (!/^(?:anilist|mal):[1-9]\d*$/.test(source) || !isRecord(targets)) {
      continue;
    }

    const mapping = parseEpisodeMappings(targets, source.startsWith('mal:'));
    if (!Object.keys(mapping).length) continue;
    result.set(source, mapping);
    if (mapping.tv || mapping.movie) {
      if (source.startsWith('anilist:')) aniListCount++;
      else malCount++;
    }
  }

  // Each source has over 11,000 provider-bearing rows in v3. Reject a
  // severely truncated release before it can replace the last good index.
  const minimumRows = 5000;
  if (aniListCount < minimumRows || malCount < minimumRows) {
    throw new Error(
      `Incomplete AniBridge mappings: ${aniListCount} AniList, ${malCount} MAL`
    );
  }
  return result;
}

export async function loadAnimeIds(
  url = 'https://github.com/anibridge/anibridge-mappings/releases/download/v3/mappings.min.json'
): Promise<void> {
  mappings = parseMappings(await fetchAnimeMappingData(url));
  loadedAt = Date.now();
}

export async function ensureAnimeIdsLoaded(
  ttlMs = 12 * 60 * 60 * 1000
): Promise<void> {
  if (mappings.size && Date.now() - loadedAt <= ttlMs) return;
  loadInFlight ??= loadAnimeIds().finally(() => (loadInFlight = null));
  return loadInFlight;
}

export function lookupByAniList(
  id: number,
  type: MediaType,
  malId?: number | null
) {
  const mapped = mappings.get(`anilist:${id}`)?.[type];
  return mapped === undefined && malId
    ? mappings.get(`mal:${malId}`)?.[type]
    : mapped;
}

export function lookupByMal(id: number, type: MediaType) {
  const row = mappings.get(`mal:${id}`);
  // Follow at most one alias. Never override a direct or conflicting target.
  if (row?.[type] === undefined && row?.anilistId) {
    return mappings.get(`anilist:${row.anilistId}`)?.[type];
  }
  return row?.[type];
}
