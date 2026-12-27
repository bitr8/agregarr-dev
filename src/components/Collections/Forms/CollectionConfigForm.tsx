import Alert from '@app/components/Common/Alert';
import Modal from '@app/components/Common/Modal';
import RotationMemberNotice from '@app/components/Rotation/RotationMemberNotice';
import useRotationMembership from '@app/hooks/rotation/useRotationMembership';
import globalMessages from '@app/i18n/globalMessages';
import type {
  CollectionConfigFormProps,
  CollectionFormConfig,
  CollectionFormConfigForEditing,
  CollectionSourceConfig,
  MultiSourceCollectionConfig,
  MultiSourceCombineMode,
  MultiSourceType,
  PlexHubConfig,
  PreExistingCollectionConfig,
  SonarrMonitorType,
} from '@app/types/collections';
import { SMART_COLLECTION_SORT_OPTIONS } from '@app/types/collections';
import { Transition } from '@headlessui/react';
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/20/solid';
import { ChevronDownIcon, ChevronUpIcon } from '@heroicons/react/24/solid';
import type { Membership } from '@server/interfaces/api/rotationInterfaces';
import axios from 'axios';
import {
  Field,
  Formik,
  useFormikContext,
  type FormikErrors,
  type FormikTouched,
} from 'formik';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { defineMessages, FormattedMessage, useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';
import * as Yup from 'yup';

// Form values use CollectionFormConfig with proper initialization
import { getTemplatePresets } from '@app/components/Collections/Forms/titlePresets';
import ArrTagConfigSection from '@app/components/Collections/FormSections/ArrTagConfigSection';
import AutoRequestSection from '@app/components/Collections/FormSections/AutoRequestSection';
import CollectionExclusionSection from '@app/components/Collections/FormSections/CollectionExclusionSection';
import CollectionTypeSection from '@app/components/Collections/FormSections/CollectionTypeSection';
import ComingSoonServerSection from '@app/components/Collections/FormSections/ComingSoonServerSection';
import CustomUrlSection from '@app/components/Collections/FormSections/CustomUrlSection';
import FilterWithMode from '@app/components/Collections/FormSections/FilterWithMode';
import KeywordFilterWithMode from '@app/components/Collections/FormSections/KeywordFilterWithMode';
import LabelExclusionSection from '@app/components/Collections/FormSections/LabelExclusionSection';
import LibraryEssentialsPreview from '@app/components/Collections/FormSections/LibraryEssentialsPreview';
import LibrarySelectionSection from '@app/components/Collections/FormSections/LibrarySelectionSection';
import MultiSourceConfigSection from '@app/components/Collections/FormSections/MultiSourceConfigSection';
import NetworksConfigSection from '@app/components/Collections/FormSections/NetworksConfigSection';
import OriginalsConfigSection from '@app/components/Collections/FormSections/OriginalsConfigSection';
import PlexLabelSection from '@app/components/Collections/FormSections/PlexLabelSection';
import PosterUploadSection from '@app/components/Collections/FormSections/PosterUploadSection';
import TemplateSection from '@app/components/Collections/FormSections/TemplateSection';
import ThemeUploadSection from '@app/components/Collections/FormSections/ThemeUploadSection';
import TimePeriodSection from '@app/components/Collections/FormSections/TimePeriodSection';
import TimeRestrictionsSection from '@app/components/Collections/FormSections/TimeRestrictionsSection';
import TmdbAdvancedFiltersSection from '@app/components/Collections/FormSections/TmdbAdvancedFiltersSection';
import VisibilitySection from '@app/components/Collections/FormSections/VisibilitySection';
import WallpaperUploadSection from '@app/components/Collections/FormSections/WallpaperUploadSection';
import PreviewCollectionModal from '@app/components/Collections/PreviewCollectionModal';
import { COLLECTION_PRESETS } from '@app/utils/collectionPresets';
import {
  libraryIdsForPresetMediaType,
  supportsTargetUser,
  withDefaultInactiveVisibility,
} from '@app/utils/collections/collectionFormRules';
import {
  getLibraryEssentialsLabel,
  isEpisodeHub,
  isLibraryEssentialsPattern,
} from '@app/utils/collections/collectionUtils';
import {
  placeholderInitialValues,
  placeholderSaveValues,
  placeholderWindowSchemas,
} from '@app/utils/collections/placeholderForm';
import type { SortTitleArticleMode } from '@app/utils/collections/sortTitle';
import {
  agregarrOwnsSortTitle,
  buildPromotedSortTitle,
  normalizeArticleForDisplay,
  pendingCollectionName,
} from '@app/utils/collections/sortTitle';
import { isRealDayMonth } from '@app/utils/collections/syncScheduleValidation';
import {
  DATE_RANGE_ERROR,
  getTimeRestrictionErrors,
  NO_DAY_ERROR,
  withoutBlankDateRanges,
} from '@app/utils/collections/timeRestrictionValidation';
import { placeholdersEnabled } from '@server/constants/placeholders';
import { resolveSelectionMode } from '@server/utils/essentialsSelection';

const SourceRankResetGuard = () => {
  const { values, setFieldValue } = useFormikContext<CollectionFormConfig>();
  const isTraktAnticipated =
    values.type === 'comingsoon' && values.subtype === 'trakt_anticipated';
  useEffect(() => {
    if (!isTraktAnticipated && values.sortOrder === 'source_rank') {
      setFieldValue('sortOrder', 'default');
    }
  }, [isTraktAnticipated, values.sortOrder, setFieldValue]);
  return null;
};

const usesImdbRandomLists = (values: {
  type?: string;
  subtype?: string;
  sources?: { type: string; subtype?: string }[];
}): boolean => {
  const isImdbRandom = (s: { type?: string; subtype?: string }) =>
    s.type === 'imdb' && s.subtype === 'random';
  return values.type === 'multi-source'
    ? !!values.sources?.some(isImdbRandom)
    : isImdbRandom(values);
};

const ROTATION_DEFAULT_INACTIVE_VISIBILITY = {
  usersHome: false,
  serverOwnerHome: false,
  libraryRecommended: true,
};

const messages = defineMessages({
  editCollection: 'Edit Collection Configuration',
  addCollection: 'Add New Collection',
  startFromPreset: 'Start from Preset',
  selectPreset: 'Choose a preset to pre-fill the form...',
  collectionType: 'Collection Type',
  collectionSubtype: 'Collection Sub-Type',
  selectSource: 'Select Source...',
  selectSubtype: 'Select sub-type...',
  visibility: 'Visibility',
  essentialsVisibilityHint:
    'This applies to all collections generated by this configuration.',
  maxItems: 'Max Items',
  minimumPlays: 'Minimum Play Count',
  customPoster: 'Posters',
  wallpapersAndTheme: 'Wallpapers and Theme',
  enableCustomWallpaper: 'Custom Wallpaper',
  enableCustomSummary: 'Custom Summary',
  enableCustomTheme: 'Custom Theme Music',
  customSummaryPlaceholder: 'Enter a custom description for this collection...',
  customSummaryHelp:
    'Custom description text for the collection. Will be synced to Plex.',
  sortTitle: 'Sort Title',
  sortTitlePlaceholder: 'e.g. !020_',
  sortTitleHelp:
    'Controls where this collection sorts in Plex. A padded prefix like !020_ places it at that position, and because Agregarr reads the number it keeps the collection in step - promote, demote and drag all still work. Anything Agregarr cannot read as a position is written through verbatim. Clear the field to return to its automatic position.',
  sortTitleGroupHelp:
    "This creates many collections at once, so whatever you type here becomes the shared base for all of them, with each one's own name added after it - a separator, if used, gets this value exactly as typed. The same rules apply as a single collection's Sort Title. Clear the field to drop the shared base, so each collection sorts under its own name again.",
  collectionSuffix: 'Collection Suffix',
  collectionSuffixLeave: 'Leave As Is',
  collectionSuffixStrip: 'Remove " Collection"',
  collectionSuffixAdd: 'Add " Collection"',
  collectionSuffixHelp:
    'Choose to add, remove or leave the " Collection" suffix on the collection. Default: Leave as is.',
  sortTitleEditedInPlex:
    'Edited in Plex as "{value}". Changes here will replace it on sync.',
  overlayConfigWarningTitle: 'No Overlay Templates Configured',
  overlayConfigWarningMessage:
    'You have enabled placeholder creation and overlay application, but no overlay templates are configured for {libraryNames}. Placeholders will be created without status overlays showing monitored status, release dates, etc.',
  configureOverlays: 'Configure Overlays',
  placeholderRootFoldersRequired: 'Placeholder Root Folders Required',
  placeholderRootFoldersMessage:
    'You have enabled placeholder creation, but no placeholder root folders are configured. Please configure at least one folder to enable this feature.',
  configureDownloads: 'Configure Downloads',
  autoRequestSettings: 'Auto-Request Settings',
  comingSoonServerSettings: 'Monitored Source Settings',
  timeRestrictions: 'Time Restrictions',
  createCollection: 'Create Collection',
  updateCollection: 'Update Collection',
  smartCollectionToggle: 'Smart Collection',
  showUnwatchedOnlyDescription: 'Create Smart Collection',
  filterUnwatched: 'Filter to Unwatched Items Only',
  smartCollectionSort: 'Smart Collection Sort Order',
  cancel: 'Cancel',
  preview: 'Preview:',
  previewCollection: 'Preview Collection',
  alwaysActive: 'Always Active',
  youtubeCookiesNotConfigured: 'YouTube Cookies Not Configured',
  youtubeCookiesWarningMessage:
    'The {cookiesPath} file was not found or is not a valid Netscape-format cookies file. YouTube trailer downloads for placeholders may fail due to bot detection. Configure YouTube cookies in Settings > Downloads to prevent issues.',
  youtubeCookiesConfigured: 'YouTube Cookies Configured',
  youtubeCookiesConfiguredMessage:
    'The {cookiesPath} file is configured and will be used for YouTube trailer downloads.',
  overseerrUserCollectionsDescription:
    "Creates a collection for each Seerr user based off their Seerr requests, and uses labels and restrictions to ensure only the requesting user can see their requests. Because server owners can't have restrictions, all collections will be visible to them.",
  autoFranchiseDescription:
    'Automatically discovers and creates a collection for each movie franchise in your library (e.g., Die Hard 1, 2, 3 → "Die Hard Collection"). Only franchises that meet the minimum items setting will be created.',
  franchiseTemplateNote:
    "<strong>Note:</strong> Your title template must include <code>'{franchiseName}'</code> (e.g., \"<code>'{franchiseName}'</code>\" or \"Movies from the <code>'{franchiseName}'</code>\").",
  actorDirectorDescription:
    'Automatically finds top {personType} in this Plex library and creates a smart collection for each (up to your limits). These collections stay synced via Plex smart filters and exclude trailer placeholders. Managed here as a single "Auto {personTypeCapitalized} Collections" config.',
  actorTemplateNote:
    "<strong>Note:</strong> Your title template must include <code>'{actor}'</code> (e.g., \"<code>'{actor}'</code>\" or \"Movies by <code>'{actor}'</code>\").",
  directorTemplateNote:
    "<strong>Note:</strong> Your title template must include <code>'{director}'</code> (e.g., \"<code>'{director}'</code>\" or \"Movies by <code>'{director}'</code>\").",
  // Validation messages
  validationCollectionTypeRequired: 'Collection type is required',
  validationCollectionSubtypeRequired: 'Collection sub-type is required',
  validationStartDateRequired: 'Start date is required',
  validationStartDateReal: 'Enter a real date, e.g. 15-03',
  validationStartTimeRequired: 'Start time is required',
  validationPersonMinimumItemsRequired: 'Minimum items is required',
  validationPersonMinimumItemsMin: 'Minimum items must be at least 2',
  validationFranchiseMinimumItemsRequired: 'Minimum movies is required',
  validationFranchiseMinimumItemsMin:
    'Minimum movies must be a whole number of at least 1',
  validationSeparatorTitleRequired: 'Separator title is required',
  validationSeparatorTitleMin: 'Separator title must be at least 2 characters',
  validationPlexLabelRequired: 'Please select a Plex label',
  validationLibraryMin: 'Please select at least one library',
  validationLibraryRequired: 'Please select at least one library',
  validationRadarrInstanceRequired: 'Radarr instance is required',
  validationRadarrTagRequired: 'Radarr tag is required',
  validationSonarrInstanceRequired: 'Sonarr instance is required',
  validationSonarrTagRequired: 'Sonarr tag is required',
  validationMovieTemplateRequired: 'Movie template is required',
  validationTvTemplateRequired: 'TV template is required',
  validationCustomDaysRequired: 'Number of days is required',
  validationCustomDaysMin: 'Number of days must be at least 1',
  validationCustomDaysMax: 'Number of days cannot exceed 365',
  validationComingSoonDaysMin: 'Days ahead must be at least 1',
  validationComingSoonDaysMax: 'Days ahead cannot exceed 730',
  validationComingSoonReleasedDaysMin: 'Days after release cannot be negative',
  validationComingSoonReleasedDaysMax: 'Days after release cannot exceed 30',
  validationTraktUrlRequired: 'Trakt list URL is required',
  validationTmdbUrlRequired:
    'TMDB collection/list/network/company URL is required',
  validationImdbUrlRequired: 'IMDb list URL is required',
  validationLetterboxdUrlRequired: 'Letterboxd list URL is required',
  validationLetterboxdWatchlistUrlRequired:
    'Letterboxd watchlist URL is required',
  validationAnilistUrlRequired: 'AniList list URL is required',
  validationMaxItemsMin: 'Max items must be at least 1',
  validationMaxItemsMax: 'Max items cannot exceed 9999',
  validationMinimumPlaysMin: 'Minimum play count must be at least 1',
  validationMinimumPlaysMax: 'Minimum play count cannot exceed 100',
  validationMinimumPlaysRequired: 'Minimum plays is required',
  validationMaxSeasonsMin:
    'Max seasons to request must be 0 or greater (0 = no limit)',
  validationMaxSeasonsMax: 'Max seasons to request cannot exceed 50',
  validationSeasonsPerShowMin:
    'Seasons per show limit must be 0 or greater (0 = all seasons)',
  validationSeasonsPerShowMax: 'Seasons per show limit cannot exceed 50',
  validationTraktUrlInvalid:
    'Please enter a valid Trakt list URL (e.g., https://trakt.tv/users/username/lists/list-name or https://app.trakt.tv/users/username/lists/list-name)',
  validationTmdbUrlInvalid:
    'Please enter a valid TMDB URL (collection, list, network, or company page)',
  validationImdbUrlInvalid:
    'Please enter a valid IMDb list or watchlist URL (e.g., https://www.imdb.com/list/ls123456789/ or https://www.imdb.com/user/ur12345678/watchlist)',
  validationLetterboxdUrlInvalid:
    'Please enter a valid Letterboxd URL (e.g., https://letterboxd.com/username/list/list-name/ or https://letterboxd.com/username/films/rated/4.5-5/)',
  validationLetterboxdWatchlistUrlInvalid:
    'Please enter a valid Letterboxd watchlist URL (e.g., https://letterboxd.com/username/watchlist/)',
  validationAnilistUrlInvalid:
    'Please enter a valid AniList URL (a user animelist or a search page)',
  validationSourceIdRequired: 'Source ID is required',
  validationSourceTypeRequired: 'Source type is required',
  validationSourcePriorityRequired: 'Source priority is required',
  collectionTitleTemplate: 'Collection Title Template',
  itemOrder: 'Item Order',
  tmdbMovieSortOrder: 'Movie Sort Order',
  tmdbTvSortOrder: 'TV Sort Order',
  tmdbSortPopularityDesc: 'Popularity (High to Low)',
  tmdbSortPopularityAsc: 'Popularity (Low to High)',
  tmdbSortRandom: 'Random (from TMDB results)',
  tmdbSortMovieReleaseDateDesc: 'Release Date (Newest First)',
  tmdbSortMovieReleaseDateAsc: 'Release Date (Oldest First)',
  tmdbSortRevenueDesc: 'Revenue (High to Low)',
  tmdbSortRevenueAsc: 'Revenue (Low to High)',
  tmdbSortRatingDesc: 'Rating (High to Low)',
  tmdbSortRatingAsc: 'Rating (Low to High)',
  tmdbSortVoteCountDesc: 'Vote Count (High to Low)',
  tmdbSortVoteCountAsc: 'Vote Count (Low to High)',
  tmdbSortTitleAsc: 'Title (A to Z)',
  tmdbSortTitleDesc: 'Title (Z to A)',
  tmdbSortOriginalTitleAsc: 'Original Title (A to Z)',
  tmdbSortOriginalTitleDesc: 'Original Title (Z to A)',
  tmdbSortTvFirstAirDateDesc: 'First Air Date (Newest First)',
  tmdbSortTvFirstAirDateAsc: 'First Air Date (Oldest First)',
  tmdbSortNameAsc: 'Name (A to Z)',
  tmdbSortNameDesc: 'Name (Z to A)',
  tmdbSortOriginalNameAsc: 'Original Name (A to Z)',
  tmdbSortOriginalNameDesc: 'Original Name (Z to A)',
  defaultOrder: 'Default order (as provided by source)',
  reverseOrder: 'Reverse order',
  randomOrder: 'Random order (shuffled each sync)',
  imdbRatingDesc: 'IMDb Rating (Highest to Lowest)',
  imdbRatingAsc: 'IMDb Rating (Lowest to Highest)',
  releaseDateDesc: 'Release Date (Newest to Oldest)',
  releaseDateAsc: 'Release Date (Oldest to Newest)',
  dateAddedDesc: 'Date Added to Plex (Most Recent)',
  dateAddedAsc: 'Date Added to Plex (Least Recent)',
  alphabeticalAsc: 'Alphabetical (A-Z)',
  alphabeticalDesc: 'Alphabetical (Z-A)',
  sourceRankOrder: 'Trakt ranking',
  shufflePositionLabel: 'Shuffle position on Home/Recommended screens',
  shufflePositionHelp:
    "When enabled, this collection's position will be randomly shuffled with other collections that have this option enabled during each sync. Custom scheduling for shuffling can be set on the Jobs page.",
  limitCollectionItems:
    'Limit the Collection to this many items{smartCollectionNote}',
  limitCollectionItemsSmartNote: ' (applies to smart collection)',
  smartCollectionHelp:
    'When enabled, creates a smart collection for the user viewing the collection.',
  smartCollectionSortNote:
    'Choose how items in the smart collection should be sorted. Due to Plex limitations, the original list order cannot be preserved when using smart collections.',
  placeholderCreation: 'Placeholder Creation',
  createPlaceholdersForMissing: 'Create placeholders for missing items',
  placeholderCreationHelp:
    'Creates placeholder files in Plex for items not yet available, with countdown overlays showing release dates.',
  placeholderFoldersNotConfigured:
    'The following {pluralLibrary} {pluralNeed} placeholder root folders configured: <strong>{namesText}</strong>. Please configure placeholder folders for {libraryCount} in Settings > Downloads.',
  theseLibraries: 'these libraries',
  thisLibrary: 'this library',
  daysAhead: 'Days Ahead',
  daysAheadHelp:
    'Create placeholders for items releasing within this many days',
  includeMidSeason: 'Include mid-season episodes (TV)',
  includeMidSeasonHelp:
    'Also list shows whose next episode airs inside the Days Ahead window, not just season premieres. These shows only appear if they are already in Plex, and no placeholder is created for them.',
  skipNewsLists: 'Skip news-style lists',
  skipNewsListsHelp:
    "Never pick IMDb lists titled like news, such as What's New on Netflix, TV calendars or festival guides. Your own lists in imdb.txt (enabled=true) are not filtered.",
  releasedItems: 'Released Items',
  includeAllReleasedItems: 'Include all released items',
  includeAllReleasedItemsHelp:
    'Create placeholders for all items regardless of when they were released',
  onlyRecentlyReleased: 'Only include items released within',
  onlyRecentlyReleasedHelp:
    'Only create placeholders for items released within the specified number of days',
  days: 'days',
  skipEstimatedDates: 'Skip items with an estimated release date',
  skipEstimatedDatesHelp:
    'Leave out movies that only have a cinema date so far. Their date is a guess of cinema plus 90 days until TMDB lists a digital or physical release.',
  placeholderFilters: 'Placeholder Filters',
  placeholderFiltersHelp:
    'Optional. Filter which missing items get placeholders. Leave empty for all missing items.',
  placeholderMinimumYear: 'Minimum release year',
  placeholderMinimumYearHelp:
    'Only create placeholders for items released on or after this year (0 = no limit)',
  placeholderMinimumImdbRating: 'Minimum IMDb rating',
  placeholderMinimumImdbRatingHelp:
    'Only create placeholders for items with an IMDb rating at or above this value (0 = no limit). Items without ratings will pass.',
  placeholderMinimumRottenTomatoesRating: 'Minimum Rotten Tomatoes rating',
  placeholderMinimumRottenTomatoesRatingHelp:
    'Only create placeholders for items with an RT critics score at or above this value (0 = no limit)',
  placeholderMinimumRottenTomatoesAudienceRating: 'Minimum RT audience rating',
  placeholderMinimumRottenTomatoesAudienceRatingHelp:
    'Only create placeholders for items with an RT audience score at or above this value (0 = no limit)',
  filteredPlexHubInfo:
    'Use Filtered Plex Hubs to keep placeholder items out of Recently Added etc',
  filteredPlexHubDescription:
    'Create Filtered Plex Hub collection type to replace default Plex hubs (Recently Added, Recently Released, Recently Released Episodes) with filtered versions that automatically exclude placeholder items. You can also Enable Collection Exclusion on other collections to exclude placeholders from them.',
  randomizeHomeOrder: 'Randomize Home Order',
  rotationOwnSaveFailed:
    "Couldn't save this collection's own visibility setting. The rotation keeps using the previous one.",
  shuffleHubCollectionHelp:
    "When enabled, this {itemType}'s position will be randomly shuffled with other collections that have this option enabled during each sync. Custom scheduling for shuffling can be set on the Jobs page.",
  targetUser: 'Target User',
  targetUserNone: 'None (visible to all users)',
  targetUserHint:
    'This user will see the collection in their library. Other users have it hidden from library browsing via label filters.',
  targetUserHomeConflict:
    'Plex Media Server versions before 1.43.1 ignore label restrictions on collections promoted to Home, so other users may still see this collection there.',
  pleaseFixErrors: 'Please fix the following errors:',
  failedFetchTraktTitle: 'Failed to fetch Trakt list title',
  failedFetchTmdbTitle: 'Failed to fetch TMDB title',
  failedFetchImdbTitle: 'Failed to fetch IMDb list title',
  failedFetchLetterboxdTitle: 'Failed to fetch Letterboxd list title',
  failedFetchMdblistTitle: 'Failed to fetch MDBList title',
  failedFetchTvdbTitle: 'Failed to fetch TVDB list title',
  failedFetchAnilistTitle: 'Failed to fetch AniList title',
  failedParseResponse: 'Failed to parse server response',
  connectionErrorTrakt:
    'Connection error while fetching Trakt list title. Please check your connection and try again.',
  connectionErrorTmdb:
    'Connection error while fetching TMDB title. Please check your connection and try again.',
  connectionErrorImdb:
    'Connection error while fetching IMDb list title. Please check your connection and try again.',
  connectionErrorLetterboxd:
    'Connection error while fetching Letterboxd list title. Please check your connection and try again.',
  connectionErrorMdblist:
    'Connection error while fetching MDBList title. Please check your connection and try again.',
  connectionErrorTvdb:
    'Connection error while fetching TVDB list title. Please check your connection and try again.',
  connectionErrorAnilist:
    'Connection error while fetching AniList title. Please check your connection and try again.',
  connectionError: 'Connection error',
});

// Minimal shape shared by Agregarr and pre-existing collection configs, enough
// to reconstruct a promoted collection's sort title.
type SortTitleConfigLike = {
  name?: string;
  titleSort?: string;
  sortOrderLibrary?: number;
  isLibraryPromoted?: boolean;
  sortTitleArticleNormalized?: boolean;
  everLibraryPromoted?: boolean;
};

// One config -> many Plex collections that all share a single position
// (Essentials, Directors/Actors, Auto Franchise, Overseerr users). A typed
// Sort Title is stored verbatim and reused as the shared base for every
// generated collection, with each one's own name appended, rather than as a
// literal title for any single one - see resolveMultiCollectionSortTitle
// server-side.
function isMultiCollectionSortTitleField(
  type?: string,
  subtype?: string
): boolean {
  return (
    (type === 'plex' &&
      [
        'genre',
        'decade',
        'resolution',
        'contentRating',
        'directors',
        'actors',
      ].includes(subtype ?? '')) ||
    (type === 'tmdb' && subtype === 'auto_franchise') ||
    (type === 'overseerr' && subtype === 'users')
  );
}

/**
 * The sort title someone set in Plex, when it differs from what Agregarr
 * would write. Shown as a note under the field, not as its value.
 */
function plexSetSortTitle(
  target: SortTitleConfigLike,
  articleMode?: SortTitleArticleMode
): string | undefined {
  const stored = target.titleSort?.trim();
  if (!stored) return undefined;
  if (
    agregarrOwnsSortTitle(stored, target.name || '', target.everLibraryPromoted)
  ) {
    return undefined;
  }
  // Compared against what Agregarr WOULD write if it took this over, not
  // against computeAgregarrSortTitle - that mirrors Plex's value straight
  // back whenever Agregarr does not own it, so the two were always equal and
  // this note could never appear in the one case it exists for: an A-Z
  // collection someone had set by hand in Plex.
  const sortKey = normalizeArticleForDisplay(target.name || '', articleMode);
  const rank = target.sortOrderLibrary;
  const wouldWrite =
    target.isLibraryPromoted === true && rank !== undefined && rank > 0
      ? buildPromotedSortTitle(sortKey, rank)
      : sortKey;

  return stored === wouldWrite ? undefined : stored;
}

/**
 * The sort title Agregarr would assign this collection for its current
 * position, ignoring any override. Pre-fills the field and tells an
 * untouched default apart from a real override on save.
 */
function computeAgregarrSortTitle(
  target: SortTitleConfigLike,
  articleMode?: SortTitleArticleMode
): string {
  const name = target.name || '';
  const sortOrderLibrary = target.sortOrderLibrary;
  // Same key the server writes, so the field shows what the next sync will write.
  const sortKey = normalizeArticleForDisplay(name, articleMode);

  // Shows the sort title the collection actually has, including one set by
  // hand in Plex once discovery has seen it - the field would otherwise
  // claim a value the collection does not sort by. Clearing still works,
  // because a pending reset is handled above and short-circuits this: the
  // field flips to the default immediately rather than redisplaying the
  // value just cleared, which is what made this feel broken before there
  // was any way to say "reset".
  if (
    target.isLibraryPromoted !== true ||
    sortOrderLibrary === undefined ||
    sortOrderLibrary <= 0
  ) {
    const plexTitleSort = target.titleSort?.trim();
    if (
      plexTitleSort &&
      !agregarrOwnsSortTitle(plexTitleSort, name, target.everLibraryPromoted)
    ) {
      return plexTitleSort;
    }
    return sortKey;
  }

  return buildPromotedSortTitle(sortKey, sortOrderLibrary);
}

const CollectionFormConfigForm = ({
  config,
  onSave,
  onCancel,
  onUnlink,
  onLink,
  libraries,
  activeTab,
  allCollectionConfigs,
  allHubConfigs,
}: CollectionConfigFormProps) => {
  const intl = useIntl();
  const { addToast } = useToasts();

  // Get current user data which includes Plex Pass status
  const { data: currentUser } = useSWR('/api/v1/auth/me');
  const {
    map: rotationMap,
    revalidate: revalidateRotation,
    isLoading: rotationLoading,
  } = useRotationMembership();
  const [rotationKind] = useState<'collection' | 'preExisting' | null>(() => {
    if (
      config?.collectionType === 'default_plex_hub' ||
      (config as CollectionFormConfig | undefined)?.configType === 'hub'
    ) {
      return null;
    }
    return config?.collectionType === 'pre_existing' ||
      (config as CollectionFormConfig | undefined)?.configType === 'preExisting'
      ? 'preExisting'
      : 'collection';
  });
  // Frozen once the request settles so the overlay, notice and PATCH agree.
  const frozenMembership = useRef<{ value: Membership | undefined } | null>(
    null
  );
  if (!rotationLoading && !frozenMembership.current) {
    frozenMembership.current = {
      value:
        rotationKind && config?.id
          ? rotationMap[`${rotationKind}:${config.id}`]
          : undefined,
    };
  }
  const membership = frozenMembership.current?.value;
  const rotationInitial = membership?.own
    ? {
        inactiveVisibilityConfig:
          membership.own.inactiveVisibilityConfig ??
          ROTATION_DEFAULT_INACTIVE_VISIBILITY,
        randomizeHomeOrder: membership.own.randomizeHomeOrder ?? false,
      }
    : null;
  // Mirrors what the sync will write - see normalizeSortTitleArticle.
  const { data: plexSortSettings } = useSWR<{
    sortTitleArticleHandling?: SortTitleArticleMode;
  }>('/api/v1/settings/plex');
  const articleMode = plexSortSettings?.sortTitleArticleHandling;

  // Fetch overlay library configs to check if overlays are configured
  const { data: overlayConfigsResponse } = useSWR<{
    configs: {
      id: number;
      libraryId: string;
      libraryName: string;
      mediaType: 'movie' | 'show';
      enabledOverlays: {
        templateId: number;
        enabled: boolean;
        layerOrder: number;
      }[];
    }[];
  }>('/api/v1/overlay-library-configs');
  const overlayConfigs = overlayConfigsResponse?.configs || [];

  // Fetch settings to check if placeholder root folders are configured
  const { data: settingsData } = useSWR<{
    placeholderMovieRootFolders?: Record<string, string>;
    placeholderTVRootFolders?: Record<string, string>;
    skipYoutubeTrailerDownloads?: boolean;
  }>('/api/v1/settings/main');

  // Fetch Trakt settings for preset filtering
  const { data: traktSettings } = useSWR<{
    clientId?: string;
    apiKey?: string;
  }>('/api/v1/settings/trakt');

  // Check if youtube-cookies.txt file exists
  const { data: youtubeCookiesStatus } = useSWR<{
    exists: boolean;
    valid: boolean;
  }>('/api/v1/settings/youtube-cookies-status');

  // Fetch Plex users for target user dropdown (server owner + all shared users)
  const { data: plexUsers } = useSWR<
    {
      id: string;
      title: string;
      username: string;
      email: string;
      thumb: string;
    }[]
  >('/api/v1/settings/plex/users?all=true');

  // State for storing fetched titles and detected media types
  const [fetchedTitles, setFetchedTitles] = useState<{
    trakt?: string;
    tmdb?: string;
    imdb?: string;
    letterboxd?: string;
    mdblist?: string;
    tvdb?: string;
    anilist?: string;
  }>({});

  const [detectedMediaTypes, setDetectedMediaTypes] = useState<{
    trakt?: 'movie' | 'tv' | 'both' | 'mixed';
    tmdb?: 'movie' | 'tv' | 'both' | 'mixed';
    imdb?: 'movie' | 'tv' | 'both' | 'mixed';
    letterboxd?: 'movie' | 'tv' | 'both' | 'mixed';
    mdblist?: 'movie' | 'tv' | 'both' | 'mixed';
    tvdb?: 'movie' | 'tv' | 'both' | 'mixed';
    anilist?: 'movie' | 'tv' | 'both' | 'mixed';
  }>({});

  const [, setFetchingTitle] = useState<{
    trakt?: boolean;
    tmdb?: boolean;
    imdb?: boolean;
    letterboxd?: boolean;
    mdblist?: boolean;
    tvdb?: boolean;
    anilist?: boolean;
  }>({});

  const [titleFetchProgress, setTitleFetchProgress] = useState<{
    trakt?: string;
    tmdb?: string;
    imdb?: string;
    letterboxd?: string;
    mdblist?: string;
    tvdb?: string;
    anilist?: string;
  }>({});

  // State for confirmation - MUST be before any early returns to avoid React Hooks violation
  const [unlinkConfirmState, setUnlinkConfirmState] = useState(false);
  const [linkConfirmState, setLinkConfirmState] = useState(false);

  // State for preview modal
  const [showPreview, setShowPreview] = useState(false);
  const [showPlaceholderFilters, setShowPlaceholderFilters] = useState(
    () =>
      !!(
        (config as CollectionFormConfig).placeholderMinimumYear ||
        (config as CollectionFormConfig).placeholderMinimumImdbRating ||
        (config as CollectionFormConfig)
          .placeholderMinimumRottenTomatoesRating ||
        (config as CollectionFormConfig)
          .placeholderMinimumRottenTomatoesAudienceRating ||
        (config as CollectionFormConfig).placeholderFilterSettings
      )
  );

  // Generate tooltip showing which other items will be affected - MUST be before early returns
  const linkingTooltip = useMemo(() => {
    if (!config) return undefined;

    const isHub =
      config.collectionType === 'default_plex_hub' ||
      (config as CollectionFormConfig).configType === 'hub';
    const isPreExisting =
      config.collectionType === 'pre_existing' ||
      (config as CollectionFormConfig).configType === 'preExisting';
    const isCollection = !isHub && !isPreExisting;
    const isLinked = Boolean(config.isLinked && !config.isUnlinked);

    if (isLinked) {
      // Unlink button - show what will be unlinked
      if (isHub && allHubConfigs) {
        const hubConfig = config as PlexHubConfig;
        const linkedHubs = allHubConfigs.filter(
          (h: PlexHubConfig) =>
            h.linkId === config.linkId && h.isLinked && h.id !== config.id
        );
        if (linkedHubs.length > 0) {
          const currentHubText = `${hubConfig.name} (${hubConfig.libraryName})`;
          const otherHubsText = linkedHubs
            .map((h) => `${h.name} (${h.libraryName})`)
            .join('\n');
          return `Will unlink ${
            linkedHubs.length + 1
          } hubs:\n${currentHubText}\n${otherHubsText}`;
        }
      } else if (isCollection && allCollectionConfigs) {
        const collectionConfig = config as CollectionFormConfig;
        const linkedCollections = allCollectionConfigs.filter(
          (c: CollectionFormConfig) =>
            c.type === collectionConfig.type &&
            c.subtype === collectionConfig.subtype &&
            c.linkId === collectionConfig.linkId &&
            c.isLinked &&
            c.id !== collectionConfig.id
        );
        if (linkedCollections.length > 0) {
          const currentLibName =
            libraries?.find((lib) => lib.key === collectionConfig.libraryId)
              ?.name || 'Unknown';
          const currentText = `${config.name} (${currentLibName})`;
          const otherTexts = linkedCollections
            .map((c) => {
              const libName =
                libraries?.find((lib) => lib.key === c.libraryId)?.name ||
                'Unknown';
              return `${c.name} (${libName})`;
            })
            .join('\n');
          return `Will unlink ${
            linkedCollections.length + 1
          } collections:\n${currentText}\n${otherTexts}`;
        }
      }
    } else if (config.linkId) {
      // Check if can link
      if (isHub && allHubConfigs) {
        const hubConfig = config as PlexHubConfig;
        const eligibleHubs = allHubConfigs.filter(
          (h: PlexHubConfig) =>
            h.linkId !== undefined &&
            h.linkId === config.linkId &&
            h.id !== config.id &&
            !h.isLinked
        );
        if (eligibleHubs.length > 0) {
          const currentHubText = `${hubConfig.name} (${hubConfig.libraryName})`;
          const otherHubsText = eligibleHubs
            .map((h) => `${h.name} (${h.libraryName})`)
            .join('\n');
          return `Will link ${
            eligibleHubs.length + 1
          } hubs:\n${currentHubText}\n${otherHubsText}`;
        }
      } else if (isCollection && allCollectionConfigs) {
        const collectionConfig = config as CollectionFormConfig;
        const eligibleCollections = allCollectionConfigs.filter(
          (c: CollectionFormConfig) =>
            c.type === collectionConfig.type &&
            c.subtype === collectionConfig.subtype &&
            c.linkId !== undefined &&
            c.linkId === collectionConfig.linkId &&
            !c.isLinked &&
            c.id !== collectionConfig.id
        );
        if (eligibleCollections.length > 0) {
          const currentLibName =
            libraries?.find((lib) => lib.key === collectionConfig.libraryId)
              ?.name || 'Unknown';
          const currentText = `${config.name} (${currentLibName})`;
          const otherTexts = eligibleCollections
            .map((c) => {
              const libName =
                libraries?.find((lib) => lib.key === c.libraryId)?.name ||
                'Unknown';
              return `${c.name} (${libName})`;
            })
            .join('\n');
          return `Will link ${
            eligibleCollections.length + 1
          } collections:\n${currentText}\n${otherTexts}`;
        }
      }
    }
    return undefined;
  }, [config, allHubConfigs, allCollectionConfigs, libraries]);

  // Validation schema for collections, hubs, and pre-existing configs
  const CollectionFormConfigSchema = Yup.object().shape({
    // Only validate type/subtype for full collections, not hubs/pre-existing
    type: Yup.string().when(['hubIdentifier', 'collectionType'], {
      is: (hubIdentifier: string, collectionType: string) =>
        !hubIdentifier &&
        collectionType !== 'default_plex_hub' &&
        collectionType !== 'pre_existing', // Only required if not a hub or pre-existing
      then: (schema) =>
        schema.required(
          intl.formatMessage(messages.validationCollectionTypeRequired)
        ),
      otherwise: (schema) => schema,
    }),
    subtype: Yup.string().when(['hubIdentifier', 'collectionType', 'type'], {
      is: (hubIdentifier: string, collectionType: string, type?: string) =>
        !hubIdentifier &&
        collectionType !== 'default_plex_hub' &&
        collectionType !== 'pre_existing' &&
        !!type &&
        type !== 'multi-source' &&
        type !== 'radarrtag' &&
        type !== 'sonarrtag', // Only required if not a hub, pre-existing, multi-source, or tag-based
      then: (schema) =>
        schema.required(
          intl.formatMessage(messages.validationCollectionSubtypeRequired)
        ),
      otherwise: (schema) => schema.notRequired(),
    }),
    personMinimumItems: Yup.number()
      .transform((value, originalValue) => {
        if (
          originalValue === null ||
          originalValue === undefined ||
          originalValue === ''
        ) {
          return undefined;
        }
        return Number.isNaN(value) ? undefined : value;
      })
      .when(['type', 'subtype'], {
        is: (type?: string, subtype?: string) =>
          type === 'plex' && (subtype === 'actors' || subtype === 'directors'),
        then: (schema) =>
          schema
            .required(
              intl.formatMessage(messages.validationPersonMinimumItemsRequired)
            )
            .min(
              2,
              intl.formatMessage(messages.validationPersonMinimumItemsMin)
            ),
        otherwise: (schema) => schema.notRequired(),
      }),
    franchiseMinimumItems: Yup.number()
      .transform((value, originalValue) => {
        if (
          originalValue === null ||
          originalValue === undefined ||
          originalValue === ''
        ) {
          return undefined;
        }
        return Number.isNaN(value) ? undefined : value;
      })
      .when(['type', 'subtype'], {
        is: (type?: string, subtype?: string) =>
          type === 'tmdb' && subtype === 'auto_franchise',
        then: (schema) =>
          schema
            .required(
              intl.formatMessage(
                messages.validationFranchiseMinimumItemsRequired
              )
            )
            .integer(
              intl.formatMessage(messages.validationFranchiseMinimumItemsMin)
            )
            .min(
              1,
              intl.formatMessage(messages.validationFranchiseMinimumItemsMin)
            ),
        otherwise: (schema) => schema.notRequired(),
      }),
    useSeparator: Yup.boolean(),
    separatorTitle: Yup.string()
      .transform((value) => value?.trim())
      .when(['type', 'subtype', 'useSeparator'], {
        is: (type?: string, subtype?: string, useSeparator?: boolean) =>
          type === 'plex' &&
          (subtype === 'separator' ||
            (useSeparator === true &&
              (subtype === 'actors' ||
                subtype === 'directors' ||
                isLibraryEssentialsPattern(type, subtype)))),
        then: (schema) =>
          schema
            .required(
              intl.formatMessage(messages.validationSeparatorTitleRequired)
            )
            .min(2, intl.formatMessage(messages.validationSeparatorTitleMin)),
        otherwise: (schema) => schema.notRequired(),
      }),
    plexLabel: Yup.string()
      .transform((value) => value?.trim())
      .when(['type', 'subtype'], {
        is: (type?: string, subtype?: string) =>
          type === 'plex' && subtype === 'label',
        then: (schema) =>
          schema.required(
            intl.formatMessage(messages.validationPlexLabelRequired)
          ),
        otherwise: (schema) => schema.notRequired(),
      }),

    // Handle both libraryIds (collections) and libraryId (hubs/pre-existing)
    libraryIds: Yup.array()
      .of(Yup.string())
      .when('libraryId', {
        is: (libraryId: string) => !libraryId, // Only required if no single libraryId
        then: (schema) =>
          schema
            .min(1, intl.formatMessage(messages.validationLibraryMin))
            .required(intl.formatMessage(messages.validationLibraryRequired)),
        otherwise: (schema) => schema,
      }),
    libraryId: Yup.string(), // Allow single libraryId for hubs/pre-existing
    radarrInstanceId: Yup.number()
      .transform((value, originalValue) =>
        originalValue === null || originalValue === ''
          ? undefined
          : Number.isNaN(value)
          ? undefined
          : value
      )
      .nullable()
      .when('type', {
        is: 'radarrtag',
        then: (schema) =>
          schema
            .typeError('Radarr instance is required')
            .required(
              intl.formatMessage(messages.validationRadarrInstanceRequired)
            ),
        otherwise: (schema) => schema,
      }),
    radarrTagId: Yup.number()
      .transform((value, originalValue) =>
        originalValue === null || originalValue === ''
          ? undefined
          : Number.isNaN(value)
          ? undefined
          : value
      )
      .nullable()
      .when('type', {
        is: 'radarrtag',
        then: (schema) =>
          schema
            .typeError('Radarr tag is required')
            .required(intl.formatMessage(messages.validationRadarrTagRequired)),
        otherwise: (schema) => schema,
      }),
    sonarrInstanceId: Yup.number()
      .transform((value, originalValue) =>
        originalValue === null || originalValue === ''
          ? undefined
          : Number.isNaN(value)
          ? undefined
          : value
      )
      .nullable()
      .when('type', {
        is: 'sonarrtag',
        then: (schema) =>
          schema
            .typeError('Sonarr instance is required')
            .required(
              intl.formatMessage(messages.validationSonarrInstanceRequired)
            ),
        otherwise: (schema) => schema,
      }),
    sonarrTagId: Yup.number()
      .transform((value, originalValue) =>
        originalValue === null || originalValue === ''
          ? undefined
          : Number.isNaN(value)
          ? undefined
          : value
      )
      .nullable()
      .when('type', {
        is: 'sonarrtag',
        then: (schema) =>
          schema
            .typeError('Sonarr tag is required')
            .required(intl.formatMessage(messages.validationSonarrTagRequired)),
        otherwise: (schema) => schema,
      }),
    // Template validation - only check when it exists
    template: Yup.string().test(
      'not-fetch-title',
      'Please validate the URL first',
      (value) => !value || value !== 'fetch-title'
    ),

    // Custom template validations - conditional based on selected libraries
    customMovieTemplate: Yup.string().when(['template', 'libraryIds'], {
      is: (template: string, libraryIds: string[]) => {
        if (template !== 'custom') return false;
        // Check if any selected library is a movie library
        return libraryIds?.some((libraryId: string) => {
          const library = libraries?.find((lib) => lib.key === libraryId);
          return library?.type === 'movie';
        });
      },
      then: (schema) =>
        schema.required(
          intl.formatMessage(messages.validationMovieTemplateRequired)
        ),
      otherwise: (schema) => schema,
    }),

    customTVTemplate: Yup.string().when(['template', 'libraryIds'], {
      is: (template: string, libraryIds: string[]) => {
        if (template !== 'custom') return false;
        // Check if any selected library is a TV library
        return libraryIds?.some((libraryId: string) => {
          const library = libraries?.find((lib) => lib.key === libraryId);
          return library?.type === 'show';
        });
      },
      then: (schema) =>
        schema.required(
          intl.formatMessage(messages.validationTvTemplateRequired)
        ),
      otherwise: (schema) => schema,
    }),

    customDays: Yup.number().when('type', {
      is: 'tautulli',
      then: (schema) =>
        schema
          .required(intl.formatMessage(messages.validationCustomDaysRequired))
          .min(1, intl.formatMessage(messages.validationCustomDaysMin))
          .max(365, intl.formatMessage(messages.validationCustomDaysMax)),
      otherwise: (schema) => schema,
    }),

    ...placeholderWindowSchemas({
      daysAheadMin: intl.formatMessage(messages.validationComingSoonDaysMin),
      daysAheadMax: intl.formatMessage(messages.validationComingSoonDaysMax),
      releasedDaysMin: intl.formatMessage(
        messages.validationComingSoonReleasedDaysMin
      ),
      releasedDaysMax: intl.formatMessage(
        messages.validationComingSoonReleasedDaysMax
      ),
    }),

    traktCustomListUrl: Yup.string().when(['type', 'subtype'], {
      is: (type: string, subtype: string) =>
        type === 'trakt' && subtype === 'custom',
      then: (schema) =>
        schema
          .required(intl.formatMessage(messages.validationTraktUrlRequired))
          .matches(
            /(?:app\.)?trakt\.tv\/(users\/[^/]+\/lists\/[^/?]+|lists\/official\/[^/?]+)/,
            intl.formatMessage(messages.validationTraktUrlInvalid)
          ),
      otherwise: (schema) => schema,
    }),

    tmdbCustomCollectionUrl: Yup.string().when(['type', 'subtype'], {
      is: (type: string, subtype: string) =>
        type === 'tmdb' && subtype === 'custom',
      then: (schema) =>
        schema
          .required(intl.formatMessage(messages.validationTmdbUrlRequired))
          .matches(
            /themoviedb\.org\/(collection\/\d+|list\/\d+|network\/\d+|company\/\d+(?:-[^/]+)?\/(?:movie|tv))/,
            intl.formatMessage(messages.validationTmdbUrlInvalid)
          ),
      otherwise: (schema) => schema,
    }),

    imdbCustomListUrl: Yup.string().when(['type', 'subtype'], {
      is: (type: string, subtype: string) =>
        type === 'imdb' && subtype === 'custom',
      then: (schema) =>
        schema
          .required(intl.formatMessage(messages.validationImdbUrlRequired))
          .matches(
            /(imdb\.com\/list\/ls\d+|imdb\.com\/user\/ur\d+\/watchlist)/,
            intl.formatMessage(messages.validationImdbUrlInvalid)
          ),
      otherwise: (schema) => schema,
    }),

    letterboxdCustomListUrl: Yup.string().when(['type', 'subtype'], {
      is: (type: string, subtype: string) =>
        type === 'letterboxd' && subtype === 'custom',
      then: (schema) =>
        schema
          .required(
            intl.formatMessage(messages.validationLetterboxdUrlRequired)
          )
          .matches(
            /letterboxd\.com\/[^/]+\/(list\/[^/?]+|films\/.*)/,
            intl.formatMessage(messages.validationLetterboxdUrlInvalid)
          ),
      otherwise: (schema) =>
        schema.when(['type', 'subtype'], {
          is: (type: string, subtype: string) =>
            type === 'letterboxd' && subtype === 'watchlist',
          then: (schema) =>
            schema
              .required(
                intl.formatMessage(
                  messages.validationLetterboxdWatchlistUrlRequired
                )
              )
              .matches(
                /letterboxd\.com\/[^/]+\/watchlist\/?/,
                intl.formatMessage(
                  messages.validationLetterboxdWatchlistUrlInvalid
                )
              ),
          otherwise: (schema) => schema,
        }),
    }),

    anilistCustomListUrl: Yup.string().when(['type', 'subtype'], {
      is: (type: string, subtype: string) =>
        type === 'anilist' && subtype === 'custom',
      then: (schema) =>
        schema
          .required(intl.formatMessage(messages.validationAnilistUrlRequired))
          .matches(
            /anilist\.co\/(?:user\/[^/]+\/(?:animelist|list)\/[^/?]+|search\/anime(?:\/[^/?]+)?)\/?(?:[?#].*)?$/,
            intl.formatMessage(messages.validationAnilistUrlInvalid)
          ),
      otherwise: (schema) => schema,
    }),

    maxItems: Yup.number()
      .min(1, intl.formatMessage(messages.validationMaxItemsMin))
      .max(9999, intl.formatMessage(messages.validationMaxItemsMax)),

    minimumPlays: Yup.number()
      .min(1, intl.formatMessage(messages.validationMinimumPlaysMin))
      .max(100, intl.formatMessage(messages.validationMinimumPlaysMax))
      .when('type', {
        is: 'tautulli',
        then: (schema) =>
          schema.required(
            intl.formatMessage(messages.validationMinimumPlaysRequired)
          ),
        otherwise: (schema) => schema.notRequired(),
      }),

    maxSeasonsToRequest: Yup.number().when('searchMissingTV', {
      is: (searchMissingTV: boolean) => searchMissingTV,
      then: (schema) =>
        schema
          .min(0, intl.formatMessage(messages.validationMaxSeasonsMin))
          .max(50, intl.formatMessage(messages.validationMaxSeasonsMax)),
      otherwise: (schema) => schema,
    }),

    seasonsPerShowLimit: Yup.number().when('searchMissingTV', {
      is: (searchMissingTV: boolean) => searchMissingTV,
      then: (schema) =>
        schema
          .min(0, intl.formatMessage(messages.validationSeasonsPerShowMin))
          .max(50, intl.formatMessage(messages.validationSeasonsPerShowMax)),
      otherwise: (schema) => schema,
    }),

    // Visibility configuration - no validation required, any combination is valid
    visibilityConfig: Yup.object().shape({
      usersHome: Yup.boolean(),
      serverOwnerHome: Yup.boolean(),
      libraryRecommended: Yup.boolean(),
    }),

    // Time restriction validation
    timeRestriction: Yup.object()
      .shape({
        alwaysActive: Yup.boolean(),
        removeFromPlexWhenInactive: Yup.boolean(),
        inactiveVisibilityConfig: Yup.object().shape({
          usersHome: Yup.boolean(),
          serverOwnerHome: Yup.boolean(),
          libraryRecommended: Yup.boolean(),
        }),
      })
      .test(
        'time-restriction-date-ranges',
        DATE_RANGE_ERROR,
        (value) => !getTimeRestrictionErrors(value).dateRanges
      )
      .test(
        'time-restriction-days',
        NO_DAY_ERROR,
        (value) => !getTimeRestrictionErrors(value).weeklySchedule
      ),

    // Custom sync schedule validation
    customSyncSchedule: Yup.object().shape({
      enabled: Yup.boolean(),
      scheduleType: Yup.string().oneOf(['preset', 'custom']),
      intervalHours: Yup.number().min(0.1),
      preset: Yup.string(),
      customCron: Yup.string(),
      startNow: Yup.boolean(),
      startDate: Yup.string().when(['enabled', 'scheduleType', 'startNow'], {
        is: (enabled?: boolean, scheduleType?: string, startNow?: boolean) =>
          !!enabled && scheduleType === 'preset' && !startNow,
        then: (schema) =>
          schema
            .required(intl.formatMessage(messages.validationStartDateRequired))
            .matches(
              /^(0[1-9]|[12][0-9]|3[01])-(0[1-9]|1[0-2])$/,
              'Invalid date format (DD-MM)'
            )
            .test(
              'real-date',
              intl.formatMessage(messages.validationStartDateReal),
              (value) => isRealDayMonth(value)
            ),
        otherwise: (schema) =>
          schema.matches(/^(0[1-9]|[12][0-9]|3[01])-(0[1-9]|1[0-2])$/, {
            message: 'Invalid date format (DD-MM)',
            excludeEmptyString: true,
          }),
      }),
      startTime: Yup.string().when(['enabled', 'scheduleType', 'startNow'], {
        is: (enabled?: boolean, scheduleType?: string, startNow?: boolean) =>
          !!enabled && scheduleType === 'preset' && !startNow,
        then: (schema) =>
          schema
            .required(intl.formatMessage(messages.validationStartTimeRequired))
            .matches(
              /^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/,
              'Invalid time format (HH:MM)'
            ),
        otherwise: (schema) =>
          schema.matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/, {
            message: 'Invalid time format (HH:MM)',
            excludeEmptyString: true,
          }),
      }),
      firstSyncAt: Yup.string(),
    }),

    // Direct download field validation
    downloadMode: Yup.string().oneOf(['overseerr', 'direct']),
    directDownloadRadarrServerId: Yup.number().integer().min(0),
    directDownloadRadarrProfileId: Yup.number().positive().integer(),
    directDownloadRadarrRootFolder: Yup.string(),
    directDownloadRadarrTags: Yup.array().of(Yup.number().integer()),
    directDownloadRadarrMonitor: Yup.boolean(),
    directDownloadRadarrSearchOnAdd: Yup.boolean(),
    directDownloadSonarrServerId: Yup.number().integer().min(0),
    directDownloadSonarrProfileId: Yup.number().positive().integer(),
    directDownloadSonarrRootFolder: Yup.string(),
    directDownloadSonarrTags: Yup.array().of(Yup.number().integer()),
    directDownloadSonarrMonitor: Yup.boolean(),
    directDownloadSonarrMonitorType: Yup.string().oneOf([
      '',
      'all',
      'future',
      'missing',
      'existing',
      'recent',
      'pilot',
      'firstSeason',
      'lastSeason',
      'none',
    ]),
    directDownloadSonarrSearchOnAdd: Yup.boolean(),
    overseerrRadarrServerId: Yup.number().integer().min(0),
    overseerrRadarrProfileId: Yup.number().positive().integer(),
    overseerrRadarrRootFolder: Yup.string(),
    overseerrRadarrTags: Yup.array().of(Yup.number().integer()),
    overseerrSonarrServerId: Yup.number().integer().min(0),
    overseerrSonarrProfileId: Yup.number().positive().integer(),
    overseerrSonarrRootFolder: Yup.string(),
    overseerrSonarrTags: Yup.array().of(Yup.number().integer()),

    // Multi-source field validation
    isMultiSource: Yup.boolean(),
    // Smart collection validation
    showUnwatchedOnly: Yup.boolean(),
    filterUnwatched: Yup.boolean(),
    smartCollectionSort: Yup.object()
      .shape({
        value: Yup.string(),
        label: Yup.string(),
      })
      .nullable(),
    sources: Yup.array().of(
      Yup.object().shape({
        id: Yup.string().required(
          intl.formatMessage(messages.validationSourceIdRequired)
        ),
        type: Yup.string().required(
          intl.formatMessage(messages.validationSourceTypeRequired)
        ),
        subtype: Yup.string(),
        customUrl: Yup.string(),
        timePeriod: Yup.string().oneOf(['daily', 'weekly', 'monthly', 'all']),
        priority: Yup.number().required(
          intl.formatMessage(messages.validationSourcePriorityRequired)
        ),
        isExpanded: Yup.boolean(),
        customDays: Yup.number().min(1).max(365),
        minimumPlays: Yup.number().min(1).max(100),
        networksCountry: Yup.string(),
      })
    ),
    combineMode: Yup.string().oneOf([
      'interleaved',
      'list_order',
      'randomised',
      'cycle_lists',
    ]),
  });

  // Safety check for undefined config
  if (!config || rotationLoading) {
    return null;
  }

  // Determine config type for form adaptation using collectionType or configType
  const isHub =
    config.collectionType === 'default_plex_hub' ||
    (config as CollectionFormConfig).configType === 'hub';
  const isPreExisting =
    config.collectionType === 'pre_existing' ||
    (config as CollectionFormConfig).configType === 'preExisting';
  const isCollection = !isHub && !isPreExisting; // Regular Agregarr collections

  // Agregarr's default sort title for this collection's current position. Used
  // to pre-fill the (editable) Sort Title field and to tell an untouched
  // default apart from a real manual override on save. Applies to Agregarr and
  // pre-existing collections (not default Plex hubs). Positional encoding
  // needs only this collection's own sortOrderLibrary, so collection and
  // pre-existing configs are computed identically — no peer list required.
  const agregarrSortTitle =
    isCollection || isPreExisting
      ? computeAgregarrSortTitle(config as CollectionFormConfig, articleMode)
      : '';

  // Reported under the field, never inside it - see plexSetSortTitle.
  const plexEditedSortTitle =
    isCollection || isPreExisting
      ? plexSetSortTitle(config as CollectionFormConfig, articleMode)
      : undefined;

  // Sort Title follows the same availability as drag-and-drop: shown in the
  // Library, Home, and Recommended tabs, but hidden for Recommended items whose
  // ordering is controlled in the Home tab (home-visible) — exactly where drag
  // is locked. Callers that pass no activeTab (e.g. All Collections) hide it.
  const sortTitleVisibilityConfig = (config as CollectionFormConfig)
    .visibilityConfig;
  const showSortTitleField =
    (activeTab === 'library' ||
      activeTab === 'home' ||
      activeTab === 'recommended') &&
    !(
      activeTab === 'recommended' &&
      (sortTitleVisibilityConfig?.usersHome ||
        sortTitleVisibilityConfig?.serverOwnerHome)
    );

  // Use unified linking approach - check if actively linked
  // If isUnlinked is true, treat as NOT linked (available for re-linking)
  const isLinked = Boolean(config.isLinked && !config.isUnlinked);

  // Determine if this config can be linked (for showing link button)
  // Only show link button for existing configs that are unlinked but could be linked
  const canLink = (() => {
    if (!config.name || isLinked || isPreExisting) return false;

    if (isHub) {
      // For hubs: check if there are other unlinked hubs with same linkId
      // Include hubs with isUnlinked flag - those can be relinked!
      if (!allHubConfigs) return false;
      // Must have valid linkId to be linkable (prevent undefined === undefined)
      if (config.linkId === undefined) return false;
      const eligibleHubs = allHubConfigs.filter(
        (h: PlexHubConfig) =>
          h.linkId !== undefined && // Must have valid linkId
          h.linkId === config.linkId &&
          h.id !== config.id &&
          !h.isLinked
        // Note: We don't exclude isUnlinked hubs - they can be relinked
      );
      return eligibleHubs.length > 0;
    } else if (isCollection) {
      // For collections: check if there are other unlinked collections with same type/subtype/linkId
      if (!allCollectionConfigs) return false;
      const collectionConfig = config as CollectionFormConfig;
      // Must have valid linkId to be linkable (prevent undefined === undefined)
      if (collectionConfig.linkId === undefined) return false;
      const eligibleCollections = allCollectionConfigs.filter(
        (c: CollectionFormConfig) =>
          c.type === collectionConfig.type &&
          c.subtype === collectionConfig.subtype &&
          c.linkId !== undefined && // Must have valid linkId
          c.linkId === collectionConfig.linkId &&
          !c.isLinked &&
          c.id !== collectionConfig.id
      );
      return eligibleCollections.length > 0;
    }

    return false;
  })();

  // Button handlers for link/unlink
  const handleUnlinkClick = () => {
    if (!unlinkConfirmState) {
      // First click - show confirmation state
      setUnlinkConfirmState(true);
    } else {
      // Second click - actually unlink
      if (onUnlink) {
        onUnlink(config);
        onCancel(); // Close the form after unlinking
      }
    }
  };

  const handleLinkClick = () => {
    if (!linkConfirmState) {
      // First click - show confirmation state
      setLinkConfirmState(true);
    } else {
      // Second click - actually link
      if (onLink) {
        onLink(config);
        onCancel(); // Close the form after linking
      }
    }
  };

  // Title fetching functions (SSE endpoints now handle media type detection)
  const fetchTraktTitle = async (
    url: string,
    setFieldValue?: (field: string, value: string) => void
  ) => {
    setFetchingTitle((prev) => ({ ...prev, trakt: true }));
    setTitleFetchProgress((prev) => ({ ...prev, trakt: undefined }));

    return new Promise<void>((resolve, reject) => {
      const eventSource = new EventSource(
        `/api/v1/collections/fetch-title?url=${encodeURIComponent(
          url
        )}&type=trakt`
      );

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.status === 'success') {
            // Success - update state and call callbacks
            if (data.title) {
              setFetchedTitles((prev) => ({ ...prev, trakt: data.title }));

              // Set initial media type from first 10 items if available
              if (data.mediaType) {
                setDetectedMediaTypes((prev) => ({
                  ...prev,
                  trakt: data.mediaType,
                }));
              }

              // Auto-select first template option when title is fetched
              if (setFieldValue) {
                setTimeout(() => {
                  setFieldValue('template', data.title);
                }, 100); // Small delay to ensure state is updated
              }

              // Note: SSE endpoint now analyzes 100 items and returns accurate media type
            }

            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, trakt: false }));
            setTitleFetchProgress((prev) => ({ ...prev, trakt: undefined }));
            resolve();
          } else if (data.status === 'error') {
            // Error - show toast and cleanup
            addToast(
              data.message ||
                intl.formatMessage(messages.failedFetchTraktTitle),
              {
                appearance: 'error',
                autoDismiss: true,
              }
            );
            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, trakt: false }));
            setTitleFetchProgress((prev) => ({ ...prev, trakt: undefined }));
            reject(new Error(data.message));
          } else {
            // Progress update
            setTitleFetchProgress((prev) => ({ ...prev, trakt: data.message }));
          }
        } catch (parseError) {
          addToast(intl.formatMessage(messages.failedParseResponse), {
            appearance: 'error',
            autoDismiss: true,
          });
          eventSource.close();
          setFetchingTitle((prev) => ({ ...prev, trakt: false }));
          setTitleFetchProgress((prev) => ({ ...prev, trakt: undefined }));
          reject(parseError);
        }
      };

      eventSource.onerror = () => {
        addToast(intl.formatMessage(messages.connectionErrorTrakt), {
          appearance: 'error',
          autoDismiss: true,
        });
        eventSource.close();
        setFetchingTitle((prev) => ({ ...prev, trakt: false }));
        setTitleFetchProgress((prev) => ({ ...prev, trakt: undefined }));
        reject(new Error(intl.formatMessage(messages.connectionError)));
      };
    });
  };

  const fetchTmdbTitle = async (
    url: string,
    setFieldValue?: (field: string, value: string) => void
  ) => {
    setFetchingTitle((prev) => ({ ...prev, tmdb: true }));
    setTitleFetchProgress((prev) => ({ ...prev, tmdb: undefined }));

    return new Promise<void>((resolve, reject) => {
      const eventSource = new EventSource(
        `/api/v1/collections/fetch-title?url=${encodeURIComponent(
          url
        )}&type=tmdb`
      );

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.status === 'success') {
            // Success - update state and call callbacks
            if (data.title) {
              setFetchedTitles((prev) => ({ ...prev, tmdb: data.title }));
              if (data.mediaType) {
                setDetectedMediaTypes((prev) => ({
                  ...prev,
                  tmdb: data.mediaType,
                }));
              }

              // Auto-select first template option when title is fetched
              if (setFieldValue) {
                setTimeout(() => {
                  setFieldValue('template', data.title);
                }, 100); // Small delay to ensure state is updated
              }
            }

            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, tmdb: false }));
            setTitleFetchProgress((prev) => ({ ...prev, tmdb: undefined }));
            resolve();
          } else if (data.status === 'error') {
            // Error - show toast and cleanup
            addToast(
              data.message || intl.formatMessage(messages.failedFetchTmdbTitle),
              {
                appearance: 'error',
                autoDismiss: true,
              }
            );
            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, tmdb: false }));
            setTitleFetchProgress((prev) => ({ ...prev, tmdb: undefined }));
            reject(new Error(data.message));
          } else {
            // Progress update
            setTitleFetchProgress((prev) => ({ ...prev, tmdb: data.message }));
          }
        } catch (parseError) {
          addToast(intl.formatMessage(messages.failedParseResponse), {
            appearance: 'error',
            autoDismiss: true,
          });
          eventSource.close();
          setFetchingTitle((prev) => ({ ...prev, tmdb: false }));
          setTitleFetchProgress((prev) => ({ ...prev, tmdb: undefined }));
          reject(parseError);
        }
      };

      eventSource.onerror = () => {
        addToast(intl.formatMessage(messages.connectionErrorTmdb), {
          appearance: 'error',
          autoDismiss: true,
        });
        eventSource.close();
        setFetchingTitle((prev) => ({ ...prev, tmdb: false }));
        setTitleFetchProgress((prev) => ({ ...prev, tmdb: undefined }));
        reject(new Error(intl.formatMessage(messages.connectionError)));
      };
    });
  };

  const fetchImdbTitle = async (
    url: string,
    setFieldValue?: (field: string, value: string) => void
  ) => {
    setFetchingTitle((prev) => ({ ...prev, imdb: true }));
    setTitleFetchProgress((prev) => ({ ...prev, imdb: undefined }));

    return new Promise<void>((resolve, reject) => {
      const eventSource = new EventSource(
        `/api/v1/collections/fetch-title?url=${encodeURIComponent(
          url
        )}&type=imdb`
      );

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.status === 'success') {
            // Success - update state and call callbacks
            if (data.title) {
              setFetchedTitles((prev) => ({ ...prev, imdb: data.title }));

              // Set initial media type if available
              if (data.mediaType) {
                setDetectedMediaTypes((prev) => ({
                  ...prev,
                  imdb: data.mediaType,
                }));
              }

              // Auto-select first template option when title is fetched
              if (setFieldValue) {
                setTimeout(() => {
                  setFieldValue('template', data.title);
                }, 100);
              }

              // Note: SSE endpoint now analyzes 100 items and returns accurate media type
            }

            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, imdb: false }));
            setTitleFetchProgress((prev) => ({ ...prev, imdb: undefined }));
            resolve();
          } else if (data.status === 'error') {
            // Error - show toast and cleanup
            addToast(
              data.message || intl.formatMessage(messages.failedFetchImdbTitle),
              {
                appearance: 'error',
                autoDismiss: true,
              }
            );
            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, imdb: false }));
            setTitleFetchProgress((prev) => ({ ...prev, imdb: undefined }));
            reject(new Error(data.message));
          } else {
            // Progress update
            setTitleFetchProgress((prev) => ({ ...prev, imdb: data.message }));
          }
        } catch (parseError) {
          addToast(intl.formatMessage(messages.failedParseResponse), {
            appearance: 'error',
            autoDismiss: true,
          });
          eventSource.close();
          setFetchingTitle((prev) => ({ ...prev, imdb: false }));
          setTitleFetchProgress((prev) => ({ ...prev, imdb: undefined }));
          reject(parseError);
        }
      };

      eventSource.onerror = () => {
        addToast(intl.formatMessage(messages.connectionErrorImdb), {
          appearance: 'error',
          autoDismiss: true,
        });
        eventSource.close();
        setFetchingTitle((prev) => ({ ...prev, imdb: false }));
        setTitleFetchProgress((prev) => ({ ...prev, imdb: undefined }));
        reject(new Error(intl.formatMessage(messages.connectionError)));
      };
    });
  };

  const fetchLetterboxdTitle = async (
    url: string,
    setFieldValue?: (field: string, value: string) => void
  ) => {
    setFetchingTitle((prev) => ({ ...prev, letterboxd: true }));
    setTitleFetchProgress((prev) => ({ ...prev, letterboxd: undefined }));

    return new Promise<void>((resolve, reject) => {
      const eventSource = new EventSource(
        `/api/v1/collections/fetch-title?url=${encodeURIComponent(
          url
        )}&type=letterboxd`
      );

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.status === 'success') {
            if (data.title) {
              setFetchedTitles((prev) => ({ ...prev, letterboxd: data.title }));
              if (data.mediaType) {
                setDetectedMediaTypes((prev) => ({
                  ...prev,
                  letterboxd: data.mediaType,
                }));
              }

              if (setFieldValue) {
                setTimeout(() => {
                  setFieldValue('template', data.title);
                }, 100);
              }
            }

            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, letterboxd: false }));
            setTitleFetchProgress((prev) => ({
              ...prev,
              letterboxd: undefined,
            }));
            resolve();
          } else if (data.status === 'error') {
            addToast(
              data.message ||
                intl.formatMessage(messages.failedFetchLetterboxdTitle),
              {
                appearance: 'error',
                autoDismiss: true,
              }
            );
            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, letterboxd: false }));
            setTitleFetchProgress((prev) => ({
              ...prev,
              letterboxd: undefined,
            }));
            reject(new Error(data.message));
          } else {
            setTitleFetchProgress((prev) => ({
              ...prev,
              letterboxd: data.message,
            }));
          }
        } catch (parseError) {
          addToast(intl.formatMessage(messages.failedParseResponse), {
            appearance: 'error',
            autoDismiss: true,
          });
          eventSource.close();
          setFetchingTitle((prev) => ({ ...prev, letterboxd: false }));
          setTitleFetchProgress((prev) => ({ ...prev, letterboxd: undefined }));
          reject(parseError);
        }
      };

      eventSource.onerror = () => {
        addToast(intl.formatMessage(messages.connectionErrorLetterboxd), {
          appearance: 'error',
          autoDismiss: true,
        });
        eventSource.close();
        setFetchingTitle((prev) => ({ ...prev, letterboxd: false }));
        setTitleFetchProgress((prev) => ({ ...prev, letterboxd: undefined }));
        reject(new Error(intl.formatMessage(messages.connectionError)));
      };
    });
  };

  const fetchMdblistTitle = async (
    url: string,
    setFieldValue?: (field: string, value: string) => void
  ) => {
    setFetchingTitle((prev) => ({ ...prev, mdblist: true }));
    setTitleFetchProgress((prev) => ({ ...prev, mdblist: undefined }));

    return new Promise<void>((resolve, reject) => {
      const eventSource = new EventSource(
        `/api/v1/collections/fetch-title?url=${encodeURIComponent(
          url
        )}&type=mdblist`
      );

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.status === 'success') {
            if (data.title) {
              setFetchedTitles((prev) => ({ ...prev, mdblist: data.title }));
              if (data.mediaType) {
                setDetectedMediaTypes((prev) => ({
                  ...prev,
                  mdblist: data.mediaType,
                }));
              }

              if (setFieldValue) {
                setTimeout(() => {
                  setFieldValue('template', data.title);
                }, 100);
              }
            }

            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, mdblist: false }));
            setTitleFetchProgress((prev) => ({ ...prev, mdblist: undefined }));
            resolve();
          } else if (data.status === 'error') {
            addToast(
              data.message ||
                intl.formatMessage(messages.failedFetchMdblistTitle),
              {
                appearance: 'error',
                autoDismiss: true,
              }
            );
            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, mdblist: false }));
            setTitleFetchProgress((prev) => ({ ...prev, mdblist: undefined }));
            reject(new Error(data.message));
          } else {
            setTitleFetchProgress((prev) => ({
              ...prev,
              mdblist: data.message,
            }));
          }
        } catch (parseError) {
          addToast(intl.formatMessage(messages.failedParseResponse), {
            appearance: 'error',
            autoDismiss: true,
          });
          eventSource.close();
          setFetchingTitle((prev) => ({ ...prev, mdblist: false }));
          setTitleFetchProgress((prev) => ({ ...prev, mdblist: undefined }));
          reject(parseError);
        }
      };

      eventSource.onerror = () => {
        addToast(intl.formatMessage(messages.connectionErrorMdblist), {
          appearance: 'error',
          autoDismiss: true,
        });
        eventSource.close();
        setFetchingTitle((prev) => ({ ...prev, mdblist: false }));
        setTitleFetchProgress((prev) => ({ ...prev, mdblist: undefined }));
        reject(new Error(intl.formatMessage(messages.connectionError)));
      };
    });
  };

  const fetchTvdbTitle = async (
    url: string,
    setFieldValue?: (field: string, value: string) => void
  ) => {
    setFetchingTitle((prev) => ({ ...prev, tvdb: true }));
    setTitleFetchProgress((prev) => ({ ...prev, tvdb: undefined }));

    return new Promise<void>((resolve, reject) => {
      const eventSource = new EventSource(
        `/api/v1/collections/fetch-title?url=${encodeURIComponent(
          url
        )}&type=tvdb`
      );

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.status === 'success') {
            if (data.title) {
              setFetchedTitles((prev) => ({ ...prev, tvdb: data.title }));
              if (data.mediaType) {
                setDetectedMediaTypes((prev) => ({
                  ...prev,
                  tvdb: data.mediaType,
                }));
              }

              if (setFieldValue) {
                setTimeout(() => {
                  setFieldValue('template', data.title);
                }, 100);
              }
            }

            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, tvdb: false }));
            setTitleFetchProgress((prev) => ({ ...prev, tvdb: undefined }));
            resolve();
          } else if (data.status === 'error') {
            addToast(
              data.message || intl.formatMessage(messages.failedFetchTvdbTitle),
              {
                appearance: 'error',
                autoDismiss: true,
              }
            );
            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, tvdb: false }));
            setTitleFetchProgress((prev) => ({ ...prev, tvdb: undefined }));
            reject(new Error(data.message));
          } else {
            setTitleFetchProgress((prev) => ({
              ...prev,
              tvdb: data.message,
            }));
          }
        } catch (parseError) {
          addToast(intl.formatMessage(messages.failedParseResponse), {
            appearance: 'error',
            autoDismiss: true,
          });
          eventSource.close();
          setFetchingTitle((prev) => ({ ...prev, tvdb: false }));
          setTitleFetchProgress((prev) => ({ ...prev, tvdb: undefined }));
          reject(parseError);
        }
      };

      eventSource.onerror = () => {
        addToast(intl.formatMessage(messages.connectionErrorTvdb), {
          appearance: 'error',
          autoDismiss: true,
        });
        eventSource.close();
        setFetchingTitle((prev) => ({ ...prev, tvdb: false }));
        setTitleFetchProgress((prev) => ({ ...prev, tvdb: undefined }));
        reject(new Error(intl.formatMessage(messages.connectionError)));
      };
    });
  };

  const fetchAnilistTitle = async (
    url: string,
    setFieldValue?: (field: string, value: string) => void
  ) => {
    setFetchingTitle((prev) => ({ ...prev, anilist: true }));
    setTitleFetchProgress((prev) => ({ ...prev, anilist: undefined }));

    return new Promise<void>((resolve, reject) => {
      const eventSource = new EventSource(
        `/api/v1/collections/fetch-title?url=${encodeURIComponent(
          url
        )}&type=anilist`
      );

      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.status === 'success') {
            if (data.title) {
              setFetchedTitles((prev) => ({ ...prev, anilist: data.title }));
              if (data.mediaType) {
                setDetectedMediaTypes((prev) => ({
                  ...prev,
                  anilist: data.mediaType,
                }));
              }

              if (setFieldValue) {
                setTimeout(() => {
                  setFieldValue('template', data.title);
                }, 100);
              }
            }

            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, anilist: false }));
            setTitleFetchProgress((prev) => ({ ...prev, anilist: undefined }));
            resolve();
          } else if (data.status === 'error') {
            addToast(
              data.message ||
                intl.formatMessage(messages.failedFetchAnilistTitle),
              {
                appearance: 'error',
                autoDismiss: true,
              }
            );
            eventSource.close();
            setFetchingTitle((prev) => ({ ...prev, anilist: false }));
            setTitleFetchProgress((prev) => ({ ...prev, anilist: undefined }));
            reject(new Error(data.message));
          } else {
            setTitleFetchProgress((prev) => ({
              ...prev,
              anilist: data.message,
            }));
          }
        } catch (parseError) {
          addToast(intl.formatMessage(messages.failedParseResponse), {
            appearance: 'error',
            autoDismiss: true,
          });
          eventSource.close();
          setFetchingTitle((prev) => ({ ...prev, anilist: false }));
          setTitleFetchProgress((prev) => ({ ...prev, anilist: undefined }));
          reject(parseError);
        }
      };

      eventSource.onerror = () => {
        addToast(intl.formatMessage(messages.connectionErrorAnilist), {
          appearance: 'error',
          autoDismiss: true,
        });
        eventSource.close();
        setFetchingTitle((prev) => ({ ...prev, anilist: false }));
        setTitleFetchProgress((prev) => ({ ...prev, anilist: undefined }));
        reject(new Error(intl.formatMessage(messages.connectionError)));
      };
    });
  };

  // getVisibilityOptions will be defined inside the Formik render function

  // Validation is now handled by Yup schema

  // handleSave is now handled by Formik onSubmit

  return (
    <Transition
      as="div"
      appear
      show
      enter="transition-opacity ease-in-out duration-300"
      enterFrom="opacity-0"
      enterTo="opacity-100"
      leave="transition-opacity ease-in-out duration-300"
      leaveFrom="opacity-100"
      leaveTo="opacity-0"
    >
      <Formik
        initialValues={{
          ...config,
          // Set clean defaults for new collections
          // Cast to CollectionFormConfig since we're creating CollectionFormConfig-compatible values
          type: (config as CollectionFormConfig).isMultiSource
            ? 'multi-source'
            : (config as CollectionFormConfig).type || undefined,
          // Parse compound subtypes (e.g., "played_daily" -> subtype: "played", timePeriod: "daily")
          ...(() => {
            const originalSubtype =
              (config as CollectionFormConfig).subtype || '';
            if (
              (config as CollectionFormConfig).type === 'trakt' &&
              ['played_', 'watched_', 'collected_', 'favorited_'].some(
                (prefix) => originalSubtype.startsWith(prefix)
              )
            ) {
              const parts = originalSubtype.split('_');
              if (parts.length === 2) {
                return {
                  subtype: parts[0],
                  timePeriod: parts[1] as
                    | 'daily'
                    | 'weekly'
                    | 'monthly'
                    | 'all',
                };
              }
            }
            return {
              subtype: originalSubtype,
              timePeriod: undefined,
            };
          })(),
          template:
            (config as CollectionFormConfig).template ||
            (() => {
              if (
                (config as CollectionFormConfig).type === 'plex' &&
                ((config as CollectionFormConfig).subtype === 'directors' ||
                  (config as CollectionFormConfig).subtype === 'actors')
              ) {
                return (config as CollectionFormConfig).subtype === 'actors'
                  ? '{actor}'
                  : '{director}';
              }
              if (
                isLibraryEssentialsPattern(
                  (config as CollectionFormConfig).type,
                  (config as CollectionFormConfig).subtype
                )
              ) {
                return '{value}';
              }
              return '';
            })(),
          libraryId: config.libraryId || undefined,
          libraryIds:
            (config as CollectionFormConfigForEditing).libraryIds ||
            (config.libraryId ? [config.libraryId] : []),
          libraryName: config.libraryName || undefined,
          libraryNames:
            (config as CollectionFormConfigForEditing).libraryNames ||
            (config.libraryName ? [config.libraryName] : []),
          maxItems: (config as CollectionFormConfig).maxItems || 50,
          minimumPlays: (config as CollectionFormConfig).minimumPlays || 3,
          customDays: (config as CollectionFormConfig).customDays || 30,
          // Placeholder settings - map old Coming Soon fields for backward compatibility
          ...placeholderInitialValues(config as CollectionFormConfig),
          personMinimumItems:
            (config as CollectionFormConfig).personMinimumItems ??
            ((config as CollectionFormConfig).type === 'plex' &&
            ((config as CollectionFormConfig).subtype === 'actors' ||
              (config as CollectionFormConfig).subtype === 'directors')
              ? 5
              : undefined),
          franchiseMinimumItems:
            (config as CollectionFormConfig).franchiseMinimumItems ??
            ((config as CollectionFormConfig).type === 'tmdb' &&
            (config as CollectionFormConfig).subtype === 'auto_franchise'
              ? 2
              : undefined),
          franchiseCountReleasedOnly:
            (config as CollectionFormConfig).franchiseCountReleasedOnly ??
            false,
          franchiseOverrides:
            (config as CollectionFormConfig).franchiseOverrides ?? undefined,
          useSeparator: (config as CollectionFormConfig).useSeparator ?? false,
          separatorTitle:
            (config as CollectionFormConfig).separatorTitle ||
            ((config as CollectionFormConfig).type === 'plex' &&
            ((config as CollectionFormConfig).subtype === 'actors' ||
              (config as CollectionFormConfig).subtype === 'directors')
              ? (config as CollectionFormConfig).subtype === 'actors'
                ? 'Actor Collections'
                : 'Director Collections'
              : ''),
          placeholderSkipEstimatedDates:
            (config as CollectionFormConfig).placeholderSkipEstimatedDates ??
            false,
          includeAllReleasedItems:
            (config as CollectionFormConfig).includeAllReleasedItems ?? true, // Default true for new configs
          applyOverlaysDuringSync:
            (config as CollectionFormConfig).applyOverlaysDuringSync ??
            (config as CollectionFormConfig).type === 'comingsoon', // Default true for Coming Soon
          // Download mode settings
          enableGrabMissingItems:
            ((config as CollectionFormConfig).searchMissingMovies ||
              (config as CollectionFormConfig).searchMissingTV) ??
            false,
          downloadMode:
            (config as CollectionFormConfig).downloadMode || undefined, // No default - user must choose
          searchMissingMovies:
            (config as CollectionFormConfig).searchMissingMovies ?? false,
          searchMissingTV:
            (config as CollectionFormConfig).searchMissingTV ?? false,
          autoApproveMovies:
            (config as CollectionFormConfig).autoApproveMovies ?? false,
          autoApproveTV:
            (config as CollectionFormConfig).autoApproveTV ?? false,
          maxSeasonsToRequest:
            (config as CollectionFormConfig).maxSeasonsToRequest ?? 0,
          seasonsPerShowLimit:
            (config as CollectionFormConfig).seasonsPerShowLimit ?? 0,
          maxPositionToProcess:
            (config as CollectionFormConfig).maxPositionToProcess ?? 0,
          minimumYear: (config as CollectionFormConfig).minimumYear || 0,
          minimumImdbRating:
            (config as CollectionFormConfig).minimumImdbRating || 0,
          minimumImdbVotes:
            (config as CollectionFormConfig).minimumImdbVotes || 0,
          minimumRuntime: (config as CollectionFormConfig).minimumRuntime || 0,
          minimumRottenTomatoesRating:
            (config as CollectionFormConfig).minimumRottenTomatoesRating || 0,
          minimumRottenTomatoesAudienceRating:
            (config as CollectionFormConfig)
              .minimumRottenTomatoesAudienceRating || 0,
          filterSettings: (config as CollectionFormConfig).filterSettings,
          // Placeholder filter settings (independent of auto-request filters)
          placeholderMinimumYear:
            (config as CollectionFormConfig).placeholderMinimumYear || 0,
          placeholderMinimumImdbRating:
            (config as CollectionFormConfig).placeholderMinimumImdbRating || 0,
          placeholderMinimumRottenTomatoesRating:
            (config as CollectionFormConfig)
              .placeholderMinimumRottenTomatoesRating || 0,
          placeholderMinimumRottenTomatoesAudienceRating:
            (config as CollectionFormConfig)
              .placeholderMinimumRottenTomatoesAudienceRating || 0,
          placeholderFilterSettings: (config as CollectionFormConfig)
            .placeholderFilterSettings,
          excludeFromCollections:
            (config as CollectionFormConfig).excludeFromCollections || [],
          excludeLabels: (config as CollectionFormConfig).excludeLabels || [],
          // Radarr/Sonarr tag configuration
          radarrInstanceId:
            (config as CollectionFormConfig).radarrInstanceId ?? undefined,
          sonarrInstanceId:
            (config as CollectionFormConfig).sonarrInstanceId ?? undefined,
          radarrTagId:
            (config as CollectionFormConfig).radarrTagId ?? undefined,
          sonarrTagId:
            (config as CollectionFormConfig).sonarrTagId ?? undefined,
          plexLabel: (config as CollectionFormConfig).plexLabel ?? undefined,
          // Coming Soon monitored server/tag filtering
          comingSoonRadarrServerId:
            (config as CollectionFormConfig).comingSoonRadarrServerId ??
            undefined,
          comingSoonSonarrServerId:
            (config as CollectionFormConfig).comingSoonSonarrServerId ??
            undefined,
          comingSoonFilterByTags:
            (config as CollectionFormConfig).comingSoonFilterByTags ?? false,
          comingSoonTagMode:
            (config as CollectionFormConfig).comingSoonTagMode ?? 'include',
          comingSoonRadarrTagIds:
            (config as CollectionFormConfig).comingSoonRadarrTagIds ?? [],
          comingSoonSonarrTagIds:
            (config as CollectionFormConfig).comingSoonSonarrTagIds ?? [],
          comingSoonRadarrRootFolder:
            (config as CollectionFormConfig).comingSoonRadarrRootFolder ??
            undefined,
          comingSoonSonarrRootFolder:
            (config as CollectionFormConfig).comingSoonSonarrRootFolder ??
            undefined,
          comingSoonIncludeMidSeason:
            (config as CollectionFormConfig).comingSoonIncludeMidSeason ??
            false,
          imdbSkipNewsLists:
            (config as CollectionFormConfig).imdbSkipNewsLists ?? false,
          // Direct download server selection
          directDownloadRadarrServerId:
            (config as CollectionFormConfig).directDownloadRadarrServerId ??
            undefined,
          directDownloadRadarrProfileId:
            (config as CollectionFormConfig).directDownloadRadarrProfileId ??
            undefined,
          directDownloadRadarrRootFolder:
            (config as CollectionFormConfig).directDownloadRadarrRootFolder ??
            undefined,
          directDownloadRadarrTags:
            (config as CollectionFormConfig).directDownloadRadarrTags ?? [],
          directDownloadRadarrMonitor: (config as CollectionFormConfig)
            .directDownloadRadarrMonitor,
          directDownloadRadarrSearchOnAdd: (config as CollectionFormConfig)
            .directDownloadRadarrSearchOnAdd,
          directDownloadSonarrServerId:
            (config as CollectionFormConfig).directDownloadSonarrServerId ??
            undefined,
          directDownloadSonarrProfileId:
            (config as CollectionFormConfig).directDownloadSonarrProfileId ??
            undefined,
          directDownloadSonarrRootFolder:
            (config as CollectionFormConfig).directDownloadSonarrRootFolder ??
            undefined,
          directDownloadSonarrTags:
            (config as CollectionFormConfig).directDownloadSonarrTags ?? [],
          directDownloadSonarrMonitor: (config as CollectionFormConfig)
            .directDownloadSonarrMonitor,
          directDownloadSonarrMonitorType:
            (config as CollectionFormConfig).directDownloadSonarrMonitorType ??
            '',
          directDownloadSonarrSearchOnAdd: (config as CollectionFormConfig)
            .directDownloadSonarrSearchOnAdd,
          overseerrRadarrServerId:
            (config as CollectionFormConfig).overseerrRadarrServerId ??
            undefined,
          overseerrRadarrProfileId:
            (config as CollectionFormConfig).overseerrRadarrProfileId ??
            undefined,
          overseerrRadarrRootFolder:
            (config as CollectionFormConfig).overseerrRadarrRootFolder ??
            undefined,
          overseerrRadarrTags:
            (config as CollectionFormConfig).overseerrRadarrTags ?? [],
          overseerrSonarrServerId:
            (config as CollectionFormConfig).overseerrSonarrServerId ??
            undefined,
          overseerrSonarrProfileId:
            (config as CollectionFormConfig).overseerrSonarrProfileId ??
            undefined,
          overseerrSonarrRootFolder:
            (config as CollectionFormConfig).overseerrSonarrRootFolder ??
            undefined,
          overseerrSonarrTags:
            (config as CollectionFormConfig).overseerrSonarrTags ?? [],
          visibilityConfig: {
            usersHome: config.visibilityConfig?.usersHome ?? false,
            serverOwnerHome: config.visibilityConfig?.serverOwnerHome ?? false,
            libraryRecommended:
              config.visibilityConfig?.libraryRecommended ?? false,
          },
          targetUserId: (config as CollectionFormConfig).targetUserId || '',
          targetUserLabel:
            (config as CollectionFormConfig).targetUserLabel || '',
          randomizeHomeOrder:
            (config as CollectionFormConfig).randomizeHomeOrder ?? false,
          collectionSuffixMode:
            (config as PreExistingCollectionConfig).collectionSuffixMode ??
            'leave',
          customPoster: (config as CollectionFormConfig).customPoster || '',
          customWallpaper:
            (config as CollectionFormConfig).customWallpaper || '',
          customSummary: (config as CollectionFormConfig).customSummary || '',
          // Pre-fill with the stored override verbatim, else Agregarr's current
          // computed sort title, so the field shows the real effective value
          // rather than a blank box (most collections rely on the automatic
          // position and never had text typed in). An untouched pre-fill is
          // cleared again on save, below, so it never becomes an override.
          sortTitleOverride:
            (config as CollectionFormConfig).sortTitleOverride ||
            agregarrSortTitle,
          customTheme: (config as CollectionFormConfig).customTheme || '',
          // Custom URL fields (default to empty strings to prevent uncontrolled->controlled warnings)
          traktCustomListUrl:
            (config as CollectionFormConfig).traktCustomListUrl || '',
          tmdbCustomCollectionUrl:
            (config as CollectionFormConfig).tmdbCustomCollectionUrl || '',
          imdbCustomListUrl:
            (config as CollectionFormConfig).imdbCustomListUrl || '',
          letterboxdCustomListUrl:
            (config as CollectionFormConfig).letterboxdCustomListUrl || '',
          mdblistCustomListUrl:
            (config as CollectionFormConfig).mdblistCustomListUrl || '',
          tvdbCustomListUrl:
            (config as CollectionFormConfig).tvdbCustomListUrl || '',
          anilistCustomListUrl:
            (config as CollectionFormConfig).anilistCustomListUrl || '',
          // Enable flags for custom features (default to false)
          enableCustomWallpaper:
            (config as CollectionFormConfig).enableCustomWallpaper ?? false,
          enableCustomSummary:
            (config as CollectionFormConfig).enableCustomSummary ?? false,
          enableCustomTheme:
            (config as CollectionFormConfig).enableCustomTheme ?? false,
          autoPoster:
            (config as CollectionFormConfig).autoPoster ??
            !(
              isPreExisting ||
              ((config as CollectionFormConfig).type === 'plex' &&
                ['genre', 'decade', 'resolution', 'contentRating'].includes(
                  (config as CollectionFormConfig).subtype || ''
                ))
            ),
          autoPosterTemplate:
            (config as CollectionFormConfig).autoPosterTemplate ?? null,
          useTmdbFranchisePoster:
            (config as CollectionFormConfig).useTmdbFranchisePoster ?? false,
          hideIndividualItems:
            (config as CollectionFormConfig).hideIndividualItems ?? false,
          showUnwatchedOnly:
            (config as CollectionFormConfig).showUnwatchedOnly ?? false,
          filterUnwatched:
            (config as CollectionFormConfig).filterUnwatched ?? true,
          smartCollectionSort:
            (config as CollectionFormConfig).smartCollectionSort ??
            SMART_COLLECTION_SORT_OPTIONS[5], // Default to release date (newest first)
          timeRestriction: withDefaultInactiveVisibility(
            config.timeRestriction
          ),
          // Multi-source configuration - initialize properly based on existing config
          isMultiSource:
            (config as CollectionFormConfig).isMultiSource ?? false,
          sources: (() => {
            const existingConfig = config as CollectionFormConfig;

            // If this is already a multi-source config, use existing sources
            if (
              existingConfig.isMultiSource &&
              existingConfig.sources &&
              existingConfig.sources.length > 0
            ) {
              return [...existingConfig.sources] as CollectionSourceConfig[];
            }

            // For single-source configs, create single source from existing config
            if (existingConfig.type) {
              return [
                {
                  id: '0',
                  type: existingConfig.type,
                  subtype: existingConfig.subtype,
                  timePeriod: existingConfig.timePeriod,
                  customUrl:
                    existingConfig.traktCustomListUrl ||
                    existingConfig.tmdbCustomCollectionUrl ||
                    existingConfig.imdbCustomListUrl ||
                    existingConfig.letterboxdCustomListUrl,
                  customDays: existingConfig.customDays,
                  minimumPlays: existingConfig.minimumPlays,
                  networksCountry: existingConfig.networksCountry,
                  ...(existingConfig.subtype === 'advanced_custom_tmdb' && {
                    tmdbAdvancedFilters: existingConfig.tmdbAdvancedFilters,
                  }),
                  priority: 0,
                  isExpanded: true,
                },
              ] as CollectionSourceConfig[];
            }
            return [] as CollectionSourceConfig[];
          })(),
          combineMode:
            (config as CollectionFormConfig).combineMode ??
            ('list_order' as MultiSourceCombineMode),
          customSyncSchedule: (config as CollectionFormConfig)
            .customSyncSchedule ?? {
            enabled: false,
            scheduleType: 'preset' as const,
            intervalHours: 24,
            preset: '1d',
            startNow: true,
            startDate: '01-01',
            startTime: '09:00',
          },
          selectionMode: resolveSelectionMode(
            (config as CollectionFormConfig).selectionMode,
            (config as CollectionFormConfig).includeValues
          ),
          excludeValues: (config as CollectionFormConfig).excludeValues ?? [],
          includeValues: (config as CollectionFormConfig).includeValues ?? [],
          ...(membership?.own
            ? {
                visibilityConfig: { ...membership.own.visibilityConfig },
                randomizeHomeOrder:
                  rotationInitial?.randomizeHomeOrder ?? false,
                timeRestriction: {
                  alwaysActive: true,
                  removeFromPlexWhenInactive: false,
                  ...config.timeRestriction,
                  inactiveVisibilityConfig: {
                    ...(rotationInitial?.inactiveVisibilityConfig ??
                      ROTATION_DEFAULT_INACTIVE_VISIBILITY),
                  },
                },
              }
            : {}),
        }}
        validationSchema={CollectionFormConfigSchema}
        enableReinitialize={false}
        validateOnChange={true}
        validateOnBlur={true}
        onSubmit={async (values, { setFieldError }) => {
          const ownStash = membership?.own;
          // Final validation before submission
          // Only validate template for regular collections, not hubs or pre-existing
          if (
            isCollection &&
            !values.template &&
            !(values.type === 'plex' && values.subtype === 'separator')
          ) {
            setFieldError('template', 'Collection title template is required');
            return;
          }
          if (isCollection && values.template === 'fetch-title') {
            setFieldError('template', 'Please validate the URL first');
            return;
          }

          // Validate required fields before saving - only for regular collections
          if (
            isCollection &&
            !values.libraryId &&
            (!values.libraryIds || values.libraryIds.length === 0)
          ) {
            setFieldError('libraryIds', 'Library selection is required');
            return;
          }

          // Create the config to save - let the calling component handle type conversion
          // Combine subtype and timePeriod for Trakt time-based collections
          let finalSubtype = values.subtype;
          if (
            values.type === 'trakt' &&
            values.timePeriod &&
            ['played', 'watched', 'collected', 'favorited'].includes(
              values.subtype || ''
            )
          ) {
            finalSubtype = `${values.subtype}_${values.timePeriod}`;
          }

          const isValueSet = (value: unknown): boolean =>
            value !== undefined && value !== null && value !== '';

          const optionalNumber = (value: unknown): number | undefined => {
            if (!isValueSet(value)) {
              return undefined;
            }
            const parsed = Number(value);
            return Number.isNaN(parsed) ? undefined : parsed;
          };

          const optionalString = (value: unknown): string | undefined => {
            if (!isValueSet(value)) {
              return undefined;
            }
            const str = String(value).trim();
            return str.length > 0 ? str : undefined;
          };

          const directRadarrServerId = values.enableGrabMissingItems
            ? optionalNumber(values.directDownloadRadarrServerId)
            : undefined;
          const directRadarrProfileId = values.enableGrabMissingItems
            ? optionalNumber(values.directDownloadRadarrProfileId)
            : undefined;
          const directRadarrRootFolder = values.enableGrabMissingItems
            ? optionalString(values.directDownloadRadarrRootFolder)
            : undefined;
          const directRadarrTags = values.enableGrabMissingItems
            ? values.directDownloadRadarrTags
            : undefined;
          const directRadarrMonitor = values.enableGrabMissingItems
            ? values.directDownloadRadarrMonitor
            : undefined;
          const directRadarrSearchOnAdd = values.enableGrabMissingItems
            ? values.directDownloadRadarrSearchOnAdd
            : undefined;

          const directSonarrServerId = values.enableGrabMissingItems
            ? optionalNumber(values.directDownloadSonarrServerId)
            : undefined;
          const directSonarrProfileId = values.enableGrabMissingItems
            ? optionalNumber(values.directDownloadSonarrProfileId)
            : undefined;
          const directSonarrRootFolder = values.enableGrabMissingItems
            ? optionalString(values.directDownloadSonarrRootFolder)
            : undefined;
          const directSonarrTags = values.enableGrabMissingItems
            ? values.directDownloadSonarrTags
            : undefined;
          const directSonarrMonitor = values.enableGrabMissingItems
            ? values.directDownloadSonarrMonitor
            : undefined;
          const directSonarrMonitorType: SonarrMonitorType | undefined =
            values.enableGrabMissingItems &&
            values.directDownloadSonarrMonitorType
              ? (values.directDownloadSonarrMonitorType as SonarrMonitorType)
              : undefined;
          const directSonarrSearchOnAdd = values.enableGrabMissingItems
            ? values.directDownloadSonarrSearchOnAdd
            : undefined;

          const overseerrRadarrServerId = values.enableGrabMissingItems
            ? optionalNumber(values.overseerrRadarrServerId)
            : undefined;
          const overseerrRadarrProfileId = values.enableGrabMissingItems
            ? optionalNumber(values.overseerrRadarrProfileId)
            : undefined;
          const overseerrRadarrRootFolder = values.enableGrabMissingItems
            ? optionalString(values.overseerrRadarrRootFolder)
            : undefined;
          const overseerrRadarrTags = values.enableGrabMissingItems
            ? values.overseerrRadarrTags
            : undefined;

          const overseerrSonarrServerId = values.enableGrabMissingItems
            ? optionalNumber(values.overseerrSonarrServerId)
            : undefined;
          const overseerrSonarrProfileId = values.enableGrabMissingItems
            ? optionalNumber(values.overseerrSonarrProfileId)
            : undefined;
          const overseerrSonarrRootFolder = values.enableGrabMissingItems
            ? optionalString(values.overseerrSonarrRootFolder)
            : undefined;
          const overseerrSonarrTags = values.enableGrabMissingItems
            ? values.overseerrSonarrTags
            : undefined;
          const isPersonCollection =
            values.type === 'plex' &&
            (values.subtype === 'directors' || values.subtype === 'actors');
          const isEssentials = isLibraryEssentialsPattern(
            values.type,
            values.subtype
          );
          const isStandaloneSeparator =
            values.type === 'plex' && values.subtype === 'separator';
          const targetUserApplies =
            isCollection && supportsTargetUser(values.type, values.subtype);
          const defaultSeparatorTitle =
            values.subtype === 'actors'
              ? 'Actor Collections'
              : 'Director Collections';
          const essentialsSeparatorDefault = isEssentials
            ? `${getLibraryEssentialsLabel(values.subtype)} Collections`
            : undefined;
          const separatorTitle = isStandaloneSeparator
            ? optionalString(values.separatorTitle) || 'Separator'
            : isPersonCollection && values.useSeparator
            ? optionalString(values.separatorTitle) || defaultSeparatorTitle
            : isEssentials && values.useSeparator
            ? optionalString(values.separatorTitle) ||
              essentialsSeparatorDefault
            : undefined;

          // Validate required template variables for multi-collection patterns
          if (isPersonCollection) {
            const requiredVar =
              values.subtype === 'actors' ? '{actor}' : '{director}';

            // Check the actual template being used
            const actualTemplate =
              values.template === 'custom'
                ? ('customTVTemplate' in values
                    ? values.customTVTemplate
                    : undefined) ||
                  ('customMovieTemplate' in values
                    ? values.customMovieTemplate
                    : undefined)
                : values.template;

            if (!actualTemplate?.includes(requiredVar)) {
              const fieldToError =
                values.template === 'custom'
                  ? 'customMovieTemplate' // Use movie template field for error (both should have same validation)
                  : 'template';
              setFieldError(
                fieldToError,
                `Template must include ${requiredVar} for ${
                  values.subtype === 'actors' ? 'actor' : 'director'
                } collections`
              );
              return; // Prevent save
            }
          } else if (
            values.type === 'tmdb' &&
            values.subtype === 'auto_franchise'
          ) {
            // Check the actual template being used (customMovieTemplate if template is 'custom')
            const actualTemplate =
              values.template === 'custom'
                ? 'customMovieTemplate' in values
                  ? values.customMovieTemplate
                  : undefined
                : values.template;

            if (!actualTemplate?.includes('{franchiseName}')) {
              const fieldToError =
                values.template === 'custom'
                  ? 'customMovieTemplate'
                  : 'template';
              setFieldError(
                fieldToError,
                'Template must include {franchiseName} for auto franchise collections'
              );
              return; // Prevent save
            }
          } else if (isEssentials) {
            const actualTemplate =
              values.template === 'custom'
                ? ('customTVTemplate' in values
                    ? values.customTVTemplate
                    : undefined) ||
                  ('customMovieTemplate' in values
                    ? values.customMovieTemplate
                    : undefined)
                : values.template;

            if (!actualTemplate?.includes('{value}')) {
              const fieldToError =
                values.template === 'custom'
                  ? 'customMovieTemplate'
                  : 'template';
              setFieldError(
                fieldToError,
                'Template must include {value} for library essentials collections'
              );
              return;
            }
          }

          const configToSave: CollectionFormConfig = {
            ...values,
            timeRestriction: withoutBlankDateRanges(values.timeRestriction),
            // For multi-source collections, ensure type is set correctly
            type: values.isMultiSource ? 'multi-source' : values.type,
            subtype: finalSubtype,
            libraryId: values.libraryId as string,
            libraryName: values.libraryName as string,
            // Force deterministic names for multi-collection patterns (for UI consistency)
            name: isPersonCollection
              ? values.subtype === 'actors'
                ? 'Auto Actor Collections'
                : 'Auto Director Collections'
              : isEssentials
              ? `Auto ${essentialsSeparatorDefault}`
              : isStandaloneSeparator
              ? (separatorTitle as string)
              : values.type === 'tmdb' && values.subtype === 'auto_franchise'
              ? 'Auto Franchise Collections'
              : generateCollectionName(values as CollectionFormConfig),
            // Template is user-customizable, but validated below
            template: isStandaloneSeparator
              ? (separatorTitle as string)
              : values.template,
            useSeparator:
              isPersonCollection || isEssentials
                ? Boolean(values.useSeparator)
                : undefined,
            separatorTitle,
            customMovieTemplate:
              values.template === 'custom'
                ? (values as CollectionFormConfig).customMovieTemplate
                : undefined,
            customTVTemplate:
              values.template === 'custom'
                ? (values as CollectionFormConfig).customTVTemplate
                : undefined,
            // Convert string numbers to integers
            customDays: values.customDays
              ? parseInt(values.customDays.toString(), 10)
              : undefined,
            // Placeholder settings (unified for all collection types including Coming Soon)
            ...placeholderSaveValues(values, isEssentials),
            placeholderSkipEstimatedDates: placeholdersEnabled(values)
              ? values.placeholderSkipEstimatedDates
              : undefined,
            includeAllReleasedItems: placeholdersEnabled(values)
              ? values.includeAllReleasedItems ?? true
              : undefined,
            applyOverlaysDuringSync:
              values.type === 'comingsoon'
                ? true
                : values.applyOverlaysDuringSync,
            minimumPlays: values.minimumPlays
              ? parseInt(values.minimumPlays.toString(), 10)
              : 3,
            maxItems: values.maxItems
              ? parseInt(values.maxItems.toString(), 10)
              : 50,
            maxSeasonsToRequest: values.maxSeasonsToRequest
              ? parseInt(values.maxSeasonsToRequest.toString(), 10)
              : undefined,
            seasonsPerShowLimit: values.seasonsPerShowLimit
              ? parseInt(values.seasonsPerShowLimit.toString(), 10)
              : undefined,
            // Handle download settings based on enableGrabMissingItems
            downloadMode: values.enableGrabMissingItems
              ? values.downloadMode
              : undefined,
            // Use user's explicit choices for media type processing
            searchMissingMovies: values.enableGrabMissingItems
              ? values.searchMissingMovies
              : false,
            searchMissingTV: values.enableGrabMissingItems
              ? values.searchMissingTV
              : false,
            autoApproveMovies: values.enableGrabMissingItems
              ? values.autoApproveMovies
              : false,
            autoApproveTV: values.enableGrabMissingItems
              ? values.autoApproveTV
              : false,
            maxPositionToProcess: values.enableGrabMissingItems
              ? values.maxPositionToProcess
              : undefined,
            minimumYear: values.enableGrabMissingItems
              ? values.minimumYear
                ? parseInt(values.minimumYear.toString(), 10)
                : 0
              : undefined,
            minimumImdbRating: values.enableGrabMissingItems
              ? values.minimumImdbRating
                ? parseFloat(values.minimumImdbRating.toString())
                : 0
              : undefined,
            minimumImdbVotes: values.enableGrabMissingItems
              ? values.minimumImdbVotes
                ? Number(values.minimumImdbVotes)
                : 0
              : undefined,
            minimumRuntime: values.enableGrabMissingItems
              ? values.minimumRuntime
                ? Number(values.minimumRuntime)
                : 0
              : undefined,
            minimumRottenTomatoesRating: values.enableGrabMissingItems
              ? values.minimumRottenTomatoesRating
                ? parseFloat(values.minimumRottenTomatoesRating.toString())
                : 0
              : undefined,
            minimumRottenTomatoesAudienceRating: values.enableGrabMissingItems
              ? values.minimumRottenTomatoesAudienceRating
                ? parseFloat(
                    values.minimumRottenTomatoesAudienceRating.toString()
                  )
                : 0
              : undefined,
            // Unified person minimum items mapped to person collections
            personMinimumItems: isPersonCollection
              ? optionalNumber(values.personMinimumItems) ??
                (config as CollectionFormConfig).personMinimumItems ??
                5
              : undefined,
            franchiseMinimumItems:
              values.type === 'tmdb' && values.subtype === 'auto_franchise'
                ? optionalNumber(values.franchiseMinimumItems) ??
                  (config as CollectionFormConfig).franchiseMinimumItems ??
                  2
                : undefined,
            franchiseCountReleasedOnly:
              values.type === 'tmdb' && values.subtype === 'auto_franchise'
                ? values.franchiseCountReleasedOnly ?? false
                : undefined,
            // null clears the saved overrides once every change is undone
            franchiseOverrides:
              values.type === 'tmdb' && values.subtype === 'auto_franchise'
                ? values.franchiseOverrides ?? null
                : undefined,
            filterSettings:
              values.enableGrabMissingItems && values.filterSettings
                ? values.filterSettings
                : undefined,
            // Placeholder filter settings (only when placeholders enabled)
            placeholderMinimumYear: values.createPlaceholdersForMissing
              ? values.placeholderMinimumYear
                ? parseInt(values.placeholderMinimumYear.toString(), 10)
                : 0
              : undefined,
            placeholderMinimumImdbRating: values.createPlaceholdersForMissing
              ? values.placeholderMinimumImdbRating
                ? parseFloat(values.placeholderMinimumImdbRating.toString())
                : 0
              : undefined,
            placeholderMinimumRottenTomatoesRating:
              values.createPlaceholdersForMissing
                ? values.placeholderMinimumRottenTomatoesRating
                  ? parseInt(
                      values.placeholderMinimumRottenTomatoesRating.toString(),
                      10
                    )
                  : 0
                : undefined,
            placeholderMinimumRottenTomatoesAudienceRating:
              values.createPlaceholdersForMissing
                ? values.placeholderMinimumRottenTomatoesAudienceRating
                  ? parseInt(
                      values.placeholderMinimumRottenTomatoesAudienceRating.toString(),
                      10
                    )
                  : 0
                : undefined,
            placeholderFilterSettings: values.createPlaceholdersForMissing
              ? values.placeholderFilterSettings ?? undefined
              : undefined,
            // Direct download server selection
            directDownloadRadarrServerId: directRadarrServerId,
            directDownloadRadarrProfileId: directRadarrProfileId,
            directDownloadRadarrRootFolder: directRadarrRootFolder,
            directDownloadRadarrTags: directRadarrTags,
            directDownloadRadarrMonitor: directRadarrMonitor,
            directDownloadRadarrSearchOnAdd: directRadarrSearchOnAdd,
            directDownloadSonarrServerId: directSonarrServerId,
            directDownloadSonarrProfileId: directSonarrProfileId,
            directDownloadSonarrRootFolder: directSonarrRootFolder,
            directDownloadSonarrTags: directSonarrTags,
            directDownloadSonarrMonitor: directSonarrMonitor,
            directDownloadSonarrMonitorType: directSonarrMonitorType,
            directDownloadSonarrSearchOnAdd: directSonarrSearchOnAdd,
            // Overseerr request configuration
            overseerrRadarrServerId: overseerrRadarrServerId,
            overseerrRadarrProfileId: overseerrRadarrProfileId,
            overseerrRadarrRootFolder: overseerrRadarrRootFolder,
            overseerrRadarrTags: overseerrRadarrTags,
            overseerrSonarrServerId: overseerrSonarrServerId,
            overseerrSonarrProfileId: overseerrSonarrProfileId,
            overseerrSonarrRootFolder: overseerrSonarrRootFolder,
            overseerrSonarrTags: overseerrSonarrTags,
            // Radarr/Sonarr tag configuration (explicitly preserve these fields)
            radarrInstanceId: values.radarrInstanceId,
            radarrTagId: values.radarrTagId,
            sonarrInstanceId: values.sonarrInstanceId,
            sonarrTagId: values.sonarrTagId,
            // Coming Soon monitored server/tag filtering
            comingSoonRadarrServerId:
              values.type === 'comingsoon' && values.subtype === 'monitored'
                ? values.comingSoonRadarrServerId
                : undefined,
            comingSoonSonarrServerId:
              values.type === 'comingsoon' && values.subtype === 'monitored'
                ? values.comingSoonSonarrServerId
                : undefined,
            comingSoonFilterByTags:
              values.type === 'comingsoon' && values.subtype === 'monitored'
                ? values.comingSoonFilterByTags
                : undefined,
            comingSoonTagMode:
              values.type === 'comingsoon' &&
              values.subtype === 'monitored' &&
              values.comingSoonFilterByTags
                ? values.comingSoonTagMode
                : undefined,
            comingSoonRadarrTagIds:
              values.type === 'comingsoon' &&
              values.subtype === 'monitored' &&
              values.comingSoonFilterByTags
                ? values.comingSoonRadarrTagIds
                : undefined,
            comingSoonSonarrTagIds:
              values.type === 'comingsoon' &&
              values.subtype === 'monitored' &&
              values.comingSoonFilterByTags
                ? values.comingSoonSonarrTagIds
                : undefined,
            comingSoonRadarrRootFolder:
              values.type === 'comingsoon' && values.subtype === 'monitored'
                ? values.comingSoonRadarrRootFolder
                : undefined,
            comingSoonSonarrRootFolder:
              values.type === 'comingsoon' && values.subtype === 'monitored'
                ? values.comingSoonSonarrRootFolder
                : undefined,
            comingSoonIncludeMidSeason:
              values.type === 'comingsoon' && values.subtype === 'monitored'
                ? values.comingSoonIncludeMidSeason
                : undefined,
            imdbSkipNewsLists: usesImdbRandomLists(values)
              ? values.imdbSkipNewsLists
              : undefined,
            selectionMode: isEssentials
              ? resolveSelectionMode(values.selectionMode, values.includeValues)
              : undefined,
            excludeValues: isEssentials
              ? values.excludeValues || []
              : undefined,
            includeValues: isEssentials
              ? values.includeValues || []
              : undefined,
            autoPoster: values.autoPoster,
            autoPosterTemplate: values.autoPosterTemplate,
            useTmdbFranchisePoster: values.useTmdbFranchisePoster,
            hideIndividualItems: values.hideIndividualItems,
            showUnwatchedOnly: values.showUnwatchedOnly,
            filterUnwatched: values.filterUnwatched,
            smartCollectionSort: values.smartCollectionSort,
            randomizeHomeOrder: values.randomizeHomeOrder,
            collectionSuffixMode: isPreExisting
              ? values.collectionSuffixMode
              : undefined,
            // Wallpaper, summary, and theme settings
            customWallpaper: values.customWallpaper,
            customSummary: values.customSummary,
            // Submitting the pre-filled default unchanged means "no override" -
            // storing it would freeze the collection at its current position
            // and silently disable the automatic ordering it still expects.
            sortTitleOverride:
              !(config as CollectionFormConfig).sortTitleOverride &&
              values.sortTitleOverride?.trim() === agregarrSortTitle.trim()
                ? ''
                : values.sortTitleOverride?.trim() || '',
            // An untouched field also submits '', so clearing travels as its own flag.
            groupSortTitleOptIn:
              ((config as CollectionFormConfig).sortTitleOverride ||
                agregarrSortTitle) &&
              !values.sortTitleOverride?.trim()
                ? false
                : undefined,
            customTheme: values.customTheme,
            enableCustomWallpaper: values.enableCustomWallpaper,
            enableCustomSummary: values.enableCustomSummary,
            enableCustomTheme: values.enableCustomTheme,
            // Ensure customSyncSchedule is explicitly included
            customSyncSchedule: values.customSyncSchedule,
            // People collections should not carry exclusion rules
            excludeFromCollections: isPersonCollection
              ? undefined
              : values.excludeFromCollections,
            excludeLabels: isPersonCollection
              ? undefined
              : values.excludeLabels,
            // Target user restriction
            targetUserId: targetUserApplies
              ? optionalString(values.targetUserId)
              : undefined,
            targetUserLabel: targetUserApplies
              ? optionalString(values.targetUserLabel)
              : undefined,
            // Remove UI-only fields from the final config
            enableGrabMissingItems: undefined,
          };

          if (membership && ownStash && rotationKind) {
            try {
              await axios.patch(
                `/api/v1/rotation-groups/membership/${rotationKind}/${config.id}`,
                {
                  visibilityConfig: values.visibilityConfig,
                  ...(rotationInitial &&
                  JSON.stringify(
                    values.timeRestriction?.inactiveVisibilityConfig
                  ) !== JSON.stringify(rotationInitial.inactiveVisibilityConfig)
                    ? {
                        inactiveVisibilityConfig:
                          values.timeRestriction?.inactiveVisibilityConfig,
                      }
                    : {}),
                  ...(rotationInitial &&
                  Boolean(values.randomizeHomeOrder) !==
                    rotationInitial.randomizeHomeOrder
                    ? { randomizeHomeOrder: Boolean(values.randomizeHomeOrder) }
                    : {}),
                }
              );
              await revalidateRotation();
            } catch {
              addToast(intl.formatMessage(messages.rotationOwnSaveFailed), {
                appearance: 'warning',
                autoDismiss: true,
              });
            }
          }

          onSave(configToSave);
        }}
      >
        {({
          values,
          handleSubmit,
          handleChange,
          setFieldValue,
          isSubmitting,
          isValid,
          errors,
          touched,
        }) => {
          const typedValues = values;
          const isEssentialsRender = isLibraryEssentialsPattern(
            values.type,
            values.subtype
          );
          const { radarrTagId, sonarrTagId } = values as CollectionFormConfig;
          const hasSelectedRadarrTag = radarrTagId != null;
          const hasSelectedSonarrTag = sonarrTagId != null;

          return (
            <>
              <Modal
                onCancel={onCancel}
                backgroundClickable={false}
                okButtonType="primary"
                okText={
                  isSubmitting
                    ? intl.formatMessage(globalMessages.saving)
                    : config.name
                    ? intl.formatMessage(messages.updateCollection)
                    : intl.formatMessage(messages.createCollection)
                }
                okDisabled={!isValid || isSubmitting}
                onOk={() => handleSubmit()}
                // Add unlink button if linked, or link button if can be linked
                onSecondary={
                  isLinked && onUnlink
                    ? handleUnlinkClick
                    : canLink && onLink
                    ? handleLinkClick
                    : undefined
                }
                secondaryText={
                  isLinked
                    ? unlinkConfirmState
                      ? 'Confirm Unlink'
                      : 'Unlink'
                    : canLink
                    ? linkConfirmState
                      ? 'Confirm Link'
                      : 'Link'
                    : undefined
                }
                secondaryTooltip={linkingTooltip}
                secondaryButtonType={isLinked ? 'warning' : 'primary'}
                // Add preview button for collections (not hubs or pre-existing)
                // Disable for multi-collection patterns (overseerr users, tmdb franchise, plex auto-directors/actors, essentials)
                onTertiary={
                  isCollection &&
                  values.type &&
                  values.libraryIds &&
                  values.libraryIds.length > 0 &&
                  !(
                    values.type === 'overseerr' && values.subtype === 'users'
                  ) &&
                  !(
                    values.type === 'tmdb' &&
                    values.subtype === 'auto_franchise'
                  ) &&
                  !(
                    values.type === 'plex' &&
                    (values.subtype === 'directors' ||
                      values.subtype === 'actors')
                  ) &&
                  !isEssentialsRender
                    ? () => setShowPreview(true)
                    : undefined
                }
                tertiaryText={
                  isCollection &&
                  values.type &&
                  values.libraryIds &&
                  values.libraryIds.length > 0 &&
                  !(
                    values.type === 'overseerr' && values.subtype === 'users'
                  ) &&
                  !(
                    values.type === 'tmdb' &&
                    values.subtype === 'auto_franchise'
                  ) &&
                  !(
                    values.type === 'plex' &&
                    (values.subtype === 'directors' ||
                      values.subtype === 'actors')
                  ) &&
                  !isEssentialsRender
                    ? intl.formatMessage(messages.previewCollection)
                    : undefined
                }
                tertiaryButtonType="default"
                title={
                  config.name
                    ? intl.formatMessage(messages.editCollection)
                    : intl.formatMessage(messages.addCollection)
                }
                footerMessage={
                  isLinked
                    ? '🔗 Changes will apply to all linked libraries'
                    : undefined
                }
              >
                {/* Direct type-based form rendering */}
                {(() => {
                  return (
                    <div className="space-y-4">
                      {/* Info Header - show for hubs and pre-existing collections */}
                      {(isHub || isPreExisting) && (
                        <div className="rounded-md border border-gray-500/20 bg-transparent p-4">
                          <div className="flex">
                            <svg
                              className="mr-3 mt-0.5 h-5 w-5 flex-shrink-0 text-gray-400"
                              fill="currentColor"
                              viewBox="0 0 20 20"
                            >
                              <path
                                fillRule="evenodd"
                                d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
                                clipRule="evenodd"
                              />
                            </svg>
                            <div>
                              <h4 className="mb-1 text-sm font-medium text-gray-300">
                                {isPreExisting
                                  ? 'Pre-existing Collection'
                                  : 'Default Plex Hub'}
                              </h4>
                              <p className="text-sm text-gray-400">
                                {isPreExisting
                                  ? 'This is an existing collection detected in Plex. Limited configuration options are available to preserve existing content.'
                                  : 'This is a built-in Plex hub. Limited configuration options are available - the content is managed by Plex.'}
                              </p>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Collection/Hub Title - show for hubs and pre-existing */}
                      {(isHub || isPreExisting) && (
                        <div className="mb-6">
                          <h2 className="text-lg font-medium text-white">
                            {(isPreExisting
                              ? pendingCollectionName(
                                  values.name ?? '',
                                  values.collectionSuffixMode,
                                  (config as PreExistingCollectionConfig)
                                    .collectionSuffixRenameFailed &&
                                    values.collectionSuffixMode ===
                                      (config as PreExistingCollectionConfig)
                                        .collectionSuffixMode
                                )
                              : values.name) || 'Collection Settings'}
                          </h2>
                        </div>
                      )}

                      {/* Start from Preset - only for new collections */}
                      {isCollection && !config.name && (
                        <div className="mb-2">
                          <label className="text-sm font-medium text-gray-300">
                            {intl.formatMessage(messages.startFromPreset)}
                          </label>
                          <select
                            className="mt-1 block w-full rounded-md border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                            defaultValue=""
                            onChange={(e) => {
                              const preset = COLLECTION_PRESETS.find(
                                (p) => p.id === e.target.value
                              );
                              if (!preset) return;
                              setFieldValue('type', preset.config.type);
                              setFieldValue('subtype', preset.config.subtype);
                              setFieldValue('template', preset.config.template);
                              setFieldValue('maxItems', preset.config.maxItems);
                              setFieldValue(
                                'visibilityConfig',
                                preset.config.visibilityConfig
                              );
                              setFieldValue(
                                'networksCountry',
                                preset.config.networksCountry || ''
                              );
                              setFieldValue('isMultiSource', false);
                              setFieldValue(
                                'createPlaceholdersForMissing',
                                preset.config.type === 'comingsoon'
                              );
                              setFieldValue(
                                'libraryIds',
                                libraryIdsForPresetMediaType(
                                  values.libraryIds || [],
                                  libraries || [],
                                  preset.mediaType
                                )
                              );
                            }}
                          >
                            <option value="" disabled>
                              {intl.formatMessage(messages.selectPreset)}
                            </option>
                            {COLLECTION_PRESETS.filter(
                              (p) =>
                                p.config.type !== 'trakt' ||
                                traktSettings?.clientId ||
                                traktSettings?.apiKey
                            ).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* Collection Type Section - appears above multi-source config */}
                      {isCollection && (
                        <CollectionTypeSection
                          values={typedValues as CollectionFormConfig}
                          setFieldValue={setFieldValue}
                          errors={errors as FormikErrors<CollectionFormConfig>}
                          touched={
                            touched as FormikTouched<CollectionFormConfig>
                          }
                          isVisible={true}
                          getTemplatePresets={getTemplatePresets}
                        />
                      )}

                      {/* Networks Config Section - country and platform selection */}
                      {isCollection && values.type === 'networks' && (
                        <NetworksConfigSection
                          values={typedValues as CollectionFormConfig}
                          setFieldValue={setFieldValue}
                          errors={errors as FormikErrors<CollectionFormConfig>}
                          touched={
                            touched as FormikTouched<CollectionFormConfig>
                          }
                          isVisible={true}
                          getTemplatePresets={getTemplatePresets}
                        />
                      )}

                      {/* Originals Config Section - streaming provider selection */}
                      {isCollection && values.type === 'originals' && (
                        <OriginalsConfigSection
                          values={typedValues as CollectionFormConfig}
                          setFieldValue={setFieldValue}
                          errors={errors as FormikErrors<CollectionFormConfig>}
                          touched={
                            touched as FormikTouched<CollectionFormConfig>
                          }
                          isVisible={true}
                          getTemplatePresets={getTemplatePresets}
                        />
                      )}

                      {/* Arr Tag Config Section - Radarr/Sonarr tag instance and tag selection */}
                      {isCollection &&
                        (values.type === 'radarrtag' ||
                          values.type === 'sonarrtag') && (
                          <ArrTagConfigSection
                            values={typedValues as CollectionFormConfig}
                            setFieldValue={setFieldValue}
                            errors={
                              errors as FormikErrors<CollectionFormConfig>
                            }
                            touched={
                              touched as FormikTouched<CollectionFormConfig>
                            }
                            isVisible={true}
                            getTemplatePresets={getTemplatePresets}
                          />
                        )}

                      {/* Time Period Section - conditional for Trakt time-based subtypes */}
                      {isCollection &&
                        values.type === 'trakt' &&
                        [
                          'played',
                          'watched',
                          'collected',
                          'favorited',
                        ].includes(values.subtype || '') && (
                          <TimePeriodSection
                            values={typedValues as CollectionFormConfig}
                            setFieldValue={setFieldValue}
                            errors={
                              errors as FormikErrors<CollectionFormConfig>
                            }
                            touched={
                              touched as FormikTouched<CollectionFormConfig>
                            }
                            baseSubtype={
                              values.subtype as
                                | 'played'
                                | 'watched'
                                | 'collected'
                                | 'favorited'
                            }
                            isVisible={true}
                            getTemplatePresets={getTemplatePresets}
                          />
                        )}

                      {/* Multi-Source Configuration - New approach for type='multi-source' */}
                      {isCollection &&
                        (values as CollectionFormConfig & { type?: string })
                          .type === 'multi-source' && (
                          <MultiSourceConfigSection
                            values={
                              {
                                ...values,
                                type: 'multi-source',
                                sources:
                                  values.sources?.map((source) => ({
                                    id: source.id,
                                    type: source.type as MultiSourceType,
                                    subtype: source.subtype || '',
                                    customUrl: source.customUrl,
                                    timePeriod: source.timePeriod as
                                      | 'daily'
                                      | 'weekly'
                                      | 'monthly'
                                      | 'all'
                                      | undefined,
                                    customDays: source.customDays,
                                    minimumPlays: source.minimumPlays,
                                    priority: source.priority,
                                    networksCountry: source.networksCountry,
                                    tmdbAdvancedFilters:
                                      source.tmdbAdvancedFilters,
                                    radarrTagServerId: source.radarrTagServerId,
                                    radarrTagId: source.radarrTagId,
                                    sonarrTagServerId: source.sonarrTagServerId,
                                    sonarrTagId: source.sonarrTagId,
                                    resolvedTitle: source.resolvedTitle,
                                  })) || [],
                                combineMode: values.combineMode || 'list_order',
                              } as MultiSourceCollectionConfig
                            }
                            setFieldValue={setFieldValue}
                          />
                        )}

                      {/* Simple explanation for Overseerr Users Collections */}
                      {isCollection &&
                        values.type === 'overseerr' &&
                        values.subtype === 'users' && (
                          <div className="rounded-md border border-gray-500/20 bg-transparent p-4">
                            <div className="flex">
                              <svg
                                className="mr-3 mt-0.5 h-5 w-5 flex-shrink-0 text-gray-400"
                                fill="currentColor"
                                viewBox="0 0 20 20"
                              >
                                <path
                                  fillRule="evenodd"
                                  d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
                                  clipRule="evenodd"
                                />
                              </svg>
                              <div>
                                <p className="text-sm text-gray-400">
                                  {intl.formatMessage(
                                    messages.overseerrUserCollectionsDescription
                                  )}
                                </p>
                              </div>
                            </div>
                          </div>
                        )}

                      {/* Simple explanation for TMDB Auto Franchise Collections */}
                      {isCollection &&
                        values.type === 'tmdb' &&
                        values.subtype === 'auto_franchise' && (
                          <div className="rounded-md border border-gray-500/20 bg-transparent p-4">
                            <div className="flex">
                              <svg
                                className="mr-3 mt-0.5 h-5 w-5 flex-shrink-0 text-gray-400"
                                fill="currentColor"
                                viewBox="0 0 20 20"
                              >
                                <path
                                  fillRule="evenodd"
                                  d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
                                  clipRule="evenodd"
                                />
                              </svg>
                              <div>
                                <p className="text-sm text-gray-400">
                                  {intl.formatMessage(
                                    messages.autoFranchiseDescription
                                  )}
                                </p>
                                <p className="mt-2 text-sm text-orange-400">
                                  <FormattedMessage
                                    {...messages.franchiseTemplateNote}
                                    values={{
                                      strong: (chunks) => (
                                        <strong>{chunks}</strong>
                                      ),
                                      code: (chunks) => (
                                        <code className="rounded bg-gray-700 px-1">
                                          {chunks}
                                        </code>
                                      ),
                                    }}
                                  />
                                </p>
                              </div>
                            </div>
                          </div>
                        )}
                      {/* Simple explanation for Plex Library Auto Person Collections */}
                      {isCollection &&
                        values.type === 'plex' &&
                        (values.subtype === 'directors' ||
                          values.subtype === 'actors') && (
                          <div className="rounded-md border border-gray-500/20 bg-transparent p-4">
                            <div className="flex">
                              <svg
                                className="mr-3 mt-0.5 h-5 w-5 flex-shrink-0 text-gray-400"
                                fill="currentColor"
                                viewBox="0 0 20 20"
                              >
                                <path
                                  fillRule="evenodd"
                                  d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z"
                                  clipRule="evenodd"
                                />
                              </svg>
                              <div>
                                <p className="text-sm text-gray-400">
                                  {intl.formatMessage(
                                    messages.actorDirectorDescription,
                                    {
                                      personType:
                                        values.subtype === 'actors'
                                          ? 'actors'
                                          : 'directors',
                                      personTypeCapitalized:
                                        values.subtype === 'actors'
                                          ? 'Actor'
                                          : 'Director',
                                    }
                                  )}
                                </p>
                                <p className="mt-2 text-sm text-orange-400">
                                  <FormattedMessage
                                    {...(values.subtype === 'actors'
                                      ? messages.actorTemplateNote
                                      : messages.directorTemplateNote)}
                                    values={{
                                      strong: (chunks) => (
                                        <strong>{chunks}</strong>
                                      ),
                                      code: (chunks) => (
                                        <code className="rounded bg-gray-700 px-1">
                                          {chunks}
                                        </code>
                                      ),
                                    }}
                                  />
                                </p>
                              </div>
                            </div>
                          </div>
                        )}

                      {/* Custom URL Section - show after type/subtype selection, before library selection */}
                      {isCollection && (
                        <CustomUrlSection
                          values={typedValues as CollectionFormConfig}
                          setFieldValue={setFieldValue}
                          errors={errors as FormikErrors<CollectionFormConfig>}
                          fetchTraktTitle={fetchTraktTitle}
                          fetchTmdbTitle={fetchTmdbTitle}
                          fetchImdbTitle={fetchImdbTitle}
                          fetchLetterboxdTitle={fetchLetterboxdTitle}
                          fetchMdblistTitle={fetchMdblistTitle}
                          fetchTvdbTitle={fetchTvdbTitle}
                          fetchAnilistTitle={fetchAnilistTitle}
                          titleFetchProgress={titleFetchProgress}
                        />
                      )}

                      {/* TMDB Advanced Filters Section - show only for TMDB advanced_custom_tmdb subtype */}
                      {isCollection &&
                        typedValues.type === 'tmdb' &&
                        typedValues.subtype === 'advanced_custom_tmdb' && (
                          <TmdbAdvancedFiltersSection
                            values={typedValues as CollectionFormConfig}
                            setFieldValue={setFieldValue}
                            errors={
                              errors as FormikErrors<CollectionFormConfig>
                            }
                            touched={
                              touched as FormikTouched<CollectionFormConfig>
                            }
                            isVisible={true}
                          />
                        )}

                      {/* Library Selection - only show for regular collections */}
                      {isCollection && (
                        <LibrarySelectionSection
                          values={typedValues as CollectionFormConfig}
                          libraries={libraries}
                          setFieldValue={setFieldValue}
                          errors={errors as FormikErrors<CollectionFormConfig>}
                          isEnhancedForm={false}
                          isVisible={Boolean(
                            isCollection &&
                              values.type &&
                              (values.type === 'multi-source'
                                ? values.sources && values.sources.length >= 2
                                : values.type === 'radarrtag'
                                ? hasSelectedRadarrTag
                                : values.type === 'sonarrtag'
                                ? hasSelectedSonarrTag
                                : values.subtype) && // Radarr/Sonarr tag collections require a tag instead of subtype
                              // For Trakt time-period subtypes, also require timePeriod to be selected
                              (values.type !== 'trakt' ||
                                ![
                                  'played',
                                  'watched',
                                  'collected',
                                  'favorited',
                                ].includes(values.subtype) ||
                                values.timePeriod) &&
                              // For custom types, show after title is fetched OR when editing existing config with a name
                              (values.subtype !== 'custom' ||
                                (values.type === 'trakt' &&
                                  values.subtype === 'custom' &&
                                  (fetchedTitles.trakt || config?.name)) ||
                                (values.type === 'tmdb' &&
                                  values.subtype === 'custom' &&
                                  (fetchedTitles.tmdb || config?.name)) ||
                                (values.type === 'imdb' &&
                                  values.subtype === 'custom' &&
                                  (fetchedTitles.imdb || config?.name)) ||
                                (values.type === 'letterboxd' &&
                                  values.subtype === 'custom' &&
                                  (fetchedTitles.letterboxd || config?.name)) ||
                                (values.type === 'mdblist' &&
                                  values.subtype === 'custom' &&
                                  (fetchedTitles.mdblist || config?.name)) ||
                                (values.type === 'tvdb' &&
                                  values.subtype === 'custom' &&
                                  (fetchedTitles.tvdb || config?.name)) ||
                                (values.type === 'anilist' &&
                                  values.subtype === 'custom' &&
                                  (fetchedTitles.anilist || config?.name)))
                          )}
                          detectedMediaType={(() => {
                            // Return detected media type for custom lists
                            if (values.subtype === 'custom') {
                              return detectedMediaTypes?.[
                                values.type as keyof typeof detectedMediaTypes
                              ];
                            }

                            // Return media type for known single-type collection types
                            if (
                              values.type === 'trakt' &&
                              values.subtype === 'boxoffice'
                            ) {
                              return 'movie';
                            }
                            if (values.type === 'letterboxd') {
                              return 'movie';
                            }
                            if (
                              values.type === 'tmdb' &&
                              values.subtype === 'random'
                            ) {
                              return 'movie';
                            }
                            if (values.type === 'radarrtag') {
                              return 'movie';
                            }
                            if (values.type === 'sonarrtag') {
                              return 'tv';
                            }

                            return undefined;
                          })()}
                          isDetectingMediaType={false}
                        />
                      )}

                      {/* Library Essentials preview + selection — after library selection */}
                      {isCollection &&
                        isEssentialsRender &&
                        (values.libraryIds?.length > 0 || values.libraryId) && (
                          <LibraryEssentialsPreview />
                        )}

                      {/* Plex Label picker - rendered after library selection so a
                          library is chosen before its labels are fetched */}
                      {isCollection &&
                        values.type === 'plex' &&
                        values.subtype === 'label' && (
                          <PlexLabelSection
                            values={typedValues as CollectionFormConfig}
                            setFieldValue={setFieldValue}
                            isVisible={true}
                          />
                        )}

                      {/* Regular Form - show full form for normal collections */}
                      {isCollection &&
                        values.type &&
                        values.subtype !== 'separator' &&
                        (values.type === 'multi-source'
                          ? values.sources && values.sources.length >= 2
                          : values.type === 'radarrtag'
                          ? hasSelectedRadarrTag
                          : values.type === 'sonarrtag'
                          ? hasSelectedSonarrTag
                          : values.subtype) &&
                        (values.libraryIds?.length > 0 || values.libraryId) &&
                        (values.type !== 'tautulli' || values.customDays) &&
                        (values.type !== 'trakt' ||
                          values.subtype !== 'custom' ||
                          (values as CollectionFormConfig)
                            .traktCustomListUrl) &&
                        (values.type !== 'tmdb' ||
                          values.subtype !== 'custom' ||
                          (values as CollectionFormConfig)
                            .tmdbCustomCollectionUrl) &&
                        (values.type !== 'imdb' ||
                          values.subtype !== 'custom' ||
                          (values as CollectionFormConfig)
                            .imdbCustomListUrl) && (
                          <>
                            {/* Collection Title Template */}
                            <div className="form-row">
                              <label
                                htmlFor="collectionTemplate"
                                className="text-label"
                              >
                                {intl.formatMessage(
                                  messages.collectionTitleTemplate
                                )}
                                <span className="label-required">*</span>
                              </label>
                              <div className="form-input-area">
                                <TemplateSection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                  handleChange={handleChange}
                                  errors={
                                    errors as FormikErrors<CollectionFormConfig>
                                  }
                                  touched={
                                    touched as FormikTouched<CollectionFormConfig>
                                  }
                                  fetchedTitles={fetchedTitles}
                                  detectedMediaTypes={detectedMediaTypes}
                                  getTemplatePresets={getTemplatePresets}
                                  isVisible={Boolean(
                                    isCollection &&
                                      values.type &&
                                      (values.type === 'multi-source' ||
                                        values.type === 'filtered_hub' ||
                                        (values.type === 'radarrtag'
                                          ? hasSelectedRadarrTag
                                          : values.type === 'sonarrtag'
                                          ? hasSelectedSonarrTag
                                          : values.subtype))
                                  )}
                                  currentUser={currentUser}
                                  libraries={libraries}
                                  isEditing={Boolean(config.name)}
                                />
                              </div>
                            </div>

                            {/* Item Order - available for all collection types except recently_added */}
                            {values.type !== 'filtered_hub' &&
                              (() => {
                                const isTmdbAdvancedFilters =
                                  typedValues.type === 'tmdb' &&
                                  typedValues.subtype ===
                                    'advanced_custom_tmdb';

                                if (!isTmdbAdvancedFilters) {
                                  return (
                                    <div className="form-row">
                                      <label
                                        htmlFor="sortOrder"
                                        className="text-label"
                                      >
                                        {intl.formatMessage(messages.itemOrder)}
                                      </label>
                                      <div className="form-input-area">
                                        <div className="form-input-field">
                                          <SourceRankResetGuard />
                                          <Field
                                            as="select"
                                            id="sortOrder"
                                            name="sortOrder"
                                            value={
                                              (values as CollectionFormConfig)
                                                .sortOrder || 'default'
                                            }
                                            onChange={(
                                              e: React.ChangeEvent<HTMLSelectElement>
                                            ) => {
                                              setFieldValue(
                                                'sortOrder',
                                                e.target.value
                                              );
                                            }}
                                          >
                                            <>
                                              <option value="default">
                                                {intl.formatMessage(
                                                  messages.defaultOrder
                                                )}
                                              </option>
                                              <option value="reverse">
                                                {intl.formatMessage(
                                                  messages.reverseOrder
                                                )}
                                              </option>
                                              <option value="random">
                                                {intl.formatMessage(
                                                  messages.randomOrder
                                                )}
                                              </option>
                                              <option value="imdb_rating_desc">
                                                {intl.formatMessage(
                                                  messages.imdbRatingDesc
                                                )}
                                              </option>
                                              <option value="imdb_rating_asc">
                                                {intl.formatMessage(
                                                  messages.imdbRatingAsc
                                                )}
                                              </option>
                                              <option value="release_date_desc">
                                                {intl.formatMessage(
                                                  messages.releaseDateDesc
                                                )}
                                              </option>
                                              <option value="release_date_asc">
                                                {intl.formatMessage(
                                                  messages.releaseDateAsc
                                                )}
                                              </option>
                                              <option value="date_added_desc">
                                                {intl.formatMessage(
                                                  messages.dateAddedDesc
                                                )}
                                              </option>
                                              <option value="date_added_asc">
                                                {intl.formatMessage(
                                                  messages.dateAddedAsc
                                                )}
                                              </option>
                                              <option value="alphabetical_asc">
                                                {intl.formatMessage(
                                                  messages.alphabeticalAsc
                                                )}
                                              </option>
                                              <option value="alphabetical_desc">
                                                {intl.formatMessage(
                                                  messages.alphabeticalDesc
                                                )}
                                              </option>
                                              {typedValues.type ===
                                                'comingsoon' &&
                                                typedValues.subtype ===
                                                  'trakt_anticipated' && (
                                                  <option value="source_rank">
                                                    {intl.formatMessage(
                                                      messages.sourceRankOrder
                                                    )}
                                                  </option>
                                                )}
                                            </>
                                          </Field>
                                        </div>
                                      </div>
                                    </div>
                                  );
                                }

                                const selectedLibraryIds =
                                  (typedValues.libraryIds as string[]) || [];
                                const hasAllLibraries =
                                  selectedLibraryIds.includes('all');

                                const selectedLibraries = hasAllLibraries
                                  ? libraries
                                  : selectedLibraryIds
                                      .map((libId) =>
                                        libraries.find((l) => l.key === libId)
                                      )
                                      .filter((l): l is NonNullable<typeof l> =>
                                        Boolean(l)
                                      );

                                const hasMovieLibraries =
                                  selectedLibraries.some(
                                    (l) => l.type === 'movie'
                                  );
                                const hasTvLibraries = selectedLibraries.some(
                                  (l) => l.type === 'show'
                                );

                                return (
                                  <>
                                    {hasMovieLibraries && (
                                      <div className="form-row">
                                        <label
                                          htmlFor="tmdbMovieSortBy"
                                          className="text-label"
                                        >
                                          {intl.formatMessage(
                                            messages.tmdbMovieSortOrder
                                          )}
                                        </label>
                                        <div className="form-input-area">
                                          <div className="form-input-field">
                                            <Field
                                              as="select"
                                              id="tmdbMovieSortBy"
                                              name="tmdbMovieSortBy"
                                              value={
                                                ('tmdbMovieSortBy' in values &&
                                                  values.tmdbMovieSortBy) ||
                                                'popularity.desc'
                                              }
                                              onChange={(
                                                e: React.ChangeEvent<HTMLSelectElement>
                                              ) => {
                                                setFieldValue(
                                                  'tmdbMovieSortBy',
                                                  e.target.value
                                                );
                                              }}
                                            >
                                              <option value="popularity.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortPopularityDesc
                                                )}
                                              </option>
                                              <option value="popularity.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortPopularityAsc
                                                )}
                                              </option>
                                              <option value="random">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRandom
                                                )}
                                              </option>
                                              <option value="primary_release_date.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortMovieReleaseDateDesc
                                                )}
                                              </option>
                                              <option value="primary_release_date.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortMovieReleaseDateAsc
                                                )}
                                              </option>
                                              <option value="revenue.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRevenueDesc
                                                )}
                                              </option>
                                              <option value="revenue.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRevenueAsc
                                                )}
                                              </option>
                                              <option value="vote_average.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRatingDesc
                                                )}
                                              </option>
                                              <option value="vote_average.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRatingAsc
                                                )}
                                              </option>
                                              <option value="vote_count.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortVoteCountDesc
                                                )}
                                              </option>
                                              <option value="vote_count.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortVoteCountAsc
                                                )}
                                              </option>
                                              <option value="title.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortTitleAsc
                                                )}
                                              </option>
                                              <option value="title.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortTitleDesc
                                                )}
                                              </option>
                                              <option value="original_title.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortOriginalTitleAsc
                                                )}
                                              </option>
                                              <option value="original_title.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortOriginalTitleDesc
                                                )}
                                              </option>
                                            </Field>
                                          </div>
                                        </div>
                                      </div>
                                    )}

                                    {hasTvLibraries && (
                                      <div className="form-row">
                                        <label
                                          htmlFor="tmdbTvSortBy"
                                          className="text-label"
                                        >
                                          {intl.formatMessage(
                                            messages.tmdbTvSortOrder
                                          )}
                                        </label>
                                        <div className="form-input-area">
                                          <div className="form-input-field">
                                            <Field
                                              as="select"
                                              id="tmdbTvSortBy"
                                              name="tmdbTvSortBy"
                                              value={
                                                ('tmdbTvSortBy' in values &&
                                                  values.tmdbTvSortBy) ||
                                                'popularity.desc'
                                              }
                                              onChange={(
                                                e: React.ChangeEvent<HTMLSelectElement>
                                              ) => {
                                                setFieldValue(
                                                  'tmdbTvSortBy',
                                                  e.target.value
                                                );
                                              }}
                                            >
                                              <option value="popularity.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortPopularityDesc
                                                )}
                                              </option>
                                              <option value="popularity.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortPopularityAsc
                                                )}
                                              </option>
                                              <option value="random">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRandom
                                                )}
                                              </option>
                                              <option value="first_air_date.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortTvFirstAirDateDesc
                                                )}
                                              </option>
                                              <option value="first_air_date.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortTvFirstAirDateAsc
                                                )}
                                              </option>
                                              <option value="vote_average.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRatingDesc
                                                )}
                                              </option>
                                              <option value="vote_average.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortRatingAsc
                                                )}
                                              </option>
                                              <option value="vote_count.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortVoteCountDesc
                                                )}
                                              </option>
                                              <option value="vote_count.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortVoteCountAsc
                                                )}
                                              </option>
                                              <option value="name.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortNameAsc
                                                )}
                                              </option>
                                              <option value="name.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortNameDesc
                                                )}
                                              </option>
                                              <option value="original_name.asc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortOriginalNameAsc
                                                )}
                                              </option>
                                              <option value="original_name.desc">
                                                {intl.formatMessage(
                                                  messages.tmdbSortOriginalNameDesc
                                                )}
                                              </option>
                                            </Field>
                                          </div>
                                        </div>
                                      </div>
                                    )}
                                  </>
                                );
                              })()}

                            {/* Collection Visibility */}
                            <div className="form-row">
                              <div className="text-label">
                                {intl.formatMessage(messages.visibility)}
                              </div>
                              <div className="form-input-area">
                                {membership && (
                                  <RotationMemberNotice
                                    membership={membership}
                                  />
                                )}
                                <VisibilitySection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                  isEnhancedForm={false}
                                  isDefaultPlexHub={isHub}
                                  restrictToLibraryOnly={
                                    (values.type === 'tmdb' &&
                                      values.subtype === 'auto_franchise') ||
                                    (values.type === 'plex' &&
                                      (values.subtype === 'directors' ||
                                        values.subtype === 'actors'))
                                  }
                                  restrictToServerOwnerOnly={
                                    values.type === 'overseerr' &&
                                    values.subtype === 'server_owner'
                                  }
                                  restrictUsersOnly={
                                    values.type === 'overseerr' &&
                                    values.subtype === 'users'
                                  }
                                />
                                {isEssentialsRender && (
                                  <p className="mt-1 text-sm text-orange-400">
                                    {intl.formatMessage(
                                      messages.essentialsVisibilityHint
                                    )}
                                  </p>
                                )}
                              </div>
                            </div>

                            {/* Target User */}
                            {supportsTargetUser(
                              values.type,
                              values.subtype
                            ) && (
                              <div className="form-row">
                                <label
                                  htmlFor="targetUserId"
                                  className="text-label"
                                >
                                  {intl.formatMessage(messages.targetUser)}
                                </label>
                                <div className="form-input-area">
                                  <div className="form-input-field">
                                    <Field
                                      as="select"
                                      id="targetUserId"
                                      name="targetUserId"
                                      value={values.targetUserId || ''}
                                      onChange={(
                                        e: React.ChangeEvent<HTMLSelectElement>
                                      ) => {
                                        const selectedId = e.target.value;
                                        if (selectedId) {
                                          const user = plexUsers?.find(
                                            (u) => u.id === selectedId
                                          );
                                          setFieldValue(
                                            'targetUserId',
                                            selectedId
                                          );
                                          setFieldValue(
                                            'targetUserLabel',
                                            user ? user.title : ''
                                          );
                                        } else {
                                          setFieldValue(
                                            'targetUserId',
                                            undefined
                                          );
                                          setFieldValue(
                                            'targetUserLabel',
                                            undefined
                                          );
                                        }
                                      }}
                                    >
                                      <option value="">
                                        {intl.formatMessage(
                                          messages.targetUserNone
                                        )}
                                      </option>
                                      {plexUsers?.map((user) => (
                                        <option key={user.id} value={user.id}>
                                          {user.title}
                                        </option>
                                      ))}
                                    </Field>
                                  </div>
                                  <p className="mt-1 text-sm text-gray-400">
                                    {intl.formatMessage(
                                      messages.targetUserHint
                                    )}
                                  </p>
                                  {values.targetUserId &&
                                    values.visibilityConfig?.usersHome && (
                                      <div className="mt-2 rounded border border-orange-500/20 bg-orange-500/10 p-2 text-xs text-orange-300">
                                        ⚠️{' '}
                                        {intl.formatMessage(
                                          messages.targetUserHomeConflict
                                        )}
                                      </div>
                                    )}
                                </div>
                              </div>
                            )}

                            {/* Randomize Home Order */}
                            <div className="form-input-area">
                              <div className="flex items-center">
                                <Field
                                  type="checkbox"
                                  id="randomizeHomeOrder"
                                  name="randomizeHomeOrder"
                                  className="form-checkbox"
                                />
                                <label
                                  htmlFor="randomizeHomeOrder"
                                  className="ml-2 text-sm text-gray-300"
                                >
                                  {intl.formatMessage(
                                    messages.shufflePositionLabel
                                  )}
                                </label>
                              </div>
                              <div className="label-tip mt-2">
                                {intl.formatMessage(
                                  messages.shufflePositionHelp
                                )}
                              </div>
                            </div>

                            {/* Max Items */}
                            <div className="form-row">
                              <label
                                htmlFor="collectionMaxItems"
                                className="text-label"
                              >
                                {intl.formatMessage(messages.maxItems)}
                              </label>
                              <div className="form-input-area">
                                <div className="form-input-field">
                                  <Field
                                    type="text"
                                    inputMode="numeric"
                                    id="collectionMaxItems"
                                    name="maxItems"
                                    className="short"
                                  />
                                </div>
                                {errors.maxItems && touched.maxItems && (
                                  <div className="error">
                                    {String(errors.maxItems)}
                                  </div>
                                )}
                                <div className="label-tip">
                                  {intl.formatMessage(
                                    messages.limitCollectionItems,
                                    {
                                      smartCollectionNote:
                                        values.type === 'filtered_hub'
                                          ? intl.formatMessage(
                                              messages.limitCollectionItemsSmartNote
                                            )
                                          : '',
                                    }
                                  )}
                                </div>
                              </div>
                            </div>

                            {/* Smart Collection - Show Unwatched Only */}
                            {/* Hide for: recently_added (already smart), multi-collection patterns, and essentials */}
                            {values.type !== 'filtered_hub' &&
                              !(
                                (values.type === 'tmdb' &&
                                  values.subtype === 'auto_franchise') ||
                                (values.type === 'plex' &&
                                  (values.subtype === 'directors' ||
                                    values.subtype === 'actors'))
                              ) &&
                              !isEssentialsRender && (
                                <div className="form-row">
                                  <label className="text-label">
                                    {intl.formatMessage(
                                      messages.smartCollectionToggle
                                    )}
                                  </label>
                                  <div className="form-input-area">
                                    <div className="flex items-center">
                                      <Field
                                        type="checkbox"
                                        id="showUnwatchedOnly"
                                        name="showUnwatchedOnly"
                                        className="form-checkbox"
                                      />
                                      <label
                                        htmlFor="showUnwatchedOnly"
                                        className="ml-2 text-sm text-gray-300"
                                      >
                                        {intl.formatMessage(
                                          messages.showUnwatchedOnlyDescription
                                        )}
                                      </label>
                                    </div>
                                    <div className="mt-2 text-xs text-gray-400">
                                      {intl.formatMessage(
                                        messages.smartCollectionHelp
                                      )}
                                    </div>
                                    {/* Filter Unwatched + Sort Order - only shown when showUnwatchedOnly is enabled */}
                                    {values.showUnwatchedOnly && (
                                      <div className="form-row">
                                        <div className="form-input-area">
                                          <div className="flex items-center">
                                            <Field
                                              type="checkbox"
                                              id="filterUnwatched"
                                              name="filterUnwatched"
                                              className="form-checkbox"
                                            />
                                            <label
                                              htmlFor="filterUnwatched"
                                              className="ml-2 text-sm text-gray-300"
                                            >
                                              {intl.formatMessage(
                                                messages.filterUnwatched
                                              )}
                                            </label>
                                          </div>
                                        </div>
                                      </div>
                                    )}
                                    {/* Smart Collection Sort Order - only show when showUnwatchedOnly is enabled */}
                                    {values.showUnwatchedOnly && (
                                      <div className="form-row">
                                        <label
                                          htmlFor="smartCollectionSort"
                                          className="text-label"
                                        >
                                          {intl.formatMessage(
                                            messages.smartCollectionSort
                                          )}
                                        </label>
                                        <div className="form-input-area">
                                          <div className="form-input-field">
                                            <Field
                                              as="select"
                                              id="smartCollectionSort"
                                              name="smartCollectionSort"
                                              value={
                                                values.smartCollectionSort
                                                  ?.value ||
                                                SMART_COLLECTION_SORT_OPTIONS[5]
                                                  .value // Default to release date (newest first)
                                              }
                                              onChange={(
                                                e: React.ChangeEvent<HTMLSelectElement>
                                              ) => {
                                                const selectedOption =
                                                  SMART_COLLECTION_SORT_OPTIONS.find(
                                                    (option) =>
                                                      option.value ===
                                                      e.target.value
                                                  );
                                                if (selectedOption) {
                                                  setFieldValue(
                                                    'smartCollectionSort',
                                                    selectedOption
                                                  );
                                                }
                                              }}
                                            >
                                              {SMART_COLLECTION_SORT_OPTIONS.map(
                                                (option) => (
                                                  <option
                                                    key={option.value}
                                                    value={option.value}
                                                  >
                                                    {option.label}
                                                  </option>
                                                )
                                              )}
                                            </Field>
                                          </div>
                                          <div className="mt-2 text-xs text-gray-400">
                                            {intl.formatMessage(
                                              messages.smartCollectionSortNote
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )}

                            {/* Custom Poster Section */}
                            {isCollection &&
                              (values.libraryIds?.length > 0 ||
                                values.libraryId) && (
                                <div className="form-row">
                                  <label
                                    htmlFor="customPoster"
                                    className="text-label"
                                  >
                                    {intl.formatMessage(messages.customPoster)}
                                  </label>
                                  <div className="form-input-area">
                                    <PosterUploadSection
                                      values={
                                        typedValues as CollectionFormConfig
                                      }
                                      setFieldValue={setFieldValue}
                                      addToast={addToast}
                                      fieldId="customPoster"
                                      libraries={libraries}
                                      selectedLibraryIds={
                                        values.libraryIds || []
                                      }
                                      isAgregarrCollection={isCollection}
                                    />
                                  </div>
                                </div>
                              )}

                            {/* Wallpapers and Theme - only for collections and pre-existing, not hubs */}
                            {!isHub && (
                              <div className="form-row">
                                <label className="text-label">
                                  {intl.formatMessage(
                                    messages.wallpapersAndTheme
                                  )}
                                </label>
                                <div className="form-input-area">
                                  {/* Enable Wallpaper Checkbox */}
                                  <div className="mb-4">
                                    <div className="flex items-center">
                                      <Field
                                        type="checkbox"
                                        id="enableCustomWallpaper"
                                        name="enableCustomWallpaper"
                                        className="form-checkbox"
                                      />
                                      <label
                                        htmlFor="enableCustomWallpaper"
                                        className="ml-2 text-sm text-gray-300"
                                      >
                                        {intl.formatMessage(
                                          messages.enableCustomWallpaper
                                        )}
                                      </label>
                                    </div>
                                    {values.enableCustomWallpaper &&
                                      (values.libraryIds?.length > 0 ||
                                        values.libraryId) && (
                                        <div className="mt-3">
                                          <WallpaperUploadSection
                                            values={
                                              typedValues as CollectionFormConfig
                                            }
                                            setFieldValue={setFieldValue}
                                            addToast={addToast}
                                            fieldId="customWallpaper"
                                            libraries={libraries}
                                            selectedLibraryIds={
                                              values.libraryIds || []
                                            }
                                          />
                                        </div>
                                      )}
                                  </div>

                                  {/* Enable Summary Checkbox */}
                                  <div className="mb-4">
                                    <div className="flex items-center">
                                      <Field
                                        type="checkbox"
                                        id="enableCustomSummary"
                                        name="enableCustomSummary"
                                        className="form-checkbox"
                                      />
                                      <label
                                        htmlFor="enableCustomSummary"
                                        className="ml-2 text-sm text-gray-300"
                                      >
                                        {intl.formatMessage(
                                          messages.enableCustomSummary
                                        )}
                                      </label>
                                    </div>
                                    {values.enableCustomSummary && (
                                      <div className="mt-3">
                                        <Field
                                          as="textarea"
                                          id="customSummary"
                                          name="customSummary"
                                          rows={4}
                                          className="w-full resize-none rounded-md border border-stone-600 bg-stone-800 px-3 py-2 text-sm text-white placeholder-stone-400 focus:border-orange-500 focus:outline-none"
                                          placeholder={intl.formatMessage(
                                            messages.customSummaryPlaceholder
                                          )}
                                        />
                                        <div className="label-tip mt-1">
                                          {intl.formatMessage(
                                            messages.customSummaryHelp
                                          )}
                                        </div>
                                      </div>
                                    )}
                                  </div>

                                  {/* Sort Title Override */}
                                  {showSortTitleField &&
                                    !(
                                      values.type === 'plex' &&
                                      values.subtype === 'separator'
                                    ) && (
                                      <div className="form-row">
                                        <label
                                          htmlFor="sortTitleOverride"
                                          className="text-label"
                                        >
                                          {intl.formatMessage(
                                            messages.sortTitle
                                          )}
                                        </label>
                                        <div className="form-input-area">
                                          <Field
                                            type="text"
                                            id="sortTitleOverride"
                                            name="sortTitleOverride"
                                            placeholder={
                                              agregarrSortTitle ||
                                              intl.formatMessage(
                                                messages.sortTitlePlaceholder
                                              )
                                            }
                                            className="block w-full rounded-md border border-stone-600 bg-stone-800 px-3 py-2 text-sm text-white placeholder-stone-400 focus:border-orange-500 focus:outline-none"
                                          />
                                          <div className="label-tip mt-1">
                                            {isMultiCollectionSortTitleField(
                                              values.type,
                                              values.subtype
                                            )
                                              ? intl.formatMessage(
                                                  messages.sortTitleGroupHelp
                                                )
                                              : intl.formatMessage(
                                                  messages.sortTitleHelp
                                                )}
                                          </div>
                                          {plexEditedSortTitle && (
                                            <div className="label-tip mt-1 text-orange-300">
                                              {intl.formatMessage(
                                                messages.sortTitleEditedInPlex,
                                                { value: plexEditedSortTitle }
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      </div>
                                    )}

                                  {/* Enable Theme Checkbox */}
                                  <div className="mb-4">
                                    <div className="flex items-center">
                                      <Field
                                        type="checkbox"
                                        id="enableCustomTheme"
                                        name="enableCustomTheme"
                                        className="form-checkbox"
                                      />
                                      <label
                                        htmlFor="enableCustomTheme"
                                        className="ml-2 text-sm text-gray-300"
                                      >
                                        {intl.formatMessage(
                                          messages.enableCustomTheme
                                        )}
                                      </label>
                                    </div>
                                    {values.enableCustomTheme &&
                                      (values.libraryIds?.length > 0 ||
                                        values.libraryId) && (
                                        <div className="mt-3">
                                          <ThemeUploadSection
                                            values={
                                              typedValues as CollectionFormConfig
                                            }
                                            setFieldValue={setFieldValue}
                                            addToast={addToast}
                                            fieldId="customTheme"
                                            libraries={libraries}
                                            selectedLibraryIds={
                                              values.libraryIds || []
                                            }
                                          />
                                        </div>
                                      )}
                                  </div>
                                </div>
                              </div>
                            )}

                            <div className="form-row">
                              <label
                                htmlFor="timeRestrictions"
                                className="text-label"
                              >
                                {intl.formatMessage(messages.timeRestrictions)}
                              </label>
                              <div className="form-input-area">
                                <TimeRestrictionsSection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                  isEnhancedForm={false}
                                  isDefaultPlexHub={isHub}
                                  isPreExisting={isPreExisting}
                                />
                              </div>
                            </div>

                            {/* Collection Mutual Exclusion - only for Agregarr-created collections */}
                            {isCollection && !isEpisodeHub(typedValues) && (
                              <CollectionExclusionSection
                                values={typedValues as CollectionFormConfig}
                                setFieldValue={setFieldValue}
                                allCollectionConfigs={
                                  allCollectionConfigs || []
                                }
                              />
                            )}

                            {isCollection &&
                              typedValues.type !== 'filtered_hub' &&
                              !(
                                typedValues.type === 'plex' &&
                                (typedValues.subtype === 'directors' ||
                                  typedValues.subtype === 'actors')
                              ) && (
                                <LabelExclusionSection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                />
                              )}

                            {/* Coming Soon Monitored Server/Tag Settings */}
                            {typedValues.type === 'comingsoon' &&
                              typedValues.subtype === 'monitored' && (
                                <div className="form-row">
                                  <label className="text-label">
                                    {intl.formatMessage(
                                      messages.comingSoonServerSettings
                                    )}
                                  </label>
                                  <div className="form-input-area">
                                    <ComingSoonServerSection
                                      values={
                                        typedValues as CollectionFormConfig
                                      }
                                      setFieldValue={setFieldValue}
                                    />
                                  </div>
                                </div>
                              )}

                            {/* Coming Soon Monitored mid-season episodes */}
                            {typedValues.type === 'comingsoon' &&
                              typedValues.subtype === 'monitored' && (
                                <div className="form-row">
                                  <label
                                    htmlFor="comingSoonIncludeMidSeason"
                                    className="text-label"
                                  >
                                    {intl.formatMessage(
                                      messages.includeMidSeason
                                    )}
                                  </label>
                                  <div className="form-input-area">
                                    <Field
                                      type="checkbox"
                                      id="comingSoonIncludeMidSeason"
                                      name="comingSoonIncludeMidSeason"
                                      className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                    />
                                    <p className="mt-1 text-xs text-gray-400">
                                      {intl.formatMessage(
                                        messages.includeMidSeasonHelp
                                      )}
                                    </p>
                                  </div>
                                </div>
                              )}

                            {usesImdbRandomLists(typedValues) && (
                              <div className="form-row">
                                <label
                                  htmlFor="imdbSkipNewsLists"
                                  className="text-label"
                                >
                                  {intl.formatMessage(messages.skipNewsLists)}
                                </label>
                                <div className="form-input-area">
                                  <Field
                                    type="checkbox"
                                    id="imdbSkipNewsLists"
                                    name="imdbSkipNewsLists"
                                    className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                  />
                                  <p className="mt-1 text-xs text-gray-400">
                                    {intl.formatMessage(
                                      messages.skipNewsListsHelp
                                    )}
                                  </p>
                                </div>
                              </div>
                            )}

                            {/* Placeholder Creation - show for external sources that can have missing items */}
                            {/* Hide for: overseerr, tautulli, recently_added, plex directors/actors, essentials */}
                            {typedValues.type &&
                              typedValues.type !== 'overseerr' &&
                              typedValues.type !== 'tautulli' &&
                              typedValues.type !== 'filtered_hub' &&
                              !(
                                typedValues.type === 'plex' &&
                                (typedValues.subtype === 'directors' ||
                                  typedValues.subtype === 'actors')
                              ) &&
                              !isEssentialsRender && (
                                <div className="form-row">
                                  <label
                                    htmlFor="createPlaceholdersForMissing"
                                    className="text-label"
                                  >
                                    {intl.formatMessage(
                                      messages.placeholderCreation
                                    )}
                                  </label>
                                  <div className="form-input-area">
                                    <div className="flex items-center">
                                      <Field
                                        type="checkbox"
                                        id="createPlaceholdersForMissing"
                                        name="createPlaceholdersForMissing"
                                        className={`form-checkbox ${
                                          typedValues.type === 'comingsoon'
                                            ? 'cursor-not-allowed opacity-50'
                                            : ''
                                        }`}
                                        checked={
                                          typedValues.type === 'comingsoon'
                                            ? true
                                            : typedValues.createPlaceholdersForMissing
                                        }
                                        disabled={
                                          typedValues.type === 'comingsoon'
                                        }
                                      />
                                      <span
                                        className={`ml-2 text-sm ${
                                          typedValues.type === 'comingsoon'
                                            ? 'text-gray-500'
                                            : 'text-gray-300'
                                        }`}
                                      >
                                        {intl.formatMessage(
                                          messages.createPlaceholdersForMissing
                                        )}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-xs text-gray-400">
                                      {intl.formatMessage(
                                        messages.placeholderCreationHelp
                                      )}
                                    </p>

                                    {/* Warning when placeholder creation enabled but no root folders configured */}
                                    {(() => {
                                      if (
                                        !typedValues.createPlaceholdersForMissing
                                      )
                                        return null;

                                      const selectedLibraryIds =
                                        typedValues.libraryIds || [];

                                      // Don't show warning if no libraries selected yet
                                      if (selectedLibraryIds.length === 0)
                                        return null;

                                      // Find which specific libraries are missing folders
                                      const librariesMissingFolders =
                                        selectedLibraryIds.filter((libId) => {
                                          return !(
                                            settingsData
                                              ?.placeholderMovieRootFolders?.[
                                              libId
                                            ] ||
                                            settingsData
                                              ?.placeholderTVRootFolders?.[
                                              libId
                                            ]
                                          );
                                        });

                                      if (librariesMissingFolders.length === 0)
                                        return null;

                                      // Get library names for display
                                      const missingLibraryNames =
                                        librariesMissingFolders.map((libId) => {
                                          const library = libraries?.find(
                                            (lib) => lib.key === libId
                                          );
                                          return (
                                            library?.name || `Library ${libId}`
                                          );
                                        });

                                      const count = missingLibraryNames.length;
                                      const namesText =
                                        missingLibraryNames.join(', ');

                                      return (
                                        <div className="mt-3 rounded-md bg-yellow-900 bg-opacity-30 p-3 ring-1 ring-yellow-600">
                                          <div className="flex">
                                            <div className="flex-shrink-0">
                                              <svg
                                                className="h-4 w-4 text-yellow-400"
                                                xmlns="http://www.w3.org/2000/svg"
                                                viewBox="0 0 20 20"
                                                fill="currentColor"
                                                aria-hidden="true"
                                              >
                                                <path
                                                  fillRule="evenodd"
                                                  d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
                                                  clipRule="evenodd"
                                                />
                                              </svg>
                                            </div>
                                            <div className="ml-2 flex-1">
                                              <p className="text-xs font-medium text-yellow-300">
                                                {intl.formatMessage(
                                                  messages.placeholderRootFoldersRequired
                                                )}
                                              </p>
                                              <p className="mt-1 text-xs text-yellow-200">
                                                <FormattedMessage
                                                  {...messages.placeholderFoldersNotConfigured}
                                                  values={{
                                                    pluralLibrary:
                                                      count > 1
                                                        ? 'libraries'
                                                        : 'library',
                                                    pluralNeed:
                                                      count > 1
                                                        ? 'need'
                                                        : 'needs',
                                                    namesText,
                                                    libraryCount:
                                                      count > 1
                                                        ? 'these libraries'
                                                        : 'this library',
                                                    strong: (chunks) => (
                                                      <strong>{chunks}</strong>
                                                    ),
                                                  }}
                                                />
                                              </p>
                                              <div className="mt-2">
                                                <a
                                                  href="/settings/downloads"
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="inline-flex items-center gap-1.5 rounded-md bg-yellow-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-yellow-500 focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:ring-offset-2 focus:ring-offset-stone-900"
                                                >
                                                  {intl.formatMessage(
                                                    messages.configureDownloads
                                                  )}
                                                  <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
                                                </a>
                                              </div>
                                            </div>
                                          </div>
                                        </div>
                                      );
                                    })()}

                                    {/* YouTube cookies status */}
                                    {placeholdersEnabled(typedValues) &&
                                      !settingsData?.skipYoutubeTrailerDownloads &&
                                      youtubeCookiesStatus &&
                                      !youtubeCookiesStatus.valid && (
                                        <div className="mt-3 rounded-md bg-yellow-900 bg-opacity-30 p-3 ring-1 ring-yellow-600">
                                          <div className="flex">
                                            <div className="flex-shrink-0">
                                              <svg
                                                className="h-4 w-4 text-yellow-400"
                                                xmlns="http://www.w3.org/2000/svg"
                                                viewBox="0 0 20 20"
                                                fill="currentColor"
                                                aria-hidden="true"
                                              >
                                                <path
                                                  fillRule="evenodd"
                                                  d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
                                                  clipRule="evenodd"
                                                />
                                              </svg>
                                            </div>
                                            <div className="ml-2 flex-1">
                                              <p className="text-xs font-medium text-yellow-300">
                                                {intl.formatMessage(
                                                  messages.youtubeCookiesNotConfigured
                                                )}
                                              </p>
                                              <p className="mt-1 text-xs text-yellow-200">
                                                {intl.formatMessage(
                                                  messages.youtubeCookiesWarningMessage,
                                                  {
                                                    cookiesPath: (
                                                      <code className="rounded bg-yellow-950 px-1 py-0.5 font-mono">
                                                        youtube-cookies.txt
                                                      </code>
                                                    ),
                                                  }
                                                )}
                                              </p>
                                              <div className="mt-2">
                                                <a
                                                  href="/settings/downloads"
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  className="inline-flex items-center gap-1.5 rounded-md bg-yellow-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-yellow-500 focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:ring-offset-2 focus:ring-offset-stone-900"
                                                >
                                                  {intl.formatMessage(
                                                    messages.configureDownloads
                                                  )}
                                                  <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
                                                </a>
                                              </div>
                                            </div>
                                          </div>
                                        </div>
                                      )}

                                    {/* YouTube cookies success message */}
                                    {placeholdersEnabled(typedValues) &&
                                      !settingsData?.skipYoutubeTrailerDownloads &&
                                      youtubeCookiesStatus &&
                                      youtubeCookiesStatus.valid && (
                                        <div className="mt-3 rounded-md bg-stone-800 p-3 ring-1 ring-stone-600">
                                          <div className="flex">
                                            <div className="flex-shrink-0">
                                              <svg
                                                className="h-4 w-4 text-green-400"
                                                xmlns="http://www.w3.org/2000/svg"
                                                viewBox="0 0 20 20"
                                                fill="currentColor"
                                                aria-hidden="true"
                                              >
                                                <path
                                                  fillRule="evenodd"
                                                  d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z"
                                                  clipRule="evenodd"
                                                />
                                              </svg>
                                            </div>
                                            <div className="ml-2 flex-1">
                                              <p className="text-xs font-medium text-stone-300">
                                                {intl.formatMessage(
                                                  messages.youtubeCookiesConfigured
                                                )}
                                              </p>
                                              <p className="mt-1 text-xs text-stone-400">
                                                {intl.formatMessage(
                                                  messages.youtubeCookiesConfiguredMessage,
                                                  {
                                                    cookiesPath: (
                                                      <code className="rounded bg-stone-700 px-1 py-0.5 font-mono">
                                                        youtube-cookies.txt
                                                      </code>
                                                    ),
                                                  }
                                                )}
                                              </p>
                                            </div>
                                          </div>
                                        </div>
                                      )}

                                    {/* Info alert about Filtered Plex Hubs */}
                                    {placeholdersEnabled(typedValues) && (
                                      <div className="mt-3">
                                        <Alert type="info">
                                          <p className="font-medium">
                                            {intl.formatMessage(
                                              messages.filteredPlexHubInfo
                                            )}
                                          </p>
                                          <p className="mt-1.5">
                                            {intl.formatMessage(
                                              messages.filteredPlexHubDescription
                                            )}
                                          </p>
                                        </Alert>
                                      </div>
                                    )}

                                    {/* Placeholder options - show when enabled */}
                                    {placeholdersEnabled(typedValues) && (
                                      <div className="mt-4 space-y-4 rounded-lg bg-stone-800 p-4">
                                        {/* Days Ahead */}
                                        <div>
                                          <label
                                            htmlFor="placeholderDaysAhead"
                                            className="block text-sm font-medium text-gray-300"
                                          >
                                            {intl.formatMessage(
                                              messages.daysAhead
                                            )}
                                          </label>
                                          <Field
                                            type="number"
                                            id="placeholderDaysAhead"
                                            name="placeholderDaysAhead"
                                            min="1"
                                            placeholder="90"
                                            className="mt-1 w-24 rounded-md border border-stone-500 bg-stone-700 px-3 py-2 text-white"
                                          />
                                          <p className="mt-1 text-xs text-gray-400">
                                            {intl.formatMessage(
                                              messages.daysAheadHelp
                                            )}
                                          </p>
                                        </div>

                                        {(typedValues.type === 'comingsoon' ||
                                          typedValues.type ===
                                            'multi-source') && (
                                          <div>
                                            <label className="flex items-center gap-2">
                                              <Field
                                                type="checkbox"
                                                name="placeholderSkipEstimatedDates"
                                                className="h-4 w-4 rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                              />
                                              <span className="text-sm text-gray-300">
                                                {intl.formatMessage(
                                                  messages.skipEstimatedDates
                                                )}
                                              </span>
                                            </label>
                                            <p className="mt-1 text-xs text-gray-400">
                                              {intl.formatMessage(
                                                messages.skipEstimatedDatesHelp
                                              )}
                                            </p>
                                          </div>
                                        )}

                                        {/* Released Items section */}
                                        <div>
                                          <label className="block text-sm font-medium text-gray-300">
                                            {intl.formatMessage(
                                              messages.releasedItems
                                            )}
                                          </label>
                                          <div className="mt-2 space-y-2">
                                            <label className="flex items-center gap-2">
                                              <Field
                                                type="radio"
                                                name="includeAllReleasedItems"
                                                value="true"
                                                checked={
                                                  typedValues.includeAllReleasedItems ===
                                                  true
                                                }
                                                onChange={() =>
                                                  setFieldValue(
                                                    'includeAllReleasedItems',
                                                    true
                                                  )
                                                }
                                                className="h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                              />
                                              <span className="text-sm text-gray-300">
                                                {intl.formatMessage(
                                                  messages.includeAllReleasedItems
                                                )}
                                              </span>
                                            </label>
                                            <label className="flex items-center gap-2">
                                              <Field
                                                type="radio"
                                                name="includeAllReleasedItems"
                                                value="false"
                                                checked={
                                                  typedValues.includeAllReleasedItems ===
                                                  false
                                                }
                                                onChange={() =>
                                                  setFieldValue(
                                                    'includeAllReleasedItems',
                                                    false
                                                  )
                                                }
                                                className="h-4 w-4 border-gray-300 text-indigo-600 focus:ring-indigo-500"
                                              />
                                              <span className="text-sm text-gray-300">
                                                {intl.formatMessage(
                                                  messages.onlyRecentlyReleased
                                                )}
                                              </span>
                                              <Field
                                                type="number"
                                                id="placeholderReleasedDays"
                                                name="placeholderReleasedDays"
                                                min="0"
                                                placeholder="14"
                                                disabled={
                                                  typedValues.includeAllReleasedItems !==
                                                  false
                                                }
                                                className="w-20 rounded-md border border-stone-500 bg-stone-700 px-2 py-1 text-white disabled:opacity-50"
                                              />
                                              <span className="text-sm text-gray-300">
                                                {intl.formatMessage(
                                                  messages.days
                                                )}
                                              </span>
                                            </label>
                                          </div>
                                          <p className="mt-1 text-xs text-gray-400">
                                            {typedValues.includeAllReleasedItems
                                              ? intl.formatMessage(
                                                  messages.includeAllReleasedItemsHelp
                                                )
                                              : intl.formatMessage(
                                                  messages.onlyRecentlyReleasedHelp
                                                )}
                                          </p>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )}

                            {/* Placeholder Filters - collapsible */}
                            {placeholdersEnabled(typedValues) && (
                              <div className="mt-4 border-t border-stone-600 pt-4">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setShowPlaceholderFilters(
                                      !showPlaceholderFilters
                                    )
                                  }
                                  className="flex w-full items-center justify-between text-sm font-medium text-gray-300"
                                >
                                  <span>
                                    {intl.formatMessage(
                                      messages.placeholderFilters
                                    )}
                                  </span>
                                  {showPlaceholderFilters ? (
                                    <ChevronUpIcon className="h-4 w-4" />
                                  ) : (
                                    <ChevronDownIcon className="h-4 w-4" />
                                  )}
                                </button>
                                <p className="mt-1 text-xs text-gray-400">
                                  {intl.formatMessage(
                                    messages.placeholderFiltersHelp
                                  )}
                                </p>
                                {showPlaceholderFilters && (
                                  <div className="mt-3 space-y-4">
                                    {/* Minimum Year */}
                                    <div>
                                      <label
                                        htmlFor="placeholderMinimumYear"
                                        className="mb-1 block text-sm font-medium text-gray-200"
                                      >
                                        {intl.formatMessage(
                                          messages.placeholderMinimumYear
                                        )}
                                      </label>
                                      <Field
                                        type="number"
                                        id="placeholderMinimumYear"
                                        name="placeholderMinimumYear"
                                        min="0"
                                        placeholder="0"
                                        className="short"
                                      />
                                      <div className="label-tip mt-1">
                                        {intl.formatMessage(
                                          messages.placeholderMinimumYearHelp
                                        )}
                                      </div>
                                    </div>

                                    {/* Minimum IMDb Rating */}
                                    <div>
                                      <label
                                        htmlFor="placeholderMinimumImdbRating"
                                        className="mb-1 block text-sm font-medium text-gray-200"
                                      >
                                        {intl.formatMessage(
                                          messages.placeholderMinimumImdbRating
                                        )}
                                      </label>
                                      <Field
                                        type="text"
                                        inputMode="decimal"
                                        id="placeholderMinimumImdbRating"
                                        name="placeholderMinimumImdbRating"
                                        placeholder="0"
                                        className="short"
                                      />
                                      <div className="label-tip mt-1">
                                        {intl.formatMessage(
                                          messages.placeholderMinimumImdbRatingHelp
                                        )}
                                      </div>
                                    </div>

                                    {/* Minimum Rotten Tomatoes Rating */}
                                    <div>
                                      <label
                                        htmlFor="placeholderMinimumRottenTomatoesRating"
                                        className="mb-1 block text-sm font-medium text-gray-200"
                                      >
                                        {intl.formatMessage(
                                          messages.placeholderMinimumRottenTomatoesRating
                                        )}
                                      </label>
                                      <Field
                                        type="text"
                                        inputMode="decimal"
                                        id="placeholderMinimumRottenTomatoesRating"
                                        name="placeholderMinimumRottenTomatoesRating"
                                        placeholder="0"
                                        className="short"
                                      />
                                      <div className="label-tip mt-1">
                                        {intl.formatMessage(
                                          messages.placeholderMinimumRottenTomatoesRatingHelp
                                        )}
                                      </div>
                                    </div>

                                    {/* Minimum RT Audience Rating */}
                                    <div>
                                      <label
                                        htmlFor="placeholderMinimumRottenTomatoesAudienceRating"
                                        className="mb-1 block text-sm font-medium text-gray-200"
                                      >
                                        {intl.formatMessage(
                                          messages.placeholderMinimumRottenTomatoesAudienceRating
                                        )}
                                      </label>
                                      <Field
                                        type="text"
                                        inputMode="decimal"
                                        id="placeholderMinimumRottenTomatoesAudienceRating"
                                        name="placeholderMinimumRottenTomatoesAudienceRating"
                                        placeholder="0"
                                        className="short"
                                      />
                                      <div className="label-tip mt-1">
                                        {intl.formatMessage(
                                          messages.placeholderMinimumRottenTomatoesAudienceRatingHelp
                                        )}
                                      </div>
                                    </div>

                                    {/* Genre Filter */}
                                    <FilterWithMode
                                      filterType="genres"
                                      mode={
                                        typedValues.placeholderFilterSettings
                                          ?.genres?.mode || 'exclude'
                                      }
                                      selectedValues={
                                        typedValues.placeholderFilterSettings
                                          ?.genres?.values || []
                                      }
                                      onModeChange={(mode) => {
                                        const currentValues =
                                          typedValues.placeholderFilterSettings
                                            ?.genres?.values || [];
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            genres: {
                                              mode,
                                              values: currentValues,
                                            },
                                          }
                                        );
                                      }}
                                      onValuesChange={(selectedValues) => {
                                        const currentMode =
                                          typedValues.placeholderFilterSettings
                                            ?.genres?.mode || 'exclude';
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            genres: {
                                              mode: currentMode,
                                              values:
                                                selectedValues as number[],
                                            },
                                          }
                                        );
                                      }}
                                    />

                                    {/* Country Filter */}
                                    <FilterWithMode
                                      filterType="countries"
                                      mode={
                                        typedValues.placeholderFilterSettings
                                          ?.countries?.mode || 'exclude'
                                      }
                                      selectedValues={
                                        typedValues.placeholderFilterSettings
                                          ?.countries?.values || []
                                      }
                                      onModeChange={(mode) => {
                                        const currentValues =
                                          typedValues.placeholderFilterSettings
                                            ?.countries?.values || [];
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            countries: {
                                              mode,
                                              values: currentValues,
                                            },
                                          }
                                        );
                                      }}
                                      onValuesChange={(selectedValues) => {
                                        const currentMode =
                                          typedValues.placeholderFilterSettings
                                            ?.countries?.mode || 'exclude';
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            countries: {
                                              mode: currentMode,
                                              values:
                                                selectedValues as string[],
                                            },
                                          }
                                        );
                                      }}
                                    />

                                    {/* Language Filter */}
                                    <FilterWithMode
                                      filterType="languages"
                                      mode={
                                        typedValues.placeholderFilterSettings
                                          ?.languages?.mode || 'exclude'
                                      }
                                      selectedValues={
                                        typedValues.placeholderFilterSettings
                                          ?.languages?.values || []
                                      }
                                      onModeChange={(mode) => {
                                        const currentValues =
                                          typedValues.placeholderFilterSettings
                                            ?.languages?.values || [];
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            languages: {
                                              mode,
                                              values: currentValues,
                                            },
                                          }
                                        );
                                      }}
                                      onValuesChange={(selectedValues) => {
                                        const currentMode =
                                          typedValues.placeholderFilterSettings
                                            ?.languages?.mode || 'exclude';
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            languages: {
                                              mode: currentMode,
                                              values:
                                                selectedValues as string[],
                                            },
                                          }
                                        );
                                      }}
                                    />

                                    {/* Keyword Filter */}
                                    <KeywordFilterWithMode
                                      mode={
                                        typedValues.placeholderFilterSettings
                                          ?.keywords?.mode || 'exclude'
                                      }
                                      selectedValues={
                                        typedValues.placeholderFilterSettings
                                          ?.keywords?.values || []
                                      }
                                      onModeChange={(mode) => {
                                        const currentValues =
                                          typedValues.placeholderFilterSettings
                                            ?.keywords?.values || [];
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            keywords: {
                                              mode,
                                              values: currentValues,
                                            },
                                          }
                                        );
                                      }}
                                      onValuesChange={(selectedValues) => {
                                        const currentMode =
                                          typedValues.placeholderFilterSettings
                                            ?.keywords?.mode || 'exclude';
                                        setFieldValue(
                                          'placeholderFilterSettings',
                                          {
                                            ...(typedValues.placeholderFilterSettings ||
                                              {}),
                                            keywords: {
                                              mode: currentMode,
                                              values: selectedValues,
                                            },
                                          }
                                        );
                                      }}
                                    />
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Warning when placeholders + overlays enabled but no overlay configs exist */}
                            {placeholdersEnabled(typedValues) &&
                              (typedValues.applyOverlaysDuringSync ||
                                typedValues.type === 'comingsoon') &&
                              (() => {
                                // Find libraries without overlay configurations
                                const selectedLibraryIds =
                                  typedValues.libraryIds || [];
                                const librariesWithoutOverlays =
                                  selectedLibraryIds.filter((libId) => {
                                    const config = overlayConfigs.find(
                                      (c) => c.libraryId === libId
                                    );
                                    return (
                                      !config ||
                                      config.enabledOverlays.filter(
                                        (o) => o.enabled
                                      ).length === 0
                                    );
                                  });

                                if (librariesWithoutOverlays.length === 0) {
                                  return null;
                                }

                                const libraryNames = librariesWithoutOverlays
                                  .map((libId) => {
                                    const lib = libraries?.find(
                                      (l) => l.key === libId
                                    );
                                    return lib?.name || 'Unknown';
                                  })
                                  .join(', ');

                                return (
                                  <div className="form-row">
                                    <div className="form-input-area">
                                      <div className="rounded-md bg-orange-900 bg-opacity-30 p-4 ring-1 ring-orange-500">
                                        <div className="flex">
                                          <div className="flex-shrink-0">
                                            <svg
                                              className="h-5 w-5 text-orange-400"
                                              xmlns="http://www.w3.org/2000/svg"
                                              viewBox="0 0 20 20"
                                              fill="currentColor"
                                              aria-hidden="true"
                                            >
                                              <path
                                                fillRule="evenodd"
                                                d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 5a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 5zm0 9a1 1 0 100-2 1 1 0 000 2z"
                                                clipRule="evenodd"
                                              />
                                            </svg>
                                          </div>
                                          <div className="ml-3 flex-1">
                                            <h3 className="text-sm font-medium text-orange-300">
                                              {intl.formatMessage(
                                                messages.overlayConfigWarningTitle
                                              )}
                                            </h3>
                                            <div className="mt-2 text-sm text-orange-200">
                                              <p>
                                                {intl.formatMessage(
                                                  messages.overlayConfigWarningMessage,
                                                  {
                                                    libraryNames,
                                                  }
                                                )}
                                              </p>
                                            </div>
                                            <div className="mt-3">
                                              <a
                                                href="/posters"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="inline-flex items-center gap-2 rounded-md bg-orange-600 px-3 py-2 text-sm font-medium text-white hover:bg-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:ring-offset-2 focus:ring-offset-stone-900"
                                              >
                                                {intl.formatMessage(
                                                  messages.configureOverlays
                                                )}
                                                <ArrowTopRightOnSquareIcon className="h-4 w-4" />
                                              </a>
                                            </div>
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                );
                              })()}

                            {/* Auto-Request Settings - only show for external sources */}
                            {/* Hide for: overseerr, tautulli, recently_added, plex directors/actors, essentials */}
                            {typedValues.type &&
                              typedValues.type !== 'overseerr' &&
                              typedValues.type !== 'tautulli' &&
                              typedValues.type !== 'filtered_hub' &&
                              !(
                                typedValues.type === 'plex' &&
                                (typedValues.subtype === 'directors' ||
                                  typedValues.subtype === 'actors')
                              ) &&
                              !isEssentialsRender && (
                                <div className="form-row">
                                  <label className="text-label">
                                    {intl.formatMessage(
                                      messages.autoRequestSettings
                                    )}
                                  </label>
                                  <div className="form-input-area">
                                    <AutoRequestSection
                                      values={
                                        typedValues as CollectionFormConfig
                                      }
                                      errors={errors as Record<string, string>}
                                      touched={
                                        touched as Record<string, boolean>
                                      }
                                      libraries={libraries}
                                      setFieldValue={setFieldValue}
                                    />
                                  </div>
                                </div>
                              )}
                          </>
                        )}

                      {/* Separator Form - minimal options for standalone separators */}
                      {isCollection &&
                        values.type === 'plex' &&
                        values.subtype === 'separator' &&
                        (values.libraryIds?.length > 0 || values.libraryId) && (
                          <>
                            {/* Poster */}
                            <div className="form-row">
                              <div className="text-label">
                                {intl.formatMessage(messages.customPoster)}
                              </div>
                              <div className="form-input-area">
                                <PosterUploadSection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                  addToast={addToast}
                                  fieldId="customPoster"
                                  libraries={libraries}
                                  selectedLibraryIds={values.libraryIds || []}
                                  isAgregarrCollection={true}
                                  showOverlayToggle={false}
                                />
                              </div>
                            </div>

                            {/* Visibility */}
                            <div className="form-row">
                              <div className="text-label">
                                {intl.formatMessage(messages.visibility)}
                              </div>
                              <div className="form-input-area">
                                {membership && (
                                  <RotationMemberNotice
                                    membership={membership}
                                  />
                                )}
                                <VisibilitySection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                  isEnhancedForm={false}
                                  isDefaultPlexHub={false}
                                  restrictToLibraryOnly={false}
                                  restrictToServerOwnerOnly={false}
                                />
                              </div>
                            </div>

                            {/* Time Restrictions */}
                            <div className="form-row">
                              <label
                                htmlFor="timeRestrictions"
                                className="text-label"
                              >
                                {intl.formatMessage(messages.timeRestrictions)}
                              </label>
                              <div className="form-input-area">
                                <TimeRestrictionsSection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                />
                              </div>
                            </div>
                          </>
                        )}

                      {/* Simple Form - show basic options for hubs and pre-existing collections */}
                      {(isHub || isPreExisting) && (
                        <>
                          {/* Visibility Section */}
                          <div className="form-row">
                            <div className="text-label">
                              {intl.formatMessage(messages.visibility)}
                            </div>
                            <div className="form-input-area">
                              {membership && (
                                <RotationMemberNotice membership={membership} />
                              )}
                              <VisibilitySection
                                values={typedValues as CollectionFormConfig}
                                setFieldValue={setFieldValue}
                                isEnhancedForm={false}
                                isDefaultPlexHub={isHub}
                                restrictToLibraryOnly={false}
                                restrictToServerOwnerOnly={false}
                              />
                            </div>
                          </div>

                          {/* Randomize Home Order */}
                          <div className="form-row">
                            <label
                              htmlFor="randomizeHomeOrder"
                              className="text-label"
                            >
                              {intl.formatMessage(messages.randomizeHomeOrder)}
                            </label>
                            <div className="form-input-area">
                              <div className="flex items-center">
                                <Field
                                  type="checkbox"
                                  id="randomizeHomeOrder"
                                  name="randomizeHomeOrder"
                                  className="form-checkbox"
                                />
                                <label
                                  htmlFor="randomizeHomeOrder"
                                  className="ml-2 text-sm text-gray-300"
                                >
                                  {intl.formatMessage(
                                    messages.shufflePositionLabel
                                  )}
                                </label>
                              </div>
                              <div className="label-tip mt-2">
                                {intl.formatMessage(
                                  messages.shuffleHubCollectionHelp,
                                  {
                                    itemType: isHub ? 'hub' : 'collection',
                                  }
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Time Restrictions */}
                          <div className="form-row">
                            <label
                              htmlFor="timeRestrictions"
                              className="text-label"
                            >
                              {intl.formatMessage(messages.timeRestrictions)}
                            </label>
                            <div className="form-input-area">
                              <TimeRestrictionsSection
                                values={typedValues as CollectionFormConfig}
                                setFieldValue={setFieldValue}
                                isEnhancedForm={false}
                                isDefaultPlexHub={isHub}
                                isPreExisting={isPreExisting}
                              />
                            </div>
                          </div>
                          {/* Custom Poster Section - Only for pre-existing collections, NOT for default Plex hubs */}
                          {isPreExisting && (
                            <div className="form-row">
                              <label
                                htmlFor="customPoster"
                                className="text-label"
                              >
                                {intl.formatMessage(messages.customPoster)}
                              </label>
                              <div className="form-input-area">
                                <PosterUploadSection
                                  values={typedValues as CollectionFormConfig}
                                  setFieldValue={setFieldValue}
                                  addToast={addToast}
                                  fieldId="customPoster"
                                  libraries={libraries}
                                  selectedLibraryIds={
                                    // For linked configs, get all library IDs from the linked group
                                    // For single configs, just use the current libraryId
                                    values.isLinked && allCollectionConfigs
                                      ? allCollectionConfigs
                                          .filter(
                                            (c) => c.linkId === values.linkId
                                          )
                                          .map((c) => c.libraryId)
                                      : values.libraryId
                                      ? [values.libraryId]
                                      : []
                                  }
                                  isAgregarrCollection={true}
                                />
                              </div>
                            </div>
                          )}

                          {/* Wallpapers and Theme - Only for pre-existing collections, NOT for default Plex hubs */}
                          {isPreExisting && (
                            <div className="form-row">
                              <label className="text-label">
                                {intl.formatMessage(
                                  messages.wallpapersAndTheme
                                )}
                              </label>
                              <div className="form-input-area">
                                {/* Enable Wallpaper Checkbox */}
                                <div>
                                  <div className="mb-4 flex items-center">
                                    <Field
                                      type="checkbox"
                                      id="enableCustomWallpaper"
                                      name="enableCustomWallpaper"
                                      className="form-checkbox"
                                    />
                                    <label
                                      htmlFor="enableCustomWallpaper"
                                      className="ml-2 text-sm text-gray-300"
                                    >
                                      {intl.formatMessage(
                                        messages.enableCustomWallpaper
                                      )}
                                    </label>
                                  </div>
                                  {values.enableCustomWallpaper &&
                                    values.libraryId && (
                                      <div className="mb-4">
                                        <WallpaperUploadSection
                                          values={
                                            typedValues as CollectionFormConfig
                                          }
                                          setFieldValue={setFieldValue}
                                          addToast={addToast}
                                          fieldId="customWallpaper"
                                          libraries={libraries}
                                          selectedLibraryIds={
                                            values.libraryId
                                              ? [values.libraryId]
                                              : []
                                          }
                                        />
                                      </div>
                                    )}
                                </div>

                                {/* Enable Theme Checkbox */}
                                <div>
                                  <div className="mb-4 flex items-center">
                                    <Field
                                      type="checkbox"
                                      id="enableCustomTheme"
                                      name="enableCustomTheme"
                                      className="form-checkbox"
                                    />
                                    <label
                                      htmlFor="enableCustomTheme"
                                      className="ml-2 text-sm text-gray-300"
                                    >
                                      {intl.formatMessage(
                                        messages.enableCustomTheme
                                      )}
                                    </label>
                                  </div>
                                  {values.enableCustomTheme &&
                                    values.libraryId && (
                                      <div className="mb-4">
                                        <ThemeUploadSection
                                          values={
                                            typedValues as CollectionFormConfig
                                          }
                                          setFieldValue={setFieldValue}
                                          addToast={addToast}
                                          fieldId="customTheme"
                                          libraries={libraries}
                                          selectedLibraryIds={
                                            values.libraryId
                                              ? [values.libraryId]
                                              : []
                                          }
                                        />
                                      </div>
                                    )}
                                </div>

                                {/* Enable Summary Checkbox */}
                                <div>
                                  <div className="mb-4 flex items-center">
                                    <Field
                                      type="checkbox"
                                      id="enableCustomSummary"
                                      name="enableCustomSummary"
                                      className="form-checkbox"
                                    />
                                    <label
                                      htmlFor="enableCustomSummary"
                                      className="ml-2 text-sm text-gray-300"
                                    >
                                      {intl.formatMessage(
                                        messages.enableCustomSummary
                                      )}
                                    </label>
                                  </div>
                                  {values.enableCustomSummary && (
                                    <div>
                                      <Field
                                        as="textarea"
                                        id="customSummary"
                                        name="customSummary"
                                        rows={4}
                                        className="w-full resize-none rounded-md border border-stone-600 bg-stone-800 px-3 py-2 text-sm text-white placeholder-stone-400 focus:border-orange-500 focus:outline-none"
                                        placeholder={intl.formatMessage(
                                          messages.customSummaryPlaceholder
                                        )}
                                      />
                                      <div className="label-tip mt-1">
                                        {intl.formatMessage(
                                          messages.customSummaryHelp
                                        )}
                                      </div>
                                    </div>
                                  )}
                                </div>

                                {/* Sort Title Override */}
                                {showSortTitleField &&
                                  !(
                                    values.type === 'plex' &&
                                    values.subtype === 'separator'
                                  ) && (
                                    <div className="form-row">
                                      <label
                                        htmlFor="sortTitleOverride"
                                        className="text-label"
                                      >
                                        {intl.formatMessage(messages.sortTitle)}
                                      </label>
                                      <div className="form-input-area">
                                        <Field
                                          type="text"
                                          id="sortTitleOverride"
                                          name="sortTitleOverride"
                                          placeholder={
                                            agregarrSortTitle ||
                                            intl.formatMessage(
                                              messages.sortTitlePlaceholder
                                            )
                                          }
                                          className="block w-full rounded-md border border-stone-600 bg-stone-800 px-3 py-2 text-sm text-white placeholder-stone-400 focus:border-orange-500 focus:outline-none"
                                        />
                                        <div className="label-tip mt-1">
                                          {isMultiCollectionSortTitleField(
                                            values.type,
                                            values.subtype
                                          )
                                            ? intl.formatMessage(
                                                messages.sortTitleGroupHelp
                                              )
                                            : intl.formatMessage(
                                                messages.sortTitleHelp
                                              )}
                                        </div>
                                        {plexEditedSortTitle && (
                                          <div className="label-tip mt-1 text-orange-300">
                                            {intl.formatMessage(
                                              messages.sortTitleEditedInPlex,
                                              { value: plexEditedSortTitle }
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  )}
                                {isPreExisting && (
                                  <div className="form-row">
                                    <label
                                      htmlFor="collectionSuffixMode"
                                      className="text-label"
                                    >
                                      {intl.formatMessage(
                                        messages.collectionSuffix
                                      )}
                                    </label>
                                    <div className="form-input-area">
                                      <Field
                                        as="select"
                                        id="collectionSuffixMode"
                                        name="collectionSuffixMode"
                                        className="block w-full rounded-md border border-stone-600 bg-stone-800 px-3 py-2 text-sm text-white focus:border-orange-500 focus:outline-none"
                                      >
                                        <option value="leave">
                                          {intl.formatMessage(
                                            messages.collectionSuffixLeave
                                          )}
                                        </option>
                                        <option value="strip">
                                          {intl.formatMessage(
                                            messages.collectionSuffixStrip
                                          )}
                                        </option>
                                        <option value="add">
                                          {intl.formatMessage(
                                            messages.collectionSuffixAdd
                                          )}
                                        </option>
                                      </Field>
                                      <div className="label-tip mt-1">
                                        {intl.formatMessage(
                                          messages.collectionSuffixHelp
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </>
                      )}

                      {/* Submit error display - detailed error messages */}
                      {!isValid && Object.keys(errors).length > 0 && (
                        <div className="mt-3 space-y-1">
                          <div className="text-xs font-medium text-red-400">
                            {intl.formatMessage(messages.pleaseFixErrors)}
                          </div>
                          {Object.entries(errors).map(([field, error]) => {
                            // Skip nested object errors - they should be handled by their specific components
                            if (typeof error === 'object') return null;

                            return (
                              <div key={field} className="text-xs text-red-300">
                                • {String(error)}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </Modal>
              {showPreview &&
                isCollection &&
                values.type &&
                values.libraryIds &&
                values.libraryIds.length > 0 &&
                (() => {
                  const valuesRecord = values as Record<string, unknown>;
                  // Map library IDs to library objects
                  const selectedLibraries = values.libraryIds
                    .map((libId) => libraries.find((lib) => lib.key === libId))
                    .filter(
                      (lib): lib is NonNullable<typeof lib> => lib !== undefined
                    )
                    .map((lib) => ({
                      id: lib.key,
                      name: lib.name,
                      type: lib.type,
                    }));

                  return (
                    <PreviewCollectionModal
                      onCancel={() => setShowPreview(false)}
                      previewConfig={{
                        type: values.type,
                        subtype: values.subtype,
                        collectionName:
                          (values.name &&
                          typeof values.name === 'string' &&
                          values.name.trim().length > 0
                            ? values.name
                            : generateCollectionName(
                                values as CollectionFormConfig
                              )) || undefined,
                        libraryIds: values.libraryIds,
                        libraries: selectedLibraries,
                        customUrl:
                          values.type === 'trakt'
                            ? (valuesRecord.traktCustomListUrl as
                                | string
                                | undefined)
                            : values.type === 'tmdb'
                            ? (valuesRecord.tmdbCustomCollectionUrl as
                                | string
                                | undefined)
                            : values.type === 'imdb'
                            ? (valuesRecord.imdbCustomListUrl as
                                | string
                                | undefined)
                            : values.type === 'letterboxd'
                            ? (valuesRecord.letterboxdCustomListUrl as
                                | string
                                | undefined)
                            : values.type === 'mdblist'
                            ? (valuesRecord.mdblistCustomListUrl as
                                | string
                                | undefined)
                            : values.type === 'tvdb'
                            ? (valuesRecord.tvdbCustomListUrl as
                                | string
                                | undefined)
                            : values.type === 'anilist'
                            ? (valuesRecord.anilistCustomListUrl as
                                | string
                                | undefined)
                            : undefined,
                        maxItems: values.maxItems,
                        excludeLabels: values.excludeLabels,
                        createPlaceholdersForMissing:
                          isLibraryEssentialsPattern(
                            values.type,
                            values.subtype
                          )
                            ? false
                            : values.type === 'comingsoon' ||
                              !!values.createPlaceholdersForMissing,
                        // TMDB streaming service + advanced discover fields
                        tmdbAdvancedFilters:
                          valuesRecord.tmdbAdvancedFilters as
                            | Record<string, unknown>
                            | undefined,
                        tmdbMovieSortBy: valuesRecord.tmdbMovieSortBy as
                          | string
                          | undefined,
                        tmdbTvSortBy: valuesRecord.tmdbTvSortBy as
                          | string
                          | undefined,
                        timePeriod: values.timePeriod,
                        minimumPlays: values.minimumPlays,
                        customDays: values.customDays,
                        network: valuesRecord.network as string | undefined,
                        country: valuesRecord.networksCountry as
                          | string
                          | undefined,
                        provider: valuesRecord.provider as string | undefined,
                        // Radarr/Sonarr tag specific fields
                        radarrTagId: values.radarrTagId,
                        sonarrTagId: values.sonarrTagId,
                        radarrInstanceId: values.radarrInstanceId,
                        sonarrInstanceId: values.sonarrInstanceId,
                        plexLabel: values.plexLabel,
                        // Coming Soon specific fields
                        comingSoonRadarrServerId:
                          values.comingSoonRadarrServerId,
                        comingSoonSonarrServerId:
                          values.comingSoonSonarrServerId,
                        comingSoonRadarrRootFolder:
                          values.comingSoonRadarrRootFolder,
                        comingSoonSonarrRootFolder:
                          values.comingSoonSonarrRootFolder,
                        comingSoonIncludeMidSeason:
                          values.comingSoonIncludeMidSeason,
                        imdbSkipNewsLists: values.imdbSkipNewsLists,
                        // Multi-source specific fields
                        isMultiSource: values.isMultiSource,
                        sources: values.sources as
                          | {
                              id: string;
                              type: string;
                              subtype?: string;
                              customUrl?: string;
                              timePeriod?: string;
                              priority: number;
                              customDays?: number;
                              minimumPlays?: number;
                              networksCountry?: string;
                              tmdbAdvancedFilters?: Record<string, unknown>;
                            }[]
                          | undefined,
                        combineMode: values.combineMode,
                        sortOrder:
                          values.type === 'multi-source'
                            ? (values as CollectionFormConfig).sortOrder
                            : undefined,
                      }}
                    />
                  );
                })()}
            </>
          );
        }}
      </Formik>
    </Transition>
  );

  function generateCollectionName(values: CollectionFormConfig): string {
    if (
      values.type === 'overseerr' &&
      (values.subtype === 'users' || values.subtype === 'server_owner')
    ) {
      return values.name || 'User Collection';
    }

    if (
      values.type === 'plex' &&
      (values.subtype === 'directors' || values.subtype === 'actors')
    ) {
      return (
        values.name ||
        (values.subtype === 'actors'
          ? 'Auto Actor Collections'
          : 'Auto Director Collections')
      );
    }

    // Handle custom templates - show appropriate preview
    if (values.template === 'custom') {
      const hasMovie = values.customMovieTemplate?.trim();
      const hasTV = values.customTVTemplate?.trim();

      if (hasMovie && hasTV) {
        return '[Different names per library type]';
      } else if (hasMovie) {
        return values.customMovieTemplate || '';
      } else if (hasTV) {
        return values.customTVTemplate || '';
      }
      return 'Custom Template';
    }

    // Return the template as the name - backend will process it with proper library context
    return values.template || values.name || 'Collection';
  }
};

export default CollectionFormConfigForm;
