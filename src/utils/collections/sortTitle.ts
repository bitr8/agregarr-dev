/**
 * Client-side mirror of the server's sort title rules
 * (server/lib/collections/core/CollectionUtilities.ts); the patterns are shared via server/constants/sortTitle.ts.
 *
 * It lives in one module because it was previously hand-copied into each
 * component that needed it, and the copies drifted: the library list learned
 * to ignore a sort title Agregarr owns while the config form kept showing it,
 * so a demoted collection sorted under V while its Sort Title field still
 * read "ZZZ_Video Games". Anything mirroring the server belongs here, so a
 * server change has exactly one place to land on the client.
 */

import {
  LEADING_ARTICLE_PATTERN,
  LEADING_PUNCTUATION_PATTERN,
} from '@server/constants/sortTitle';

import type { CollectionSuffixMode } from '@server/constants/sortTitle';
import { applyCollectionSuffix } from '@server/constants/sortTitle';

export { applyCollectionSuffix };

/** The target name until a sync has tried the rename; the stored name once it was skipped or refused. */
export function pendingCollectionName(
  name: string,
  mode: CollectionSuffixMode | undefined,
  renameFailed: boolean | undefined
): string {
  return renameFailed ? name : applyCollectionSuffix(name, mode);
}

// Must match PROMOTED_SORT_TITLE_RANK_WIDTH in CollectionUtilities.ts. 3
// digits matches Kometa's !010_/!020_ convention; see that constant for why
// the width is an interop contract rather than cosmetics.
export const PROMOTED_SORT_TITLE_RANK_WIDTH = 3;

export type SortTitleArticleMode = 'strip' | 'moveToEnd' | 'off';

/** The name as the server's article handling files it. */
export function normalizeArticleForDisplay(
  title: string,
  mode: SortTitleArticleMode | undefined
): string {
  if (!mode || mode === 'off') return title;
  // A name that opens with a {placeholder} is still a template; its brace is
  // not punctuation to strip, so it files where 'off' does instead of under
  // the placeholder's own initial ("tagLabel} Movies" under T).
  if (/^\{\w+\}/.test(title)) return title;
  const trimmed = title.replace(LEADING_PUNCTUATION_PATTERN, '') || title;
  const match = LEADING_ARTICLE_PATTERN.exec(trimmed);
  if (!match) return trimmed;
  const [, article, rest] = match;
  return mode === 'moveToEnd' ? `${rest}, ${article}` : rest;
}

/**
 * True where the value in Plex is one Agregarr wrote (and may therefore
 * replace), false where a human typed it in Plex and it has to be left
 * alone.
 *
 * everManaged (everLibraryPromoted) covers the case the other checks cannot
 * see: a value written through a Sort Title override that has since been
 * cleared. Nothing records what that override produced, so "ZZZ_Video Games"
 * is indistinguishable from a human's edit without it.
 */
export function agregarrOwnsSortTitle(
  titleSort: string | undefined,
  name: string,
  everManaged: boolean | undefined
): boolean {
  const current = titleSort?.trim();
  if (!current) return true;
  if (current === name.trim()) return true;
  if (everManaged === true) return true;
  return (['strip', 'moveToEnd'] as const).some(
    (m) => current === normalizeArticleForDisplay(name, m)
  );
}

/**
 * Mirrors buildPromotedSortTitle in CollectionUtilities.ts, clamp included -
 * padStart does not truncate, so an unclamped 1000 renders "!1000_" and
 * string-compares before "!999_".
 */
export function buildPromotedSortTitle(
  name: string,
  sortOrderLibrary: number
): string {
  const maxRank = Math.pow(10, PROMOTED_SORT_TITLE_RANK_WIDTH) - 1;
  const clamped = Math.min(Math.max(0, sortOrderLibrary), maxRank);
  const rank = String(clamped).padStart(PROMOTED_SORT_TITLE_RANK_WIDTH, '0');
  return `!${rank}_${name}`;
}

/** The title template Plex gets in this library, as BaseCollectionSync picks it; undefined when it's just the name. */
export function plexTitleTemplate(
  config: {
    name?: string;
    template?: string;
    customMovieTemplate?: string;
    customTVTemplate?: string;
  },
  libraryType: 'movie' | 'show'
): string | undefined {
  // By the library's type, not config.mediaType, which can be stale.
  const template =
    config.template === 'custom'
      ? libraryType === 'movie'
        ? config.customMovieTemplate
        : config.customTVTemplate
      : config.template;
  if (!template || template === config.name) return undefined;
  return template.startsWith('DYNAMIC_') ? undefined : template;
}
