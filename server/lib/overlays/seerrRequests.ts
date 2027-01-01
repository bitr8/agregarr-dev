import type { OverseerrMediaRequest } from '@server/api/overseerr';
import OverseerrAPI from '@server/api/overseerr';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';

export type SeerrRequestStatus =
  | 'pending'
  | 'approved'
  | 'declined'
  | 'failed'
  | 'completed'
  | 'none';

export type SeerrMediaStatus =
  | 'unknown'
  | 'pending'
  | 'processing'
  | 'partially_available'
  | 'available'
  | 'deleted';

export interface SeerrFields {
  seerrRequested: boolean;
  seerrRequestStatus: SeerrRequestStatus;
  seerrRequestedSeasons: number[];
  seerrPendingSeasonCount: number;
  seerrApprovedSeasonCount: number;
  seerrMediaStatus?: SeerrMediaStatus;
  seerr4kRequested: boolean;
  seerr4kRequestStatus: SeerrRequestStatus;
  seerr4kRequestedSeasons: number[];
  seerr4kPendingSeasonCount: number;
  seerr4kApprovedSeasonCount: number;
  seerr4kMediaStatus?: SeerrMediaStatus;
}

export type SeerrListResult =
  | { status: 'ok'; requests: OverseerrMediaRequest[] }
  | { status: 'unavailable' }
  | { status: 'unreachable'; hint?: string };

export type SeerrRequestIndex = Map<string, OverseerrMediaRequest[]>;

export type SeerrJobResult =
  | { status: 'ok'; index: SeerrRequestIndex }
  | { status: 'unavailable' }
  | { status: 'unreachable'; hint?: string };

export type SeerrFetch = (libraryId: string) => Promise<SeerrJobResult>;

export const SEERR_OUTAGE_SKIP_MESSAGE =
  'Seerr could not be reached; artwork was left unchanged';

const PAGE_SIZE = 1000;
const MAX_PAGES_CEILING = 1000;
const CACHE_TTL_MS = 10 * 60 * 1000;

export function readsSeerrFields(fields: ReadonlySet<string>): boolean {
  for (const field of fields) {
    if (field.startsWith('seerr')) return true;
  }
  return false;
}

const HINT_BY_STATUS: Partial<Record<number, string>> = {
  401: 'check the Seerr API key',
  403: 'check the Seerr API key',
  404: 'probably a wrong URL base',
};

type SeerrClient = Pick<OverseerrAPI, 'getRequests'>;

const CHANGED = Symbol('changed');

async function readOnce(
  client: SeerrClient
): Promise<SeerrListResult | typeof CHANGED> {
  const byId = new Map<number, OverseerrMediaRequest>();
  let skip = 0;
  let firstTotal: number | undefined;
  let maxPages = MAX_PAGES_CEILING;
  let smallestPage = Infinity;

  for (let page = 0; page < maxPages; page++) {
    const response: unknown = await client.getRequests({
      take: PAGE_SIZE,
      skip,
      filter: 'all',
    });

    if (typeof response === 'string') {
      logger.error('Seerr sent a web page instead of requests', {
        label: 'SeerrRequests',
      });
      return { status: 'unreachable', hint: 'probably a wrong URL base' };
    }

    const body = response as {
      results?: unknown;
      pageInfo?: { results?: unknown };
    } | null;
    const reported = body?.pageInfo?.results;
    if (
      !body ||
      typeof body !== 'object' ||
      !Array.isArray(body.results) ||
      typeof reported !== 'number'
    ) {
      logger.error('Seerr sent something other than a request list', {
        label: 'SeerrRequests',
      });
      return { status: 'unreachable' };
    }

    if (firstTotal === undefined) {
      firstTotal = reported;
    } else if (reported !== firstTotal) {
      return CHANGED;
    }

    const rows = body.results as OverseerrMediaRequest[];
    if (rows.length > 0) smallestPage = Math.min(smallestPage, rows.length);
    maxPages = Math.min(
      MAX_PAGES_CEILING,
      Math.ceil(reported / Math.max(1, smallestPage)) + 2
    );
    for (const row of rows) {
      if (row && typeof row.id === 'number') byId.set(row.id, row);
    }

    if (byId.size >= reported) {
      return { status: 'ok', requests: [...byId.values()] };
    }
    if (rows.length === 0) break;
    skip += rows.length;
  }

  logger.error('Seerr request list ended before its reported total', {
    label: 'SeerrRequests',
    collected: byId.size,
    reported: firstTotal,
  });
  return { status: 'unreachable', hint: 'the request list was incomplete' };
}

/**
 * Pages the whole request list; anything short of a complete, well-formed list is
 * `unreachable`. A total that moves between pages restarts the read once.
 */
