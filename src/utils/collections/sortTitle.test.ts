import { describe, expect, it } from 'vitest';
import {
  normalizeArticleForDisplay,
  pendingCollectionName,
  plexTitleTemplate,
} from './sortTitle';

describe('normalizeArticleForDisplay', () => {
  it.each(['strip', 'moveToEnd'] as const)(
    'leaves a name that opens with a placeholder as it is (%s)',
    (mode) => {
      expect(
        normalizeArticleForDisplay('{franchiseName} Collection', mode)
      ).toBe('{franchiseName} Collection');
      expect(
        normalizeArticleForDisplay('{appTitle} requests by {nickname}', mode)
      ).toBe('{appTitle} requests by {nickname}');
    }
  );

  it('still strips punctuation and articles from a plain name', () => {
    expect(normalizeArticleForDisplay('...And Justice for All', 'strip')).toBe(
      'And Justice for All'
    );
    expect(normalizeArticleForDisplay('The Crow', 'strip')).toBe('Crow');
    expect(normalizeArticleForDisplay('The Crow', 'moveToEnd')).toBe(
      'Crow, The'
    );
  });

  it('handles a placeholder later in the name like any other name', () => {
    expect(
      normalizeArticleForDisplay('The {franchiseName} Collection', 'strip')
    ).toBe('{franchiseName} Collection');
  });
});

describe('plexTitleTemplate', () => {
  it("returns the media type's custom template", () => {
    const config = {
      name: 'Auto Decade Collections',
      template: 'custom',
      customMovieTemplate: 'Auto Collection 60s70s {value}',
      customTVTemplate: '{value} TV',
    };
    expect(plexTitleTemplate(config, 'movie')).toBe(
      'Auto Collection 60s70s {value}'
    );
    expect(plexTitleTemplate(config, 'show')).toBe('{value} TV');
  });

  it("goes by the library's type, not a stale mediaType", () => {
    const config = {
      name: 'New Years Movies',
      mediaType: 'tv',
      template: 'custom',
      customMovieTemplate: 'New Years Movies',
      customTVTemplate: 'Star Wars Day Shows',
    };
    expect(plexTitleTemplate(config, 'movie')).toBeUndefined();
  });

  it('returns a preset template', () => {
    expect(
      plexTitleTemplate({ name: 'Decades', template: '{value}' }, 'movie')
    ).toBe('{value}');
  });

  it('returns nothing when Plex just gets the name, or the title is dynamic', () => {
    expect(
      plexTitleTemplate({ name: 'Holiday Movies' }, 'movie')
    ).toBeUndefined();
    expect(
      plexTitleTemplate(
        { name: 'Holiday Movies', template: 'Holiday Movies' },
        'movie'
      )
    ).toBeUndefined();
    expect(
      plexTitleTemplate(
        { name: 'Mix', template: 'DYNAMIC_RANDOM_TITLE' },
        'movie'
      )
    ).toBeUndefined();
  });
});

describe('pendingCollectionName', () => {
  it('shows the target until a rename has failed, then the stored name', () => {
    expect(pendingCollectionName('Alien Collection', 'strip', undefined)).toBe(
      'Alien'
    );
    expect(pendingCollectionName('Alien Collection', 'strip', true)).toBe(
      'Alien Collection'
    );
  });

  it('applies the shared suffix rules', () => {
    expect(pendingCollectionName('Star Wars collection', 'strip', false)).toBe(
      'Star Wars'
    );
    expect(pendingCollectionName('Collection', 'add', false)).toBe(
      'Collection'
    );
    expect(
      pendingCollectionName('Alien Collection Collection', 'strip', false)
    ).toBe('Alien');
  });
});
