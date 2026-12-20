import { describe, expect, it } from 'vitest';
import { buildEpisodeAggregationContext } from './episodeAggregationContext';
import { EpisodeMediaAggregator } from './EpisodeMediaAggregator';
import type { EpisodeMediaInfo } from './episodeMediaTypes';

let nextKey = 0;
function episodes(
  seasonNumber: number,
  resolution: string,
  count: number,
  showRatingKey = 'show-1'
): EpisodeMediaInfo[] {
  return Array.from({ length: count }, (_, i) => ({
    ratingKey: `ep-${nextKey++}`,
    showRatingKey,
    seasonRatingKey: `${showRatingKey}-s${seasonNumber}`,
    seasonNumber,
    episodeNumber: i + 1,
    resolution,
    hdr: false,
    dolbyVision: false,
    hdr10Plus: false,
    videoCodec: 'h264',
    audioCodec: 'aac',
    audioChannels: 2,
    bitDepth: 8,
    mediaHash: 'h',
    hasStreamDetail: true,
    versionCount: 1,
    addedAt: 1000 + nextKey,
  }));
}

// Season 1 all HD, season 2 mostly HD with one SD, season 3 all SD.
const library = [
  ...episodes(1, '1080', 12),
  ...episodes(2, '1080', 12),
  ...episodes(2, 'sd', 1),
  ...episodes(3, '480', 3),
];
const map = new EpisodeMediaAggregator().aggregateByShowAndSeason(
  library,
  true
);

describe('show quality rollup scoped to Sonarr-monitored seasons', () => {
  it('holds no episode list when the option is off', () => {
    const off = new EpisodeMediaAggregator().aggregateByShowAndSeason(library);
    expect(off.get('show-1')?.showEpisodes).toBeUndefined();
    const ctx = buildEpisodeAggregationContext('show', 'show-1', {}, off, [1]);
    expect(ctx.episodeCount).toBe(28);
  });

  it('counts every season when no monitored list is given', () => {
    const ctx = buildEpisodeAggregationContext('show', 'show-1', {}, map);
    expect(ctx.episodeCount).toBe(28);
    expect(ctx.episodeHdCount).toBe(24);
    expect(ctx.episodeSdCount).toBe(4);
  });

  it('leaves out an unmonitored season', () => {
    const ctx = buildEpisodeAggregationContext(
      'show',
      'show-1',
      {},
      map,
      [1, 2]
    );
    expect(ctx.episodeCount).toBe(25);
    expect(ctx.episodeHdCount).toBe(24);
    expect(ctx.episodeSdCount).toBe(1);
    expect(ctx.episodeHdPercent).toBe(96);
    expect(ctx.resolution).toBe('1080');
  });

  it('turns a mixed show into an all-HD one when only the HD season is monitored', () => {
    const ctx = buildEpisodeAggregationContext('show', 'show-1', {}, map, [1]);
    expect(ctx.episodeCount).toBe(12);
    expect(ctx.episodeHdCount).toBe(12);
    expect(ctx.episodeSdCount).toBe(0);
    expect(ctx.episodeMultiVersionCount).toBe(0);
  });

  it('keeps the whole series when no season is monitored', () => {
    const ctx = buildEpisodeAggregationContext('show', 'show-1', {}, map, []);
    expect(ctx.episodeCount).toBe(28);
  });

  it('keeps the whole series when monitored seasons match no Plex season', () => {
    const ctx = buildEpisodeAggregationContext('show', 'show-1', {}, map, [9]);
    expect(ctx.episodeCount).toBe(28);
  });

  it('keeps the newest episode date from the whole series', () => {
    const whole = buildEpisodeAggregationContext('show', 'show-1', {}, map);
    const scoped = buildEpisodeAggregationContext('show', 'show-1', {}, map, [
      1,
    ]);
    expect(scoped.daysSinceLastEpisodeAdded).toBe(
      whole.daysSinceLastEpisodeAdded
    );
    expect(scoped.lastEpisodeAddedDate).toEqual(whole.lastEpisodeAddedDate);
  });

  it('never scopes a season poster', () => {
    const ctx = buildEpisodeAggregationContext('season', 'show-1-s3', {}, map, [
      1,
    ]);
    expect(ctx.episodeCount).toBe(3);
    expect(ctx.episodeSdCount).toBe(3);
  });

  it('leaves a specials-only show alone', () => {
    const specials = new EpisodeMediaAggregator().aggregateByShow(
      episodes(0, '1080', 2, 'show-2'),
      true
    );
    const ctx = buildEpisodeAggregationContext('show', 'show-2', {}, specials, [
      1,
    ]);
    expect(ctx.episodeCount).toBe(2);
  });
});
