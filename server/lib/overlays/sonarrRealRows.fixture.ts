import type { SonarrEpisodeRow } from './sonarrEpisodeSummary';

type Tuple = [number, number, string | null, string | null, boolean, boolean];

const expand = (tuples: Tuple[]): SonarrEpisodeRow[] =>
  tuples.map(
    ([
      seasonNumber,
      episodeNumber,
      airDateUtc,
      finaleType,
      hasFile,
      monitored,
    ]) => ({
      seasonNumber,
      episodeNumber,
      airDateUtc: airDateUtc ?? undefined,
      finaleType,
      hasFile,
      monitored,
    })
  );

// Rows from a live Sonarr 5 episode list, captured 19/12/2026 07:15 UTC.
export const outlanderBomb = expand([
  [1, 1, '2025-08-09T00:00:00Z', null, true, true],
  [1, 2, '2025-08-09T01:02:00Z', null, true, true],
  [1, 3, '2025-08-16T00:00:00Z', null, true, true],
  [1, 4, '2025-08-23T00:00:00Z', null, true, true],
  [1, 5, '2025-08-30T00:00:00Z', null, true, true],
  [1, 6, '2025-09-06T00:00:00Z', null, true, true],
  [1, 7, '2025-09-13T00:00:00Z', null, true, true],
  [1, 8, '2025-09-20T00:00:00Z', null, true, true],
  [1, 9, '2025-09-27T00:00:00Z', null, true, true],
  [1, 10, '2025-10-11T00:00:00Z', 'season', true, true],
  [2, 1, '2026-09-19T00:00:00Z', null, true, true],
  [2, 2, '2026-09-26T00:00:00Z', null, true, true],
  [2, 3, '2026-10-03T00:00:00Z', null, true, true],
  [2, 4, '2026-10-10T00:00:00Z', null, true, true],
  [2, 5, '2026-10-17T00:00:00Z', null, true, true],
  [2, 6, '2026-10-24T00:00:00Z', null, true, true],
  [2, 7, '2026-10-31T00:00:00Z', null, true, true],
  [2, 8, '2026-11-07T01:00:00Z', null, true, true],
  [2, 9, '2026-11-21T01:00:00Z', null, true, true],
  [2, 10, '2026-11-28T01:00:00Z', 'season', true, true],
]);

export const dexterResurrection = expand([
  [2, 1, '2026-11-02T01:00:00Z', null, true, true],
  [2, 2, '2026-11-09T01:00:00Z', null, true, true],
  [2, 3, '2026-11-16T01:00:00Z', null, true, true],
  [2, 4, '2026-11-23T01:00:00Z', null, true, true],
  [2, 5, '2026-11-30T01:00:00Z', null, true, true],
  [2, 6, '2026-12-07T01:00:00Z', null, true, true],
  [2, 7, '2026-12-14T01:00:00Z', null, true, true],
  [2, 8, '2026-12-21T01:00:00Z', null, true, true],
  [2, 9, '2026-12-28T01:00:00Z', null, false, true],
  [2, 10, '2027-01-04T01:00:00Z', 'season', false, true],
]);

export const yellowjackets = expand([
  [4, 1, '2026-11-23T02:00:00Z', null, true, true],
  [4, 2, '2026-11-30T02:00:00Z', null, true, true],
  [4, 3, '2026-12-07T02:00:00Z', null, true, true],
  [4, 4, '2026-12-14T02:00:00Z', null, true, true],
  [4, 5, '2026-12-21T02:00:00Z', null, true, true],
  [4, 6, '2026-12-28T02:00:00Z', null, false, true],
  [4, 7, '2027-01-04T02:00:00Z', null, false, true],
  [4, 8, '2027-01-11T02:00:00Z', null, false, true],
  [4, 9, '2027-01-18T02:00:00Z', null, false, true],
  [4, 10, '2027-01-25T02:00:00Z', 'series', false, true],
]);

export const abbott = expand([
  [6, 1, '2026-10-08T00:30:00Z', null, true, true],
  [6, 2, '2026-10-15T00:30:00Z', null, true, true],
  [6, 3, '2026-10-22T00:30:00Z', null, true, true],
  [6, 4, '2026-10-29T00:30:00Z', null, true, true],
  [6, 5, '2026-11-05T01:30:00Z', null, true, true],
  [6, 6, '2026-11-12T01:30:00Z', null, true, true],
  [6, 7, '2026-12-03T01:30:00Z', null, true, true],
  [6, 8, '2026-12-10T01:30:00Z', 'midseason', true, true],
  [6, 9, '2027-01-14T01:30:00Z', null, false, true],
  [6, 10, '2027-01-21T01:30:00Z', null, false, true],
  [6, 11, '2027-01-28T01:30:00Z', null, false, true],
  [6, 12, '2027-02-04T01:30:00Z', null, false, true],
]);

