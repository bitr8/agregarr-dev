import Button from '@app/components/Common/Button';
import type { FranchiseOverrides } from '@app/types/collections';
import {
  addIncludedMovies,
  arrangeFranchiseMovies,
  countFranchiseChanges,
  movedMovieIds,
  parseMovieIds,
  removeIncludedMovie,
  setFranchiseOrder,
  setFranchiseSkipped,
  setMovieExcluded,
} from '@app/utils/collections/franchiseOverrides';
import type { DragEndEvent } from '@dnd-kit/core';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowsUpDownIcon,
  Bars3Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  NoSymbolIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import type React from 'react';
import { useMemo, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages({
  franchiseMoviesTitle: 'Franchise movies',
  franchiseMoviesHelp:
    'Untick a movie to keep it out of its franchise collection, add one TMDB leaves out, or drag the movies into your own order. Changes apply on the next sync.',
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
  franchiseMoviesHiddenBuiltMatches:
    '{count, plural, one {# more match has} other {# more matches have}} a collection. Show {count, plural, one {it} other {them}}',
  franchiseMoviesAdditions:
    '{count, plural, one {# addition} other {# additions}}',
  franchiseMoviesRemovals:
    '{count, plural, one {# removal} other {# removals}}',
  franchiseMoviesUnknownFranchise: 'TMDB collection {id}',
  franchiseMoviesNotInLastSync: 'not in the last sync',
  franchiseMoviesInLibrary: 'in library',
  franchiseMoviesMissing: 'missing',
  franchiseMoviesAdded: 'added',
  franchiseMoviesRemove: 'Remove',
  franchiseMoviesAddLabel: 'Add movies',
  franchiseMoviesAddPlaceholder:
    'TMDB or IMDb id or link, or a TMDB collection link, comma-separated',
  franchiseMoviesAdd: 'Add',
  franchiseMoviesAdding: 'Checking…',
  franchiseMoviesUnreadable: 'Not a TMDB or IMDb movie id or link: {items}',
  franchiseMoviesNotFound: 'No TMDB movie found for {ids}',
  franchiseMoviesCollectionNotFound: 'No TMDB collection found for {ids}',
  franchiseMoviesSkip: "Don't build a collection for this franchise",
  franchiseMoviesSkipped: 'skipped',
  franchiseMoviesReordered: 'reordered',
  franchiseMoviesOfferSkip:
    "Added {name}. Skip its own franchise collection, so these movies aren't in two?",
  franchiseMoviesOfferSkipYes: 'Skip it',
  franchiseMoviesOfferSkipNo: 'Keep it',
  franchiseMoviesDragHint: 'Drag to reorder',
  franchiseMoviesResetOrder: 'Reset to release order',
});

interface SnapshotMovie {
  id: number;
  title: string;
  year?: number;
  releaseDate?: string;
  owned: boolean;
}

// One row of a franchise's list: a TMDB member, an excluded id TMDB no longer lists, or an added movie
interface ListedMovie {
  id: number;
  title?: string;
  year?: number;
  releaseDate?: string;
  owned?: boolean;
  kind: 'member' | 'gone' | 'added';
}

type ExtraMovies = Record<number, { title?: string; releaseDate?: string }>;

// Title and release date for movies the last sync didn't describe
const fetchExtraMovies = ([, ...ids]: [string, ...number[]]) =>
  Promise.all(
    ids.map((id) =>
      axios
        .get<{ title?: string; release_date?: string }>(`/api/v1/movie/${id}`)
        .then(({ data }) => [
          id,
          { title: data.title, releaseDate: data.release_date || undefined },
        ])
        .catch(() => [id, {}])
    )
  ).then((entries) => Object.fromEntries(entries) as ExtraMovies);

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

const movieLabel = (movie: ListedMovie): React.ReactNode => {
  if (!movie.title) {
    return <span className="text-gray-400">TMDB {movie.id}</span>;
  }
  const year = movie.year ?? movie.releaseDate?.slice(0, 4);
  return `${movie.title}${year ? ` (${year})` : ''}`;
};

const MovieRow = ({
  id,
  checked,
  onToggle,
  children,
  note,
  action,
  dragLabel,
  added,
  addedLabel,
  moved,
}: {
  id: number;
  added?: boolean;
  addedLabel?: string;
  moved?: boolean;
  checked?: boolean;
  onToggle?: (checked: boolean) => void;
  children: React.ReactNode;
  note?: string;
  action?: React.ReactNode;
  dragLabel: string;
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 py-1 text-sm ${
        isDragging ? 'relative z-10 rounded bg-stone-700' : ''
      }`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        className={`cursor-grab touch-none hover:text-gray-300 ${
          moved ? 'text-sky-400' : 'text-gray-500'
        }`}
        aria-label={dragLabel}
        {...attributes}
        {...listeners}
      >
        <Bars3Icon className="h-4 w-4" />
      </button>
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
      <span
        title={added ? addedLabel : undefined}
        className={
          added
            ? 'text-emerald-300'
            : checked === false
            ? 'text-amber-300 line-through opacity-70'
            : ''
        }
      >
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
};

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
  // Collections just added whole, whose own franchise could now be skipped
  const [offerSkip, setOfferSkip] = useState<{ id: number; name: string }[]>(
    []
  );

  const entry = overrides?.[String(franchise.id)];
  const excluded = new Set(entry?.exclude ?? []);
  const tmdbIds = new Set(franchise.movies.map((movie) => movie.id));
  const added = (entry?.include ?? []).filter((id) => !tmdbIds.has(id));
  // Excluded ids TMDB no longer lists stay visible so they can be ticked back
  const excludedElsewhere = (entry?.exclude ?? []).filter(
    (id) => !tmdbIds.has(id)
  );

  const extraIds = [...excludedElsewhere, ...added];
  const { data: extra } = useSWR<ExtraMovies>(
    extraIds.length > 0 ? ['franchise-extra-movies', ...extraIds] : null,
    fetchExtraMovies
  );
  // The order the sync will use: release order or the saved one
  const movies = arrangeFranchiseMovies<ListedMovie>(
    [
      ...franchise.movies.map((movie) => ({
        ...movie,
        // A snapshot from before release dates were saved only has the year
        releaseDate: movie.releaseDate ?? movie.year?.toString(),
        kind: 'member' as const,
      })),
      ...excludedElsewhere.map((id) => ({
        id,
        ...extra?.[id],
        kind: 'gone' as const,
      })),
      ...added.map((id) => ({ id, ...extra?.[id], kind: 'added' as const })),
    ],
    entry?.order
  );

  const moved = entry?.order?.length
    ? movedMovieIds(movies)
    : new Set<number>();

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  // null tells the server to clear the field once nothing is left
  const commit = (next: FranchiseOverrides | undefined) =>
    onChange(next ?? null);

  // A saved order the remaining movies already follow in release order is dropped,
  // so the "reordered" tag only shows while something is out of release order
  const withoutRedundantOrder = (
    next: FranchiseOverrides | undefined,
    remaining: ListedMovie[]
  ) => {
    const order = next?.[String(franchise.id)]?.order;
    if (!order?.length) return next;
    const saved = arrangeFranchiseMovies(remaining, order);
    const release = arrangeFranchiseMovies(remaining);
    return saved.every((movie, i) => movie.id === release[i].id)
      ? setFranchiseOrder(next, franchise.id, [])
      : next;
  };

  // Saves the whole list, so movies TMDB adds later slot in by release date
  const moveMovie = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const ids = movies.map((movie) => movie.id);
    const order = arrayMove(
      ids,
      ids.indexOf(Number(active.id)),
      ids.indexOf(Number(over.id))
    );
    commit(
      withoutRedundantOrder(
        setFranchiseOrder(overrides, franchise.id, order),
        movies
      )
    );
  };

  const addMovies = async () => {
    const { ids, imdbIds, collectionIds, invalid } = parseMovieIds(text);
    const problems: string[] = [];
    if (invalid.length > 0) {
      problems.push(
        intl.formatMessage(messages.franchiseMoviesUnreadable, {
          items: invalid.join(', '),
        })
      );
    }
    setChecking(true);
    // IMDb ids come back as their TMDB movie; TMDB ids are checked to exist;
    // a collection comes back as all its movies
    const [tmdbResults, imdbResults, collectionResults] = await Promise.all([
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
      Promise.all(
        collectionIds.map((collectionId) =>
          axios
            .get<{ name: string; movieIds: number[] }>(
              `/api/v1/movie/collection/${collectionId}`
            )
            .then((response) => response.data)
            .catch(() => undefined)
        )
      ),
    ]);
    setChecking(false);
    const found = [
      ...tmdbResults,
      ...imdbResults,
      ...collectionResults.flatMap((collection) => collection?.movieIds ?? []),
    ].filter(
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
    const collectionsNotFound = collectionIds.filter(
      (id, index) => collectionResults[index] === undefined
    );
    if (collectionsNotFound.length > 0) {
      problems.push(
        intl.formatMessage(messages.franchiseMoviesCollectionNotFound, {
          ids: collectionsNotFound.join(', '),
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
    setOfferSkip(
      collectionIds
        .map((id, index) => ({ id, name: collectionResults[index]?.name }))
        .filter(
          (collection): collection is { id: number; name: string } =>
            !!collection.name &&
            collection.id !== franchise.id &&
            !next?.[String(collection.id)]?.skip
        )
    );
    // Leave only what couldn't be added, to fix and retry
    setText(
      [
        ...invalid,
        ...notFound,
        ...collectionsNotFound.map(
          (id) => `https://www.themoviedb.org/collection/${id}`
        ),
      ].join(', ')
    );
  };

  return (
    <div className="border-t border-stone-600 px-3 pb-3 pt-2">
      <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <label className="flex items-center gap-2 text-gray-300">
          <input
            type="checkbox"
            className="form-checkbox"
            checked={!!entry?.skip}
            onChange={(e) =>
              commit(
                setFranchiseSkipped(overrides, franchise.id, e.target.checked)
              )
            }
          />
          {intl.formatMessage(messages.franchiseMoviesSkip)}
        </label>
        {entry?.order?.length ? (
          <button
            type="button"
            className="text-gray-400 hover:text-orange-400"
            onClick={() =>
              commit(setFranchiseOrder(overrides, franchise.id, []))
            }
          >
            {intl.formatMessage(messages.franchiseMoviesResetOrder)}
          </button>
        ) : (
          movies.length > 1 && (
            <span className="text-gray-500">
              {intl.formatMessage(messages.franchiseMoviesDragHint)}
            </span>
          )
        )}
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={moveMovie}
      >
        <SortableContext
          items={movies.map((movie) => movie.id)}
          strategy={verticalListSortingStrategy}
        >
          <ul>
            {movies.map((movie) => (
              <MovieRow
                key={movie.id}
                id={movie.id}
                dragLabel={intl.formatMessage(messages.franchiseMoviesDragHint)}
                added={movie.kind === 'added'}
                addedLabel={intl.formatMessage(messages.franchiseMoviesAdded)}
                moved={moved.has(movie.id)}
                checked={
                  movie.kind === 'added' ? undefined : !excluded.has(movie.id)
                }
                onToggle={
                  movie.kind === 'added'
                    ? undefined
                    : (checked) =>
                        commit(
                          setMovieExcluded(
                            overrides,
                            franchise.id,
                            movie.id,
                            !checked
                          )
                        )
                }
                note={
                  movie.kind === 'member'
                    ? intl.formatMessage(
                        movie.owned
                          ? messages.franchiseMoviesInLibrary
                          : messages.franchiseMoviesMissing
                      )
                    : undefined
                }
                action={
                  movie.kind === 'added' && (
                    <button
                      type="button"
                      className="text-xs text-red-400 hover:text-red-300"
                      onClick={() =>
                        commit(
                          withoutRedundantOrder(
                            removeIncludedMovie(
                              overrides,
                              franchise.id,
                              movie.id
                            ),
                            movies.filter((other) => other.id !== movie.id)
                          )
                        )
                      }
                    >
                      {intl.formatMessage(messages.franchiseMoviesRemove)}
                    </button>
                  )
                }
              >
                {movieLabel(movie)}
              </MovieRow>
            ))}
          </ul>
        </SortableContext>
      </DndContext>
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
      {offerSkip.map((collection) => (
        <p
          key={collection.id}
          className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-gray-300"
        >
          {intl.formatMessage(messages.franchiseMoviesOfferSkip, {
            name: collection.name,
          })}
          <button
            type="button"
            className="text-orange-400 hover:text-orange-300"
            onClick={() => {
              commit(setFranchiseSkipped(overrides, collection.id, true));
              setOfferSkip((offers) =>
                offers.filter((offer) => offer.id !== collection.id)
              );
            }}
          >
            {intl.formatMessage(messages.franchiseMoviesOfferSkipYes)}
          </button>
          <button
            type="button"
            className="text-gray-400 hover:text-gray-300"
            onClick={() =>
              setOfferSkip((offers) =>
                offers.filter((offer) => offer.id !== collection.id)
              )
            }
          >
            {intl.formatMessage(messages.franchiseMoviesOfferSkipNo)}
          </button>
        </p>
      ))}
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
  // Open franchises, and whether each was opened in the main list, so one doesn't
  // jump between the lists while it's open (say, when you tick skip)
  const [expanded, setExpanded] = useState<Map<number, boolean>>(new Map());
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

  // The main list: franchises with a collection plus ones you've changed, unless
  // skipped. The rest (and every skipped one) are in the section below it.
  const inMainList = (franchise: SnapshotFranchise) =>
    expanded.get(franchise.id) ??
    (!overrides?.[String(franchise.id)]?.skip &&
      (franchise.hasCollection ||
        countFranchiseChanges(overrides, franchise.id) > 0));

  const withCollection = (data?.franchises ?? []).filter(
    (franchise) => franchise.hasCollection
  ).length;
  const restCount = franchises.filter(
    (franchise) => !inMainList(franchise)
  ).length;

  // Search narrows both lists
  const query = search.trim().toLowerCase();
  const matches = query
    ? franchises.filter((franchise) =>
        franchise.name.toLowerCase().includes(query)
      )
    : franchises;
  const mainShown = matches.filter(inMainList);
  const restShown = matches.filter((franchise) => !inMainList(franchise));
  // The box switches between the two lists; a search hints at matches in the other
  const shown = showAll ? restShown : mainShown;
  const hiddenMatches = query ? (showAll ? mainShown : restShown).length : 0;

  const toggle = (id: number, inMain: boolean) =>
    setExpanded((current) => {
      const next = new Map(current);
      if (next.has(id)) next.delete(id);
      else next.set(id, inMain);
      return next;
    });

  const renderFranchise = (franchise: SnapshotFranchise, inMain: boolean) => {
    const entry = overrides?.[String(franchise.id)];
    const isOpen = expanded.has(franchise.id);
    const listed = data?.franchises.some((f) => f.id === franchise.id);
    return (
      <li
        key={franchise.id}
        className="border-b border-stone-700 last:border-b-0"
      >
        <button
          type="button"
          onClick={() => toggle(franchise.id, inMain)}
          aria-expanded={isOpen}
          className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm text-gray-200 hover:bg-stone-700"
        >
          {isOpen ? (
            <ChevronDownIcon className="h-4 w-4 shrink-0" />
          ) : (
            <ChevronRightIcon className="h-4 w-4 shrink-0" />
          )}
          <span
            className={entry?.skip ? 'text-gray-500 line-through' : undefined}
          >
            {franchise.name}
          </span>
          {entry?.skip ? (
            <span className="flex items-center gap-1 rounded bg-red-600 bg-opacity-30 px-1.5 text-xs text-red-300">
              <NoSymbolIcon className="h-3.5 w-3.5" />
              {intl.formatMessage(messages.franchiseMoviesSkipped)}
            </span>
          ) : !listed ? (
            <span className="text-xs text-gray-500">
              {intl.formatMessage(messages.franchiseMoviesNotInLastSync)}
            </span>
          ) : (
            !franchise.hasCollection && (
              <span className="text-xs text-gray-500">
                {intl.formatMessage(messages.franchiseMoviesNoCollection)}
              </span>
            )
          )}
          {!!entry?.order?.length && (
            <span className="flex items-center gap-1 rounded bg-sky-600 bg-opacity-30 px-1.5 text-xs text-sky-300">
              <ArrowsUpDownIcon className="h-3.5 w-3.5" />
              {intl.formatMessage(messages.franchiseMoviesReordered)}
            </span>
          )}
          {!!entry?.include?.length && (
            <span className="rounded bg-emerald-600 bg-opacity-30 px-1.5 text-xs text-emerald-300">
              {intl.formatMessage(messages.franchiseMoviesAdditions, {
                count: entry.include.length,
              })}
            </span>
          )}
          {!!entry?.exclude?.length && (
            <span className="rounded bg-amber-600 bg-opacity-30 px-1.5 text-xs text-amber-300">
              {intl.formatMessage(messages.franchiseMoviesRemovals, {
                count: entry.exclude.length,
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
  };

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
          {restCount > 0 && (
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
                  count: restCount,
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
            {shown.map((franchise) => renderFranchise(franchise, !showAll))}
            {hiddenMatches > 0 && (
              <li className="px-3 py-2 text-xs text-gray-400">
                <button
                  type="button"
                  className="hover:text-orange-400"
                  onClick={() => setShowAll(!showAll)}
                >
                  {intl.formatMessage(
                    showAll
                      ? messages.franchiseMoviesHiddenBuiltMatches
                      : messages.franchiseMoviesHiddenMatches,
                    { count: hiddenMatches }
                  )}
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