export async function fetchAllSeerrRequests(
  client: SeerrClient
): Promise<SeerrListResult> {
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const outcome = await readOnce(client);
      if (outcome !== CHANGED) return outcome;
    }
    logger.error('Seerr request list kept changing while it was read', {
      label: 'SeerrRequests',
    });
    return {
      status: 'unreachable',
      hint: 'the request list changed while it was read',
    };
  } catch (error) {
    const httpStatus = (error as { response?: { status?: number } }).response
      ?.status;
    logger.error('Failed to fetch Seerr requests', {
      label: 'SeerrRequests',
      error: error instanceof Error ? error.message : String(error),
      httpStatus,
    });
    return { status: 'unreachable', hint: HINT_BY_STATUS[httpStatus ?? 0] };
  }
}

const withoutTmdbId = (requests: readonly OverseerrMediaRequest[]) =>
  requests.filter((request) => typeof request.media?.tmdbId !== 'number');

interface CacheEntry {
  key: string;
  expiresAt: number;
  promise: Promise<SeerrListResult>;
}

let cache: CacheEntry | undefined;

export function clearSeerrRequestCache(): void {
  cache = undefined;
}

/** Shared by the overlay job and the collection sync; `refresh` skips the read but still fills the cache. */
export function getSeerrRequests(
  options: { refresh?: boolean } = {}
): Promise<SeerrListResult> {
  const settings = getSettings().overseerr;
  if (!settings?.hostname || !settings?.apiKey) {
    return Promise.resolve({ status: 'unavailable' });
  }

  const key = JSON.stringify(settings);
  if (
    !options.refresh &&
    cache &&
    cache.key === key &&
    Date.now() < cache.expiresAt
  ) {
    return cache.promise;
  }

  const entry: CacheEntry = {
    key,
    expiresAt: Date.now() + CACHE_TTL_MS,
    promise: Promise.resolve({ status: 'unavailable' }),
  };
  entry.promise = fetchAllSeerrRequests(new OverseerrAPI(settings)).then(
    (result) => {
      const usable =
        result.status === 'ok' && withoutTmdbId(result.requests).length === 0;
      if (!usable && cache === entry) cache = undefined;
      return result;
    }
  );
  cache = entry;
  return entry.promise;
}

export function indexSeerrRequests(
  requests: readonly OverseerrMediaRequest[]
): SeerrRequestIndex {
  const index: SeerrRequestIndex = new Map();
  for (const request of requests) {
    const tmdbId = request.media?.tmdbId;
    if (typeof tmdbId !== 'number') continue;
    if (request.type !== 'movie' && request.type !== 'tv') continue;
    const key = `${request.type}:${tmdbId}`;
    const existing = index.get(key);
    if (existing) existing.push(request);
    else index.set(key, [request]);
  }
  return index;
}

/** The index overlays read. A request without a TMDB ID can't be tied to a title, so the whole list counts as unreachable. */
export function overlaySeerrIndex(listed: SeerrListResult): SeerrJobResult {
  if (listed.status !== 'ok') return listed;
  const unmatched = withoutTmdbId(listed.requests);
  if (unmatched.length === 0) {
    return { status: 'ok', index: indexSeerrRequests(listed.requests) };
  }
  logger.error('Seerr sent requests without a TMDB ID', {
    label: 'SeerrRequests',
    count: unmatched.length,
    requestIds: unmatched.slice(0, 10).map((request) => request.id),
  });
  return {
    status: 'unreachable',
    hint: 'some requests came back without a TMDB ID',
  };
}

export function seerrIndexKey(
  mediaType: 'movie' | 'tv' | 'show',
  tmdbId: number
): string {
  return `${mediaType === 'movie' ? 'movie' : 'tv'}:${tmdbId}`;
}

const REQUEST_STATUS_BY_CODE: Record<number, SeerrRequestStatus> = {
  1: 'pending',
  2: 'approved',
  3: 'declined',
  4: 'failed',
  5: 'completed',
};

// The request list leaves out Seerr's BLOCKLISTED (6) and Overseerr's 6 is DELETED, so 6 and 7 both mean deleted here
const MEDIA_STATUS_BY_CODE: Record<number, SeerrMediaStatus> = {
  1: 'unknown',
  2: 'pending',
  3: 'processing',
  4: 'partially_available',
  5: 'available',
  6: 'deleted',
  7: 'deleted',
};

// Overseerr leaves season rows alone when a request is declined, and FAILED lives on the request only
function seasonStatus(
  request: OverseerrMediaRequest,
  rowCode: number
): SeerrRequestStatus | undefined {
  if (rowCode === 5) return 'completed';
  if (request.status === 3 || request.status === 4 || request.status === 5) {
    return REQUEST_STATUS_BY_CODE[request.status];
  }
  return REQUEST_STATUS_BY_CODE[rowCode];
}

