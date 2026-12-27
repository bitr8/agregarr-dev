import Button from '@app/components/Common/Button';
import type { FranchiseOverrides } from '@app/types/collections';
import {
  addIncludedMovies,
  countFranchiseChanges,
  parseMovieIds,
  removeIncludedMovie,
  setMovieExcluded,
} from '@app/utils/collections/franchiseOverrides';
import { ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import axios from 'axios';
import type React from 'react';
import { useMemo, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages({
  franchiseMoviesTitle: 'Franchise movies',
  franchiseMoviesHelp:
    'Untick a movie to keep it out of its franchise collection, or add one TMDB leaves out. Changes apply on the next sync.',
  franchiseMoviesNotSynced: 'Sync this collection to list its franchises here.',
  franchiseMoviesLoading: 'Loading franchises…',
  franchiseMoviesSearch: 'Search franchises…',
  franchiseMoviesSummary:
    '{collections, plural, one {# collection} other {# collections}}, {count, plural, one {# franchise} other {# franchises}} found, last synced {date}',
  franchiseMoviesShowAll:
    'Show franchises without a collection ({count, number})',
  franchiseMoviesNoMatches: 'No franchises match.',
  franchiseMoviesHiddenMatches:
    '{count, plural, one {# more match has} other {# more matches have}} no collection. Show {count, plural, one {it} other {them}}',
  franchiseMoviesNoneBuilt:
    'No franchise has a collection yet. Search, or show the ones without a collection, to add movies.',
  franchiseMoviesNoCollection: 'no collection',
  franchiseMoviesChanges: '{count, plural, one {# change} other {# changes}}',
  franchiseMoviesUnknownFranchise: 'TMDB collection {id}',
  franchiseMoviesNotInLastSync: 'not in the last sync',
  franchiseMoviesInLibrary: 'in library',
  franchiseMoviesMissing: 'missing',
  franchiseMoviesAdded: 'added',
  franchiseMoviesRemove: 'Remove',
  franchiseMoviesAddLabel: 'Add movies',
  franchiseMoviesAddPlaceholder: 'TMDB or IMDb id or link, comma-separated',
  franchiseMoviesAdd: 'Add',
  franchiseMoviesAdding: 'Checking…',
  franchiseMoviesUnreadable: 'Not a TMDB or IMDb movie id or link: {items}',
  franchiseMoviesNotFound: 'No TMDB movie found for {ids}',
});

interface SnapshotMovie {
  id: number;
  title: string;
  year?: number;
  owned: boolean;
}

interface SnapshotFranchise {
  id: number;
  name: string;
  hasCollection: boolean;
  movies: SnapshotMovie[];
}

interface FranchiseList {
  syncedAt?: string;
  franchises: SnapshotFranchise[];
}

interface FranchiseOverridesSectionProps {
  configId?: string;
  overrides?: FranchiseOverrides | null;
  onChange: (overrides: FranchiseOverrides | null) => void;
}

const tmdbMovieUrl = (id: number) => `https://www.themoviedb.org/movie/${id}`;

// Title and year for an id the last sync didn't describe (added by hand)
const MovieTitle = ({ id }: { id: number }) => {
  const { data } = useSWR<{ title?: string; release_date?: string }>(
    `/api/v1/movie/${id}`
  );
  if (!data?.title) return <span className="text-gray-400">TMDB {id}</span>;
  const year = data.release_date?.slice(0, 4);
  return (
    <span>
      {data.title}
      {year ? ` (${year})` : ''}
    </span>
  );
};

const MovieRow = ({
  id,
  checked,
  onToggle,
  children,
  note,
  action,
}: {
  id: number;
  checked?: boolean;
  onToggle?: (checked: boolean) => void;
  children: React.ReactNode;
  note?: string;
  action?: React.ReactNode;
}) => (
  <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-sm">
    {onToggle ? (
      <input
        type="checkbox"
        className="form-checkbox"
        checked={checked}
        onChange={(e) => onToggle(e.target.checked)}
        aria-label={`TMDB ${id}`}
      />
    ) : (
      <span className="w-4" />
    )}
    <span className={checked === false ? 'text-gray-500 line-through' : ''}>
      {children}
    </span>
    <a
      href={tmdbMovieUrl(id)}
      target="_blank"
      rel="noreferrer"
      className="font-mono text-xs text-gray-400 hover:text-orange-400"
    >
      {id}
    </a>
    {note && <span className="text-xs text-gray-500">{note}</span>}
    {action}
  </li>
);

const FranchiseMovies = ({
  franchise,
  overrides,
  onChange,
}: {
  franchise: SnapshotFranchise;
  overrides?: FranchiseOverrides | null;
  onChange: (overrides: FranchiseOverrides | null) => void;
}) => {
  const intl = useIntl();
  const [text, setText] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();

  const entry = overrides?.[String(franchise.id)];
  const excluded = new Set(entry?.exclude ?? []);
  const tmdbIds = new Set(franchise.movies.map((movie) => movie.id));
  const added = (entry?.include ?? []).filter((id) => !tmdbIds.has(id));
  // Excluded ids TMDB no longer lists stay visible so they can be ticked back
  const excludedElsewhere = (entry?.exclude ?? []).filter(
    (id) => !tmdbIds.has(id)
  );

  // null tells the server to clear the field once nothing is left
  const commit = (next: FranchiseOverrides | undefined) =>
    onChange(next ?? null);

  const addMovies = async () => {
    const { ids, imdbIds, invalid } = parseMovieIds(text);
    const problems: string[] = [];
    if (invalid.length > 0) {
      problems.push(
        intl.formatMessage(messages.franchiseMoviesUnreadable, {
          items: invalid.join(', '),
        })
      );
    }
    setChecking(true);
    // IMDb ids come back as their TMDB movie; TMDB ids are checked to exist
    const [tmdbResults, imdbResults] = await Promise.all([
      Promise.all(
        ids.map((id) =>
          axios
            .get(`/api/v1/movie/${id}`)
            .then(() => id)
            .catch(() => undefined)
        )
      ),
      Promise.all(
        imdbIds.map((imdbId) =>
          axios
            .get<{ id: number }>(`/api/v1/movie/imdb/${imdbId}`)
            .then((response) => response.data.id)
            .catch(() => undefined)
        )
      ),
    ]);
    setChecking(false);
    const found = [...tmdbResults, ...imdbResults].filter(
      (id, index, all): id is number =>
        id !== undefined && all.indexOf(id) === index
    );
    const notFound = [
      ...ids.filter((id, index) => tmdbResults[index] === undefined),
      ...imdbIds.filter((id, index) => imdbResults[index] === undefined),
    ];
    if (notFound.length > 0) {
      problems.push(
        intl.formatMessage(messages.franchiseMoviesNotFound, {
          ids: notFound.join(', '),
        })
      );
    }
    // A TMDB member only needs ticking back; anything else is an added movie
    let next = overrides ?? undefined;
    for (const id of found.filter((id) => tmdbIds.has(id))) {
      next = setMovieExcluded(next, franchise.id, id, false);
    }
    const toAdd = found.filter((id) => !tmdbIds.has(id));
    if (toAdd.length > 0) next = addIncludedMovies(next, franchise.id, toAdd);
    if (found.length > 0) commit(next);
    setError(problems.length > 0 ? problems.join(' ') : undefined);
    // Leave only what couldn't be added, to fix and retry
    setText([...invalid, ...notFound].join(', '));
  };

  return (
    <div className="border-t border-stone-600 px-3 pb-3 pt-2">
      <ul>
        {franchise.movies.map((movie) => (
          <MovieRow
            key={movie.id}
            id={movie.id}
            checked={!excluded.has(movie.id)}
            onToggle={(checked) =>
              commit(
                setMovieExcluded(overrides, franchise.id, movie.id, !checked)
              )
            }
            note={intl.formatMessage(
              movie.owned
                ? messages.franchiseMoviesInLibrary
                : messages.franchiseMoviesMissing
            )}
          >
            {movie.title}
            {movie.year ? ` (${movie.year})` : ''}
          </MovieRow>
        ))}
        {excludedElsewhere.map((id) => (
          <MovieRow
            key={`x-${id}`}
            id={id}
            checked={false}
            onToggle={() =>
              commit(setMovieExcluded(overrides, franchise.id, id, false))
            }
          >
            <MovieTitle id={id} />
          </MovieRow>
        ))}
        {added.map((id) => (
          <MovieRow
            key={`a-${id}`}
            id={id}
            note={intl.formatMessage(messages.franchiseMoviesAdded)}
            action={
              <button
                type="button"
                className="text-xs text-red-400 hover:text-red-300"
                onClick={() =>
                  commit(removeIncludedMovie(overrides, franchise.id, id))
                }
              >
                {intl.formatMessage(messages.franchiseMoviesRemove)}
              </button>
            }
          >
            <MovieTitle id={id} />
          </MovieRow>
        ))}
      </ul>
      <label
        htmlFor={`franchise-add-${franchise.id}`}
        className="mt-2 block text-xs text-gray-400"
      >
        {intl.formatMessage(messages.franchiseMoviesAddLabel)}
      </label>
      <div className="mt-1 flex gap-2">
        <input
          id={`franchise-add-${franchise.id}`}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter adds here instead of submitting the whole form
            if (e.key === 'Enter') {
              e.preventDefault();
              if (text.trim()) void addMovies();
            }
          }}
          placeholder={intl.formatMessage(
            messages.franchiseMoviesAddPlaceholder
          )}
          className="min-w-0 flex-1 rounded-md border border-stone-500 bg-stone-700 px-3 py-1.5 text-sm text-white placeholder-gray-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500"
        />
        <Button
          type="button"
          buttonSize="sm"
          disabled={checking || !text.trim()}
          onClick={() => void addMovies()}
        >
          {intl.formatMessage(
            checking
              ? messages.franchiseMoviesAdding
              : messages.franchiseMoviesAdd
          )}
        </Button>
      </div>
      {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
    </div>
  );
};

const FranchiseOverridesSection = ({
  configId,
  overrides,
  onChange,
}: FranchiseOverridesSectionProps) => {
  const intl = useIntl();
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const { data, error } = useSWR<FranchiseList>(
    configId ? `/api/v1/collections/${configId}/franchises` : null
  );

  // Franchises with saved changes that the last sync didn't find stay editable
  const franchises = useMemo(() => {
    const listed = data?.franchises ?? [];
    const ids = new Set(listed.map((franchise) => franchise.id));
    const extra = Object.keys(overrides ?? {})
      .map(Number)
      .filter((id) => !ids.has(id))
      .map((id) => ({
        id,
        name: intl.formatMessage(messages.franchiseMoviesUnknownFranchise, {
          id,
        }),
        hasCollection: false,
        movies: [],
      }));
    return [...extra, ...listed];
  }, [data, overrides, intl]);

  const withCollection = (data?.franchises ?? []).filter(
    (franchise) => franchise.hasCollection
  ).length;
  const withoutCollection = (data?.franchises.length ?? 0) - withCollection;

  // Built collections and changed franchises unless all are shown; search narrows that list
  const query = search.trim().toLowerCase();
  const matches = query
    ? franchises.filter((franchise) =>
        franchise.name.toLowerCase().includes(query)
      )
    : franchises;
  const shown = showAll
    ? matches
    : matches.filter(
        (franchise) =>
          franchise.hasCollection ||
          countFranchiseChanges(overrides, franchise.id) > 0 ||
          expanded.has(franchise.id)
      );
  const hiddenMatches = query ? matches.length - shown.length : 0;

  const toggle = (id: number) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="mt-6">
      <h4 className="text-sm font-medium text-gray-200">
        {intl.formatMessage(messages.franchiseMoviesTitle)}
      </h4>
      <p className="mt-1 text-xs text-gray-400">
        {intl.formatMessage(messages.franchiseMoviesHelp)}
      </p>

      {!data && !error && configId ? (
        <p className="mt-2 text-sm text-gray-400">
          {intl.formatMessage(messages.franchiseMoviesLoading)}
        </p>
      ) : franchises.length === 0 ? (
        <p className="mt-2 text-sm text-gray-400">
          {intl.formatMessage(messages.franchiseMoviesNotSynced)}
        </p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={intl.formatMessage(messages.franchiseMoviesSearch)}
              aria-label={intl.formatMessage(messages.franchiseMoviesSearch)}
              className="min-w-0 flex-1 rounded-md border border-stone-500 bg-stone-700 px-3 py-1.5 text-sm text-white placeholder-gray-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500"
            />
            {data?.syncedAt && (
              <span className="text-xs text-gray-400">
                {intl.formatMessage(messages.franchiseMoviesSummary, {
                  collections: withCollection,
                  count: data.franchises.length,
                  date: intl.formatDate(data.syncedAt, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                })}
              </span>
            )}
          </div>
          {withoutCollection > 0 && (
            <div className="mt-2 flex items-center">
              <input
                type="checkbox"
                id="franchiseMoviesShowAll"
                className="form-checkbox"
                checked={showAll}
                onChange={(e) => setShowAll(e.target.checked)}
              />
              <label
                htmlFor="franchiseMoviesShowAll"
                className="ml-2 text-xs text-gray-300"
              >
                {intl.formatMessage(messages.franchiseMoviesShowAll, {
                  count: withoutCollection,
                })}
              </label>
            </div>
          )}
          <ul className="mt-2 max-h-96 overflow-y-auto rounded-md border border-stone-600">
            {shown.length === 0 && hiddenMatches === 0 && (
              <li className="px-3 py-2 text-sm text-gray-400">
                {intl.formatMessage(
                  query || showAll
                    ? messages.franchiseMoviesNoMatches
                    : messages.franchiseMoviesNoneBuilt
                )}
              </li>
            )}
            {shown.map((franchise) => {
              const changes = countFranchiseChanges(overrides, franchise.id);
              const isOpen = expanded.has(franchise.id);
              const listed = data?.franchises.some(
                (f) => f.id === franchise.id
              );
              return (
                <li
                  key={franchise.id}
                  className="border-b border-stone-700 last:border-b-0"
                >
                  <button
                    type="button"
                    onClick={() => toggle(franchise.id)}
                    aria-expanded={isOpen}
                    className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm text-gray-200 hover:bg-stone-700"
                  >
                    {isOpen ? (
                      <ChevronDownIcon className="h-4 w-4 shrink-0" />
                    ) : (
                      <ChevronRightIcon className="h-4 w-4 shrink-0" />
                    )}
                    <span>{franchise.name}</span>
                    {!listed ? (
                      <span className="text-xs text-gray-500">
                        {intl.formatMessage(
                          messages.franchiseMoviesNotInLastSync
                        )}
                      </span>
                    ) : (
                      !franchise.hasCollection && (
                        <span className="text-xs text-gray-500">
                          {intl.formatMessage(
                            messages.franchiseMoviesNoCollection
                          )}
                        </span>
                      )
                    )}
                    {changes > 0 && (
                      <span className="rounded bg-orange-600 bg-opacity-30 px-1.5 text-xs text-orange-300">
                        {intl.formatMessage(messages.franchiseMoviesChanges, {
                          count: changes,
                        })}
                      </span>
                    )}
                  </button>
                  {isOpen && (
                    <FranchiseMovies
                      franchise={franchise}
                      overrides={overrides}
                      onChange={onChange}
                    />
                  )}
                </li>
              );
            })}
            {hiddenMatches > 0 && (
              <li className="px-3 py-2 text-xs text-gray-400">
                <button
                  type="button"
                  className="hover:text-orange-400"
                  onClick={() => setShowAll(true)}
                >
                  {intl.formatMessage(messages.franchiseMoviesHiddenMatches, {
                    count: hiddenMatches,
                  })}
                </button>
              </li>
            )}
          </ul>
        </>
      )}
    </div>
  );
};

export default FranchiseOverridesSection;
