import {
  calculateDaysSince,
  toServerCalendarDate,
} from '@server/utils/dateHelpers';

export type SonarrFinaleType = 'season' | 'series' | 'midseason';

const FINALE_TYPES: readonly string[] = ['season', 'series', 'midseason'];

export interface SonarrEpisodeRow {
  seasonNumber: number;
  episodeNumber: number;
  airDateUtc?: string;
  finaleType?: string | null;
  hasFile?: boolean;
  monitored?: boolean;
}

export type SonarrEpisodeSummary = {
  episodesAiringToday?: number;
  todaySeasonNumber?: number;
  todayEpisodeNumber?: number;
  lastAiredEpisodeDate?: string;
  daysSinceLastAiredEpisode?: number;
  lastAiredSeasonNumber?: number;
  lastAiredEpisodeNumber?: number;
  lastAiredEpisodeCount?: number;
  nextEpisodeCount?: number;
  nextFinaleType?: SonarrFinaleType;
  nextFinaleDate?: string;
  daysUntilNextFinale?: number;
  nextFinaleSeasonNumber?: number;
  nextFinaleEpisodeNumber?: number;
  lastFinaleType?: SonarrFinaleType;
  lastFinaleDate?: string;
  daysSinceLastFinale?: number;
  nextEpisodeDownloaded?: boolean;
  nextSeasonDownloaded?: boolean;
  nextUndownloadedEpisodeDate?: string;
  daysUntilNextUndownloadedEpisode?: number;
  nextUndownloadedSeasonNumber?: number;
  nextUndownloadedEpisodeNumber?: number;
  episodeAirDate?: string;
  daysSinceEpisodeAired?: number;
  episodeFinaleType?: SonarrFinaleType;
  seasonReleaseStatus?: 'upcoming' | 'airing' | 'complete';
  seasonCompletedDate?: string;
  daysSinceSeasonCompleted?: number;
  releasedEpisodeCount?: number;
  localReleasedEpisodeCount?: number;
  missingReleasedEpisodeCount?: number;
  seasonLocalStatus?: 'all' | 'partial' | 'none';
  releasedSeasonCount?: number;
  completeSeasonCount?: number;
  missingReleasedSeasonCount?: number;
  partialReleasedSeasonCount?: number;
};

export interface SonarrEpisodeScope {
  seasonNumber: number;
  episodeNumber?: number;
}

export const SONARR_EPISODE_SUMMARY_FIELDS = [
  'episodesAiringToday',
  'todaySeasonNumber',
  'todayEpisodeNumber',
  'lastAiredEpisodeDate',
  'daysSinceLastAiredEpisode',
  'lastAiredSeasonNumber',
  'lastAiredEpisodeNumber',
  'lastAiredEpisodeCount',
  'nextEpisodeCount',
  'nextFinaleType',
  'nextFinaleDate',
  'daysUntilNextFinale',
  'nextFinaleSeasonNumber',
  'nextFinaleEpisodeNumber',
  'lastFinaleType',
  'lastFinaleDate',
  'daysSinceLastFinale',
  'nextEpisodeDownloaded',
  'nextSeasonDownloaded',
  'nextUndownloadedEpisodeDate',
  'daysUntilNextUndownloadedEpisode',
  'nextUndownloadedSeasonNumber',
  'nextUndownloadedEpisodeNumber',
  'episodeAirDate',
  'daysSinceEpisodeAired',
  'episodeFinaleType',
  'seasonReleaseStatus',
  'seasonCompletedDate',
  'daysSinceSeasonCompleted',
  'releasedEpisodeCount',
  'localReleasedEpisodeCount',
  'missingReleasedEpisodeCount',
  'seasonLocalStatus',
  'releasedSeasonCount',
  'completeSeasonCount',
  'missingReleasedSeasonCount',
  'partialReleasedSeasonCount',
] as const satisfies readonly (keyof SonarrEpisodeSummary)[];

interface DatedEpisode {
  season: number;
  episode: number;
  airDateUtc: string;
  instant: number;
  day: string;
  daysSince: number;
  aired: boolean;
  finaleType?: SonarrFinaleType;
  hasFile: boolean;
}

const summariseDated = (e: SonarrEpisodeRow) => {
  if (!e.airDateUtc || Number.isNaN(new Date(e.airDateUtc).getTime())) return;
  return {
    airDateUtc: e.airDateUtc,
    daysSince: calculateDaysSince(toServerCalendarDate(e.airDateUtc)),
  };
};