const PRECEDENCE: SeerrRequestStatus[] = [
  'pending',
  'approved',
  'failed',
  'completed',
  'declined',
];

function combine(statuses: Iterable<SeerrRequestStatus>): SeerrRequestStatus {
  const seen = new Set(statuses);
  return PRECEDENCE.find((status) => seen.has(status)) ?? 'none';
}

interface Variant {
  requested: boolean;
  status: SeerrRequestStatus;
  seasons: number[];
  pending: number;
  approved: number;
}

const NO_REQUEST: Variant = {
  requested: false,
  status: 'none',
  seasons: [],
  pending: 0,
  approved: 0,
};

function mediaStatusOf(code: unknown): SeerrMediaStatus | undefined {
  return typeof code === 'number'
    ? MEDIA_STATUS_BY_CODE[code] ?? 'unknown'
    : undefined;
}

function deriveVariant(
  requests: readonly OverseerrMediaRequest[],
  is4k: boolean,
  mediaType: 'movie' | 'tv',
  seasonNumber: number | undefined
): Variant {
  const statuses: SeerrRequestStatus[] = [];
  const bySeason = new Map<number, SeerrRequestStatus[]>();

  for (const request of requests) {
    if (!!request.is4k !== is4k) continue;
    const own = REQUEST_STATUS_BY_CODE[request.status];
    const seasons = mediaType === 'tv' ? request.seasons ?? [] : [];

    if (seasons.length === 0) {
      if (own) {
        statuses.push(own);
      }
      continue;
    }

    for (const season of seasons) {
      if (seasonNumber !== undefined && season.seasonNumber !== seasonNumber) {
        continue;
      }
      const status = seasonStatus(request, season.status);
      if (!status) continue;
      const list = bySeason.get(season.seasonNumber) ?? [];
      list.push(status);
      bySeason.set(season.seasonNumber, list);
    }
  }

  const perSeason = new Map(
    [...bySeason].map(([season, list]) => [season, combine(list)] as const)
  );
  const combined = combine([...statuses, ...perSeason.values()]);
  if (combined === 'none') return NO_REQUEST;

  const seasons = [...perSeason]
    .filter(([, status]) => status !== 'declined')
    .map(([season]) => season)
    .sort((a, b) => a - b);
  const count = (wanted: SeerrRequestStatus) =>
    [...perSeason.values()].filter((status) => status === wanted).length;

  return {
    requested: true,
    status: combined,
    seasons,
    pending: count('pending'),
    approved: count('approved'),
  };
}

/**
 * Season and episode artwork passes `seasonNumber`; a show poster leaves it out
 * and takes every season.
 */
export function seerrFieldsFor(
  requests: readonly OverseerrMediaRequest[] | undefined,
  target: { mediaType: 'movie' | 'tv'; seasonNumber?: number }
): SeerrFields {
  const list = requests ?? [];
  const normal = list.length
    ? deriveVariant(list, false, target.mediaType, target.seasonNumber)
    : NO_REQUEST;
  const fourK = list.length
    ? deriveVariant(list, true, target.mediaType, target.seasonNumber)
    : NO_REQUEST;

  const covering =
    target.seasonNumber === undefined
      ? list
      : list.filter(
          (r) =>
            !r.seasons?.length ||
            r.seasons.some((x) => x.seasonNumber === target.seasonNumber)
        );
  const mediaStatus = mediaStatusOf(
    covering.find((r) => typeof r.media?.status === 'number')?.media.status
  );
  const mediaStatus4k = mediaStatusOf(
    covering.find((r) => typeof r.media?.status4k === 'number')?.media.status4k
  );

  return {
    seerrRequested: normal.requested,
    seerrRequestStatus: normal.status,
    seerrRequestedSeasons: normal.seasons,
    seerrPendingSeasonCount: normal.pending,
    seerrApprovedSeasonCount: normal.approved,
    ...(mediaStatus ? { seerrMediaStatus: mediaStatus } : {}),
    seerr4kRequested: fourK.requested,
    seerr4kRequestStatus: fourK.status,
    seerr4kRequestedSeasons: fourK.seasons,
    seerr4kPendingSeasonCount: fourK.pending,
    seerr4kApprovedSeasonCount: fourK.approved,
    ...(mediaStatus4k ? { seerr4kMediaStatus: mediaStatus4k } : {}),
  };
}

/** The fields for one item given a job's index; a poster with no TMDB id cannot be matched, so it gets none. */
export function seerrFieldsForItem(
  index: SeerrRequestIndex,
  tmdbId: number | undefined,
  target: { mediaType: 'movie' | 'tv'; seasonNumber?: number }
): SeerrFields | undefined {
  if (tmdbId === undefined) return undefined;
  return seerrFieldsFor(
    index.get(seerrIndexKey(target.mediaType, tmdbId)),
    target
  );
}