export const alwaysSunny = expand([
  [17, 1, '2025-07-10T02:00:00Z', null, true, true],
  [17, 2, '2025-07-10T02:25:00Z', null, true, true],
  [17, 3, '2025-07-17T02:00:00Z', null, true, true],
  [17, 4, '2025-07-24T02:00:00Z', null, true, true],
  [17, 5, '2025-07-31T02:00:00Z', null, true, true],
  [17, 6, '2025-08-07T02:00:00Z', null, true, true],
  [17, 7, '2025-08-14T02:00:00Z', null, true, true],
  [17, 8, '2025-08-21T02:00:00Z', 'season', true, true],
  [18, 1, '2026-08-18T02:00:00Z', null, true, true],
  [18, 2, '2026-08-18T02:25:00Z', null, true, true],
  [18, 3, '2026-08-25T02:00:00Z', null, true, true],
  [18, 4, '2026-09-01T02:00:00Z', null, true, true],
  [18, 5, '2026-09-08T02:00:00Z', null, true, true],
  [18, 6, '2026-09-15T02:00:00Z', null, true, true],
  [18, 7, '2026-09-22T02:00:00Z', null, true, true],
  [18, 8, '2026-09-29T02:00:00Z', null, true, true],
  [18, 9, '2026-10-06T02:00:00Z', null, true, true],
  [18, 10, '2026-10-13T02:00:00Z', null, true, true],
]);

export const americanDad = expand([
  [3, 10, '2007-01-08T03:00:00Z', null, false, false],
  [3, 11, '2007-01-29T03:00:00Z', null, false, false],
  [3, 12, '2007-02-12T03:00:00Z', null, false, false],
  [3, 13, '2007-02-19T03:00:00Z', null, false, false],
  [3, 14, '2007-03-26T02:00:00Z', null, false, false],
  [3, 15, '2007-04-02T02:00:00Z', null, false, false],
  [3, 16, '2007-04-30T02:00:00Z', null, false, false],
  [3, 17, '2007-05-07T02:00:00Z', null, false, false],
  [3, 18, '2007-05-14T02:00:00Z', null, false, false],
  [3, 19, '2007-05-21T02:00:00Z', 'season', true, true],
  [3, 1, '2006-09-11T02:00:00Z', null, false, false],
  [3, 2, '2006-09-18T02:00:00Z', null, false, false],
  [3, 3, '2006-09-25T02:00:00Z', null, false, false],
  [3, 4, '2006-11-06T03:00:00Z', null, false, false],
  [3, 5, '2006-11-13T03:00:00Z', null, false, false],
  [3, 6, '2006-11-20T03:00:00Z', null, false, false],
  [3, 7, '2006-11-27T03:00:00Z', null, false, false],
  [3, 8, '2006-12-11T03:00:00Z', null, false, false],
  [3, 9, '2006-12-18T03:00:00Z', 'season', false, false],
]);

export const officeUs = expand([
  [9, 1, '2012-09-20T04:00:00Z', null, false, false],
  [9, 2, '2012-09-27T04:00:00Z', null, false, false],
  [9, 3, '2012-10-04T04:00:00Z', null, false, false],
  [9, 4, '2012-10-18T04:00:00Z', null, false, false],
  [9, 5, '2012-10-25T04:00:00Z', null, false, false],
  [9, 6, '2012-11-08T05:00:00Z', null, false, false],
  [9, 7, '2012-11-15T05:00:00Z', null, false, false],
  [9, 8, '2012-11-29T05:00:00Z', null, false, false],
  [9, 9, '2012-12-06T05:00:00Z', null, false, false],
  [9, 10, '2013-01-10T05:00:00Z', null, false, false],
  [9, 11, '2013-01-17T05:00:00Z', null, false, false],
  [9, 12, '2013-01-24T05:00:00Z', null, false, false],
  [9, 13, '2013-01-31T05:00:00Z', null, false, false],
  [9, 14, '2013-01-31T05:24:00Z', null, false, false],
  [9, 15, '2013-02-07T05:00:00Z', null, false, false],
  [9, 16, '2013-02-14T05:00:00Z', null, false, false],
  [9, 17, '2013-03-14T04:00:00Z', null, false, false],
  [9, 18, '2013-04-04T04:00:00Z', null, false, false],
  [9, 19, '2013-04-11T04:00:00Z', null, false, false],
  [9, 20, '2013-04-25T04:00:00Z', null, false, false],
  [9, 21, '2013-05-02T04:00:00Z', null, false, false],
  [9, 22, '2013-05-09T04:00:00Z', null, false, false],
  [9, 23, '2013-05-16T04:00:00Z', 'series', false, false],
]);