const byAirOrder = (a: DatedEpisode, b: DatedEpisode) =>
  a.instant - b.instant || a.season - b.season || a.episode - b.episode;

/** Show-level episode events from a tracked series' Sonarr list; specials and undated episodes ignored. */
export function summariseSonarrEpisodes(
  episodes: readonly SonarrEpisodeRow[],
  now = Date.now()
): SonarrEpisodeSummary {
  const byKey = new Map<string, DatedEpisode>();
  for (const e of episodes) {
    if (e.seasonNumber <= 0 || !e.airDateUtc) continue;
    const instant = new Date(e.airDateUtc).getTime();
    if (Number.isNaN(instant)) continue;
    const key = `${e.seasonNumber}:${e.episodeNumber}`;
    const finaleType = FINALE_TYPES.includes(e.finaleType ?? '')
      ? (e.finaleType as SonarrFinaleType)
      : undefined;
    const existing = byKey.get(key);
    if (existing) {
      existing.finaleType ??= finaleType;
      existing.hasFile ||= !!e.hasFile;
      continue;
    }
    const day = toServerCalendarDate(e.airDateUtc);
    byKey.set(key, {
      season: e.seasonNumber,
      episode: e.episodeNumber,
      airDateUtc: e.airDateUtc,
      instant,
      day,
      daysSince: calculateDaysSince(day),
      aired: instant <= now,
      finaleType,
      hasFile: !!e.hasFile,
    });
  }
  const dated = [...byKey.values()].sort(byAirOrder);

  const summary: SonarrEpisodeSummary = {};

  const today = dated.filter((e) => e.daysSince === 0);
  summary.episodesAiringToday = today.length;
  if (today[0]) {
    summary.todaySeasonNumber = today[0].season;
    summary.todayEpisodeNumber = today[0].episode;
  }

  const aired = dated.filter((e) => e.aired);
  const last = aired[aired.length - 1];
  if (last) {
    summary.lastAiredEpisodeDate = last.airDateUtc;
    summary.daysSinceLastAiredEpisode = last.daysSince;
    summary.lastAiredSeasonNumber = last.season;
    summary.lastAiredEpisodeNumber = last.episode;
    summary.lastAiredEpisodeCount = aired.filter(
      (e) => e.day === last.day
    ).length;
  }

  const next = dated.find((e) => !e.aired);
  if (next) {
    summary.nextEpisodeCount = dated.filter(
      (e) => !e.aired && e.day === next.day
    ).length;
  }

  const nextFinale = dated.find((e) => e.finaleType && e.daysSince <= 0);
  if (nextFinale) {
    summary.nextFinaleType = nextFinale.finaleType;
    summary.nextFinaleDate = nextFinale.airDateUtc;
    summary.daysUntilNextFinale = Math.abs(nextFinale.daysSince);
    summary.nextFinaleSeasonNumber = nextFinale.season;
    summary.nextFinaleEpisodeNumber = nextFinale.episode;
  }

  const lastFinale = aired.filter((e) => e.finaleType).pop();
  if (lastFinale) {
    summary.lastFinaleType = lastFinale.finaleType;
    summary.lastFinaleDate = lastFinale.airDateUtc;
    summary.daysSinceLastFinale = lastFinale.daysSince;
  }

  return summary;
}

const isFinaleFlag = (e: SonarrEpisodeRow) =>
  e.finaleType === 'season' || e.finaleType === 'series';

const airedAt = (e: SonarrEpisodeRow, now: number) => {
  const instant = e.airDateUtc ? new Date(e.airDateUtc).getTime() : NaN;
  return !Number.isNaN(instant) && instant <= now;
};

interface SeasonStats {
  total: number;
  aired: number;
  local: number;
  finaleAired: boolean;
  lastAirDateUtc?: string;
  lastInstant?: number;
}

function seasonStats(rows: readonly SonarrEpisodeRow[], now: number) {
  const stats = new Map<number, SeasonStats>();
  for (const e of rows) {
    if (e.seasonNumber <= 0) continue;
    const st = stats.get(e.seasonNumber) ?? {
      total: 0,
      aired: 0,
      local: 0,
      finaleAired: false,
    };
    st.total++;
    if (airedAt(e, now)) {
      st.aired++;
      if (e.hasFile) st.local++;
      if (isFinaleFlag(e)) st.finaleAired = true;
      const instant = new Date(e.airDateUtc as string).getTime();
      if (st.lastInstant === undefined || instant > st.lastInstant) {
        st.lastInstant = instant;
        st.lastAirDateUtc = e.airDateUtc;
      }
    }
    stats.set(e.seasonNumber, st);
  }
  const status = (n: number, st: SeasonStats) =>
    st.aired === 0
      ? 'upcoming'
      : st.aired < st.total
      ? 'airing'
      : st.finaleAired ||
        [...stats].some(([other, o]) => other > n && o.aired > 0)
      ? 'complete'
      : undefined;
  return { stats, status };
}

