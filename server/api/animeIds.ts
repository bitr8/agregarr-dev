import logger from '@server/logger';
import {
  parseMappings,
  type AnimeMapping,
  type AnimeProviderIds,
  type MediaType,
} from './anibridgeV3';
export type { AnimeProviderIds } from './anibridgeV3';

let mappings = new Map<string, AnimeMapping>();
let loadedAt = 0;
let retryAt = 0;
let loadInFlight: Promise<void> | null = null;

// Maximum allowed response size (50MB - the mapping file is typically ~10-20MB)
const MAX_RESPONSE_SIZE = 50 * 1024 * 1024;
// Allow slow links to keep streaming while aborting stalled downloads.
const FETCH_IDLE_TIMEOUT_MS = 30_000;
const FETCH_TOTAL_TIMEOUT_MS = 10 * 60_000;
const REFRESH_RETRY_MS = 5 * 60_000;

export async function loadAnimeIds(
  url = 'https://github.com/anibridge/anibridge-mappings/releases/download/v3/mappings.min.json'
): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const idleTimeout = setTimeout(abort, FETCH_IDLE_TIMEOUT_MS);
  const totalTimeout = setTimeout(abort, FETCH_TOTAL_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      // be explicit that we want fresh-ish
      cache: 'no-store' as RequestCache,
      signal: controller.signal,
    });

    if (!res.ok) throw new Error(`Anime-IDs fetch failed: ${res.status}`);

    // Check content-length if provided to reject obviously oversized responses
    const contentLength = res.headers.get('content-length');
    if (contentLength && parseInt(contentLength, 10) > MAX_RESPONSE_SIZE) {
      throw new Error(
        `Anime-IDs response too large: ${contentLength} bytes (max: ${MAX_RESPONSE_SIZE})`
      );
    }

    // Stream response with size enforcement to prevent memory exhaustion
    const reader = res.body?.getReader();
    if (!reader) {
      throw new Error('Anime-IDs response body is not readable');
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      // eslint-disable-next-line no-constant-condition -- standard streaming read pattern
      while (true) {
        idleTimeout.refresh();
        const { done, value } = await reader.read();
        if (done) break;

        totalBytes += value.length;
        if (totalBytes > MAX_RESPONSE_SIZE) {
          controller.abort();
          throw new Error(
            `Anime-IDs response too large: exceeded ${MAX_RESPONSE_SIZE} bytes during download`
          );
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    // Combine chunks and decode as UTF-8
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.length;
    }
    const text = new TextDecoder().decode(combined);

    mappings = parseMappings(JSON.parse(text));
    loadedAt = Date.now();
    retryAt = 0;
  } finally {
    clearTimeout(idleTimeout);
    clearTimeout(totalTimeout);
  }
}

export async function ensureAnimeIdsLoaded(
  ttlMs = 12 * 60 * 60 * 1000
): Promise<void> {
  const now = Date.now();
  if (mappings.size && (now - loadedAt <= ttlMs || now < retryAt)) return;
  loadInFlight ??= loadAnimeIds()
    .catch((error) => {
      if (!mappings.size) throw error;
      retryAt = Date.now() + REFRESH_RETRY_MS;
      logger.warn('AniBridge refresh failed, using cached mappings', {
        label: 'AniBridge',
        error: String(error),
      });
    })
    .finally(() => (loadInFlight = null));
  return loadInFlight;
}

// A paired ID can identify an owned show, but must not become a download target.
function withPairedTvId(
  direct: AnimeProviderIds,
  paired?: AnimeProviderIds | null
): AnimeProviderIds {
  if (!paired) return direct;
  if (direct.tmdb && paired.tmdb && direct.tmdb !== paired.tmdb) return direct;
  if (direct.tvdb && paired.tvdb && direct.tvdb !== paired.tvdb) return direct;

  if (!direct.tmdb && paired.tmdb) {
    return { ...direct, plexFallback: { provider: 'tmdb', id: paired.tmdb } };
  }
  if (!direct.tvdb && paired.tvdb) {
    return { ...direct, plexFallback: { provider: 'tvdb', id: paired.tvdb } };
  }
  return direct;
}

export function lookupByAniList(
  id: number,
  type: MediaType,
  malId?: number | null
) {
  const mapped = mappings.get(`anilist:${id}`)?.[type];
  if (!malId || mapped === null) return mapped;
  const mal = mappings.get(`mal:${malId}`);
  if (mapped === undefined) return mal?.[type];
  return type === 'tv' && mal?.anilistId === String(id)
    ? withPairedTvId(mapped, mal.tv)
    : mapped;
}

export function lookupByMal(id: number, type: MediaType) {
  const row = mappings.get(`mal:${id}`);
  const mapped = row?.[type];
  if (!row?.anilistId || mapped === null) return mapped;
  const paired = mappings.get(`anilist:${row.anilistId}`)?.[type];
  if (mapped === undefined) return paired;
  return type === 'tv' ? withPairedTvId(mapped, paired) : mapped;
}

export function aniListIdForMal(id: number) {
  return mappings.get(`mal:${id}`)?.anilistId;
}