const localStatus = (st: SeasonStats) =>
  st.aired === 0
    ? undefined
    : st.local === st.aired
    ? 'all'
    : st.local === 0
    ? 'none'
    : 'partial';

/** Release completion and local availability of one season from the show's merged rows. */
export function summariseSeasonCompletion(
  rows: readonly SonarrEpisodeRow[],
  seasonNumber: number,
  now = Date.now()
): SonarrEpisodeSummary {
  const { stats, status } = seasonStats(rows, now);
  const st = stats.get(seasonNumber);
  if (!st) return {};
  const summary: SonarrEpisodeSummary = {
    releasedEpisodeCount: st.aired,
    localReleasedEpisodeCount: st.local,
    missingReleasedEpisodeCount: st.aired - st.local,
  };
  const releaseStatus = status(seasonNumber, st);
  if (releaseStatus) summary.seasonReleaseStatus = releaseStatus;
  if (releaseStatus === 'complete' && st.lastAirDateUtc) {
    summary.seasonCompletedDate = st.lastAirDateUtc;
    summary.daysSinceSeasonCompleted = calculateDaysSince(
      toServerCalendarDate(st.lastAirDateUtc)
    );
  }
  const local = localStatus(st);
  if (local) summary.seasonLocalStatus = local;
  return summary;
}

/** Released-but-missing rollup across a show's seasons from its merged rows. */
export function summariseShowCompletion(
  rows: readonly SonarrEpisodeRow[],
  now = Date.now()
): SonarrEpisodeSummary {
  const { stats, status } = seasonStats(rows, now);
  if (stats.size === 0) return {};
  const released = [...stats].filter(([, st]) => st.aired > 0);
  return {
    releasedSeasonCount: released.length,
    completeSeasonCount: [...stats].filter(
      ([n, st]) => status(n, st) === 'complete'
    ).length,
    missingReleasedSeasonCount: released.filter(([, st]) => st.local === 0)
      .length,
    partialReleasedSeasonCount: released.filter(
      ([, st]) => st.local > 0 && st.local < st.aired
    ).length,
    missingReleasedEpisodeCount: released.reduce(
      (sum, [, st]) => sum + st.aired - st.local,
      0
    ),
  };
}

/** One row per season/episode across instances: the first instance's row, finale type from any, hasFile if any has the file. */
export function mergeSonarrEpisodes<T extends SonarrEpisodeRow>(
  lists: readonly (readonly T[])[]
): T[] {
  const byKey = new Map<string, T>();
  for (const e of lists.flat()) {
    const key = `${e.seasonNumber}:${e.episodeNumber}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, e);
      continue;
    }
    byKey.set(key, {
      ...existing,
      finaleType: existing.finaleType ?? e.finaleType,
      hasFile: existing.hasFile || e.hasFile,
    });
  }
  return [...byKey.values()];
}

export interface NextEpisodeTargets {
  nextEpisode?: { seasonNumber: number; episodeNumber: number };
  nextSeason?: { seasonNumber: number; episodeNumber: number };
}

const episodeKey = (e: { seasonNumber: number; episodeNumber: number }) =>
  `${e.seasonNumber}:${e.episodeNumber}`;

/**
 * Summary across Sonarr instances. hasFile is true if any instance has the file;
 * the undownloaded candidate is picked per instance so a row's date and monitored
 * flag always come from the same instance.
 * The downloaded flags describe the episodes the next-episode / next-season countdowns resolved to
 * and are only set for the whole show or the season that holds them. With a scope the event fields
 * cover that season or episode only.
 */
export function summariseSonarrEpisodeLists(
  allLists: readonly (readonly SonarrEpisodeRow[])[],
  targets: NextEpisodeTargets = {},
  scope?: SonarrEpisodeScope
): SonarrEpisodeSummary {
  if (scope && scope.seasonNumber <= 0) return {};
  const inScope = (e: SonarrEpisodeRow) =>
    e.seasonNumber === scope?.seasonNumber &&
    (scope.episodeNumber === undefined ||
      e.episodeNumber === scope.episodeNumber);
  const lists = scope ? allLists.map((l) => l.filter(inScope)) : allLists;
  if (scope && lists.every((l) => l.length === 0)) return {};
  const now = Date.now();
  const summary = summariseSonarrEpisodes(lists.flat(), now);

  if (scope?.episodeNumber !== undefined) {
    const [row] = mergeSonarrEpisodes(lists);
    const dated = lists.flat().map(summariseDated).find(Boolean);
    if (dated) {
      summary.episodeAirDate = dated.airDateUtc;
      summary.daysSinceEpisodeAired = dated.daysSince;
    } else {
      delete summary.episodesAiringToday;
    }
    if (FINALE_TYPES.includes(row.finaleType ?? '')) {
      summary.episodeFinaleType = row.finaleType as SonarrFinaleType;
    }
  } else {
    const merged = mergeSonarrEpisodes(allLists);
    Object.assign(
      summary,
      scope
        ? summariseSeasonCompletion(merged, scope.seasonNumber, now)
        : summariseShowCompletion(merged, now)
    );
  }

  const filed = new Set<string>();
  const known = new Set<string>();
  for (const e of lists.flat()) {
    known.add(episodeKey(e));
    if (e.hasFile) filed.add(episodeKey(e));
  }
  const downloaded = (t: { seasonNumber: number; episodeNumber: number }) =>
    known.has(episodeKey(t)) ? filed.has(episodeKey(t)) : undefined;
  const isEpisodeCard = scope?.episodeNumber !== undefined;
  if (!isEpisodeCard && targets.nextEpisode) {
    summary.nextEpisodeDownloaded = downloaded(targets.nextEpisode);
  }
  if (!isEpisodeCard && targets.nextSeason) {
    summary.nextSeasonDownloaded = downloaded(targets.nextSeason);
  }

  let best:
    | { e: SonarrEpisodeRow; instant: number; daysSince: number }
    | undefined;
  for (const e of lists.flat()) {
    if (
      e.seasonNumber <= 0 ||
      !e.airDateUtc ||
      !e.monitored ||
      filed.has(episodeKey(e))
    ) {
      continue;
    }
    const instant = new Date(e.airDateUtc).getTime();
    if (Number.isNaN(instant)) continue;
    const daysSince = calculateDaysSince(toServerCalendarDate(e.airDateUtc));
    if (daysSince > 0) continue;
    const order = best
      ? instant - best.instant ||
        e.seasonNumber - best.e.seasonNumber ||
        e.episodeNumber - best.e.episodeNumber
      : -1;
    if (order < 0) best = { e, instant, daysSince };
  }
  if (best) {
    summary.nextUndownloadedEpisodeDate = best.e.airDateUtc;
    summary.daysUntilNextUndownloadedEpisode = Math.abs(best.daysSince);
    summary.nextUndownloadedSeasonNumber = best.e.seasonNumber;
    summary.nextUndownloadedEpisodeNumber = best.e.episodeNumber;
  }

  return summary;
}

function guidId(
  guids: readonly { id?: string }[] | undefined,
  prefix: 'tmdb' | 'tvdb'
): number | undefined {
  const match = guids
    ?.find((g) => g.id?.startsWith(`${prefix}://`))
    ?.id?.match(/\/\/(\d+)/);
  return match ? parseInt(match[1]) : undefined;
}

/** The show ids and season/episode scope for a season or episode item, read from its parent show's Guids. */
export function sonarrChildScope(
  item: { type?: string; index?: number; parentIndex?: number },
  parentGuids: readonly { id?: string }[] | undefined,
  overrides?: { seasonNumber?: number; episodeNumber?: number }
):
  | {
      tmdbId?: number;
      tvdbId?: number;
      scope: SonarrEpisodeScope;
    }
  | undefined {
  if (!parentGuids || (item.type !== 'season' && item.type !== 'episode')) {
    return undefined;
  }
  const seasonNumber =
    overrides?.seasonNumber ??
    (item.type === 'season' ? item.index : item.parentIndex);
  const episodeNumber =
    item.type === 'episode'
      ? overrides?.episodeNumber ?? item.index
      : undefined;
  if (seasonNumber === undefined || seasonNumber <= 0) return undefined;
  if (item.type === 'episode' && episodeNumber === undefined) return undefined;
  return {
    tmdbId: guidId(parentGuids, 'tmdb'),
    tvdbId: guidId(parentGuids, 'tvdb'),
    scope: { seasonNumber, episodeNumber },
  };
}
