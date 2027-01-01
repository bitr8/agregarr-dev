import BulkEditModal from '@app/components/Collections/BulkEditModal';
import CollectionPickerModal from '@app/components/Collections/CollectionPickerModal';
import CollectionConfigForm from '@app/components/Collections/Forms/CollectionConfigForm';
import GlobalSyncStatus from '@app/components/Collections/GlobalSyncStatus';
import ImportCollections from '@app/components/Collections/ImportCollections';
import LibraryCollectionGroup from '@app/components/Collections/Views/Library/LibraryCollectionGroup';
import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import { useCollectionExport } from '@app/hooks/collections/useCollectionExport';
import { useCollectionReordering } from '@app/hooks/collections/useCollectionReordering';
import useFirstTimeSetup from '@app/hooks/useFirstTimeSetup';
import type {
  CollectionFormConfig,
  CollectionSettingsProps,
  Library,
} from '@app/types/collections';
import { CollectionType } from '@app/types/collections';
import { apiErrorMessage } from '@app/utils/apiErrorMessage';
import {
  buildSelectionFieldsPayload,
  saveIndividualConfigs,
} from '@app/utils/collections/apiHandlers';
import {
  getPlaceholderHubSubtypes,
  getSuggestedFilteredHubLabel,
} from '@app/utils/collections/collectionFormRules';
import { prepareLinkedConfigForEditing } from '@app/utils/collections/collectionUtils';
import { discoverPlexHubs } from '@app/utils/collections/discoveryHandlers';
import {
  linkCollectionConfig,
  unlinkCollectionConfig,
} from '@app/utils/collections/linkingHandlers';
import { Menu, Transition } from '@headlessui/react';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowUpTrayIcon,
  ChevronDownIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  PlusIcon,
} from '@heroicons/react/24/solid';
import { placeholdersEnabled } from '@server/constants/placeholders';
import type {
  OverseerrSettings,
  PlexHubConfig,
  PlexSettings,
  PreExistingCollectionConfig,
  RadarrSettings,
  SonarrSettings,
} from '@server/lib/settings';
import axios from 'axios';
import { useRouter } from 'next/router';
// ID generation is now handled by the backend using sequential numbers
import React, { useMemo, useState } from 'react';
import { defineMessages, FormattedMessage, useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';

const messages = defineMessages({
  promotionMismatchPromote:
    'The Sort Title for {name} starts with "!", so Plex will show it in the Promoted section on the next sync even though it is marked as A-Z here. Promote it, or keep it in A-Z? Keeping it discards the typed Sort Title.',
  promotionMismatchDemote:
    'The Sort Title for {name} does not start with "!", so Plex will show it in the A-Z section on the next sync even though it is marked as Promoted here. Demote it, or keep it Promoted? Keeping it discards the typed Sort Title.',
  promotionMismatchKeepPromote: 'Keep in A-Z',
  promotionMismatchKeepDemote: 'Keep Promoted',
  promotionMismatchConfirm: 'Yes, {action} it',
  promotionMismatchFailed: 'Failed to update promotion status',
  sortTitleOverrideCleared: 'Failed to clear the Sort Title override',
  collectionConfigSaved: 'Collection configuration saved successfully!',
  collectionConfigError: 'Failed to save collection configuration.',
  collectionConfigDeleted: 'Collection configuration deleted successfully!',
  addCollection: 'Add Collection',
  cleanUpMissingCollections: 'Clean Up Missing Collections ({count})',
  changeSchedule: 'Change Schedule',
  placeholderWarning:
    'You have at least one collection with <strong>Create placeholders for missing items</strong> enabled. The following default hubs are enabled but will show placeholder items:',
  disableVisibilityFilteredHub:
    'Disable visibility on this default hub (you have a <strong>{filteredHubType}</strong> filtered hub)',
  createFilteredHub:
    'Create a <strong>{filteredHubType}</strong> filtered hub to exclude placeholders',
  home: 'Home',
  recommended: 'Recommended',
  library: 'Library',
  orderingExplanation:
    'Collections in <strong>Home & Recommended</strong> share the same ordering (controls Plex home screen position), while <strong>Library</strong> has independent ordering for library tabs.',
  clickToSeeInactive: 'Click here to see inactive Collections',
  failedLoadPlexLibraries:
    'Failed to load Plex libraries. Please check your Plex connection.',
  noCollectionsFound: 'No Collections found. Click Discover to get started!',
  collectionsSyncStarted: 'Collections sync started successfully!',
  collectionsSyncQueued:
    'A collections sync is already running; another will start when it finishes.',
  failedStartSync: 'Failed to start collections sync. Please try again.',
  hubConfigSaved: 'Hub configuration saved successfully!',
  failedSaveHubConfig: 'Failed to save hub configuration.',
  preExistingConfigSaved:
    'Pre-existing collection configuration saved successfully!',
  failedSavePreExistingConfig:
    'Failed to save pre-existing collection configuration.',
  collectionNotFound: 'Collection not found',
  lastCollectionDeleted: 'Last collection deleted - final cleanup completed.',
  failedCleanupMissing: 'Failed to cleanup missing collections',
  collectionPromoted: 'Collection promoted to top section successfully!',
  failedPromoteCollection: 'Failed to promote collection',
  collectionMovedToAlphabetical:
    'Collection moved to alphabetical section successfully!',
  failedDemoteCollection: 'Failed to demote collection',
});

interface HubIssue {
  hubName: string;
  filteredHubType: string;
  hasFilteredHub: boolean; // Whether filtered hub exists
}

interface LibraryIssue {
  libraryName: string;
  problematicHubs: HubIssue[];
}

/**
 * Check if any library needs a filtered hub warning
 * Returns specific hub issues per library with recommendations
 */
const checkPlaceholderHubWarning = (
  collections: CollectionFormConfig[],
  hubs: PlexHubConfig[],
  libs: Library[]
): LibraryIssue[] => {
  if (!collections || !hubs || !libs) return [];

  const libraryIssues: LibraryIssue[] = [];

  libs.forEach((library) => {
    // 1. Check if library has any collection with placeholders enabled
    const hasPlaceholders = collections.some(
      (c) => c.libraryId === library.key && placeholdersEnabled(c)
    );

    if (!hasPlaceholders) return;

    // 2. Find which specific default hubs are enabled for this library
    const enabledHubs = hubs.filter((hub) => {
      if (hub.libraryId !== library.key) return false;
      if (!getPlaceholderHubSubtypes(hub.hubIdentifier)) return false;

      const { visibilityConfig } = hub;
      return (
        visibilityConfig.usersHome ||
        visibilityConfig.serverOwnerHome ||
        visibilityConfig.libraryRecommended
      );
    });

    if (enabledHubs.length === 0) return;

    // 3. Find which filtered hub collections exist for this library
    const filteredHubsBySubtype = new Map<string, string>();
    collections
      .filter((c) => c.libraryId === library.key && c.type === 'filtered_hub')
      .forEach((c) => {
        if (c.subtype) {
          filteredHubsBySubtype.set(c.subtype, c.name);
        }
      });

    // 4. Check each enabled hub - they're all problematic when placeholders are enabled
    const problematicHubs: HubIssue[] = [];

    enabledHubs.forEach((hub) => {
      const filteredSubtypes = getPlaceholderHubSubtypes(hub.hubIdentifier);
      if (!filteredSubtypes) return;

      // Check if a filtered hub with the required subtype exists and get its name
      const filteredHubName = filteredSubtypes
        .map((s) => filteredHubsBySubtype.get(s))
        .find(Boolean);
      const hasFilteredHub = !!filteredHubName;

      // Always warn if default hub has visibility - either need to create filtered hub
      // or disable the default hub if filtered hub already exists
      // Use the hub's name which already contains the proper display name (e.g., "Recently Added Movies")
      // For filtered hub type, use the actual filtered hub's name if it exists
      problematicHubs.push({
        hubName: hub.name,
        filteredHubType:
          filteredHubName ||
          getSuggestedFilteredHubLabel(hub.hubIdentifier, hub.name),
        hasFilteredHub,
      });
    });

    // Only add library issue if there are problematic hubs
    if (problematicHubs.length > 0) {
      libraryIssues.push({
        libraryName: library.name,
        problematicHubs,
      });
    }
  });

  return libraryIssues;
};

const CollectionSettings = ({
  libraries: librariesProp,
  onUpdateConfigs,
  filterTab,
}: CollectionSettingsProps) => {
  const intl = useIntl();
  const { addToast, removeToast } = useToasts();
  const router = useRouter();
  const { mutate: revalidate } = useSWR('/api/v1/settings/plex');
  const { data } = useSWR<PlexSettings>('/api/v1/settings/plex');

  // Fetch settings for defaults
  const { data: overseerrSettings } = useSWR<OverseerrSettings>(
    '/api/v1/settings/overseerr'
  );
  const { data: radarrSettings } = useSWR<RadarrSettings[]>(
    '/api/v1/settings/radarr'
  );
  const { data: sonarrSettings } = useSWR<SonarrSettings[]>(
    '/api/v1/settings/sonarr'
  );

  // Load libraries: use prop if provided, otherwise fetch directly from Plex
  const { data: plexLibraries = [], error: librariesError } = useSWR(
    librariesProp ? null : '/api/v1/settings/plex/libraries'
  );

  const libraries = librariesProp || plexLibraries;

  // Load all collection data from separate APIs - each returns its own native type
  const { data: collectionData, mutate: revalidateCollections } = useSWR(
    '/api/v1/collections'
  );
  const { data: hubConfigs, mutate: revalidateDefaultHubs } = useSWR(
    '/api/v1/defaulthubs'
  );
  const { data: preExistingCollectionConfigs, mutate: revalidatePreExisting } =
    useSWR('/api/v1/preexisting');

  const collectionConfigs = useMemo(
    () => collectionData?.collectionConfigs || [],
    [collectionData?.collectionConfigs]
  );

  // Combined revalidation function for all collection-related data
  const revalidateAll = () =>
    Promise.all([
      revalidateCollections(),
      revalidateDefaultHubs(),
      revalidatePreExisting(),
    ]);

  // Form state for collections
  const [showConfigForm, setShowConfigForm] = useState(false);
  const [editingConfig, setEditingConfig] =
    useState<CollectionFormConfig | null>(null);

  // Form state for hubs
  const [showHubForm, setShowHubForm] = useState(false);
  const [editingHubConfig, setEditingHubConfig] =
    useState<PlexHubConfig | null>(null);

  // Form state for pre-existing collections
  const [showPreExistingForm, setShowPreExistingForm] = useState(false);
  const [editingPreExistingConfig, setEditingPreExistingConfig] =
    useState<PreExistingCollectionConfig | null>(null);

  // Bulk edit modal state
  const [showBulkEditModal, setShowBulkEditModal] = useState(false);

  // Tab state for Home, Recommended, Library, and Inactive tab ordering
  // Use filterTab if provided (for dedicated pages), otherwise default to 'home' for the main settings page
  const [activeTab, setActiveTab] = useState<
    'home' | 'recommended' | 'library'
  >(filterTab || 'home');
  const [activeLibraryId, setActiveLibraryId] = useState<string>(''); // For sub-tabs

  // Toggle state for hiding/showing inactive collections
  const [hideInactiveCollections, setHideInactiveCollections] = useState(false);

  // State to track when an inactive collection was just added (for pulsating button)
  const [showInactiveHelp, setShowInactiveHelp] = useState(false);

  // Hub discovery state
  const [discoveringHubs, setDiscoveringHubs] = useState(false);

  // Sync state
  const [syncing, setSyncing] = useState(false);
  const [syncStarting, setSyncStarting] = useState(false);
  const [refreshSyncStatus, setRefreshSyncStatus] = useState<
    (() => void) | null
  >(null);

  // Local state for immediate UI updates during drag operations - each uses its own native type
  const [localCollectionConfigs, setLocalCollectionConfigs] = useState<
    CollectionFormConfig[]
  >(collectionConfigs || []);
  const [localHubConfigs, setLocalHubConfigs] = useState<PlexHubConfig[]>(
    hubConfigs || []
  );
  const [localPreExistingConfigs, setLocalPreExistingConfigs] = useState<
    PreExistingCollectionConfig[]
  >(preExistingCollectionConfigs || []);

  // Update local state when props change (from SWR)
  React.useEffect(() => {
    setLocalCollectionConfigs(collectionConfigs || []);
  }, [collectionConfigs]);

  React.useEffect(() => {
    setLocalHubConfigs(hubConfigs || []);
  }, [hubConfigs]);

  React.useEffect(() => {
    setLocalPreExistingConfigs(preExistingCollectionConfigs || []);
  }, [preExistingCollectionConfigs]);

  // Get the unified reordering function and legacy handlers
  const { handleReorderItems } = useCollectionReordering({
    context: activeTab, // Use activeTab to determine context
    collectionConfigs: localCollectionConfigs,
    hubConfigs: localHubConfigs,
    preExistingConfigs: localPreExistingConfigs,
  });

  // Update activeTab when filterTab prop changes
  React.useEffect(() => {
    if (filterTab) {
      setActiveTab(filterTab);
      // Set appropriate library for recommended/library tabs
      if (
        (filterTab === 'recommended' || filterTab === 'library') &&
        libraries.length > 0
      ) {
        setActiveLibraryId(libraries[0]?.key || '');
      }
    }
  }, [filterTab, libraries]);

  // Use global first-time setup detection
  const { isFirstTimeSetup } = useFirstTimeSetup();
  const isFirstTimeUser = isFirstTimeSetup;

  // Create a set of unified identifiers from existing collection configs to avoid duplicates
  // Uses the unified format: {libraryId}:{ratingKey}
  const existingUnifiedIds = new Set<string>();
  localCollectionConfigs.forEach((config: CollectionFormConfig) => {
    if (config.collectionRatingKey && config.libraryId) {
      const unifiedId = `${config.libraryId}:${config.collectionRatingKey}`;
      existingUnifiedIds.add(unifiedId);
    }
  });

  // Work with separate arrays directly - no filtering needed since APIs are separated
  // All items in localHubConfigs are already default Plex hubs from /api/v1/defaulthubs
  const filteredBuiltInHubs = localHubConfigs;

  const deduplicatedPreExistingConfigs = localPreExistingConfigs.filter(
    (preExistingConfig: PreExistingCollectionConfig) => {
      // Check if we already have this as a regular collection config using rating key
      if (
        preExistingConfig.collectionRatingKey &&
        preExistingConfig.libraryId
      ) {
        const unifiedId = `${preExistingConfig.libraryId}:${preExistingConfig.collectionRatingKey}`;
        return !existingUnifiedIds.has(unifiedId);
      }

      return true;
    }
  );

  // Check for placeholder/hub warning
  const libraryIssues = useMemo(
    () =>
      checkPlaceholderHubWarning(
        localCollectionConfigs,
        localHubConfigs,
        libraries
      ),
    [localCollectionConfigs, localHubConfigs, libraries]
  );

  const shouldShowPlaceholderAlert =
    !isFirstTimeUser && libraryIssues.length > 0;

  /**
   * A collection only lands in Plex's promoted section if its effective
   * sortTitle starts with "!" - that's the entire mechanism the positional
   * scheme relies on (see buildPromotedSortTitle). Whether a collection
   * actually ends up there depends purely on that leading character, not on
   * Agregarr's own isLibraryPromoted flag - so typing a Sort Title that
   * disagrees with the current flag (a "!"-prefixed value while marked
   * A-Z, or a non-"!" value while marked promoted) silently produces a
   * mismatch: Agregarr's own UI keeps showing the old section, while Plex
   * will show the new one on the next sync. Surface it right after save
   * rather than let the user discover it only after syncing.
   */
  const checkForPromotionMismatch = (
    updatedConfig: {
      id: string;
      name: string;
      sortTitleOverride?: string;
      isLibraryPromoted?: boolean;
    },
    endpointBase: 'collections' | 'preexisting' = 'collections'
  ) => {
    if (!updatedConfig.sortTitleOverride) return;

    const titleStartsWithBang = updatedConfig.sortTitleOverride.startsWith('!');
    const isPromoted = updatedConfig.isLibraryPromoted === true;

    // Already aligned - promoted with "!", or A-Z without it - nothing to flag.
    if (titleStartsWithBang === isPromoted) return;

    // addToast's own assigned id arrives via callback, after the content
    // below is constructed - captured into this variable so the button
    // closures can reference it. By the time a human actually clicks
    // either button the callback has long since fired, so this is safe
    // despite looking like a use-before-assignment.
    let liveToastId: string | undefined;

    const action = isPromoted ? 'demote' : 'promote';

    // When the typed text is a full "!005_ExactName" rank, replay that
    // rank through the promote call so confirming lands the collection
    // exactly where it was asked to go, instead of at the bottom. The
    // server no longer acts on a typed rank for an A-Z collection on its
    // own precisely so this prompt can happen first - so the rank has to
    // survive the round trip here, or confirming would silently discard it.
    // Mirrors parseTypedRepositionRank server-side, including its
    // deliberate lack of a name-match requirement.
    const typedRankMatch = /^!(\d+)_/.exec(
      updatedConfig.sortTitleOverride.trim()
    );
    const typedRank = typedRankMatch
      ? parseInt(typedRankMatch[1], 10)
      : undefined;
    const promoteBody =
      !isPromoted && typedRank !== undefined && typedRank > 0
        ? { targetRank: typedRank }
        : undefined;

    addToast(
      <div>
        <p className="mb-2">
          {intl.formatMessage(
            isPromoted
              ? messages.promotionMismatchDemote
              : messages.promotionMismatchPromote,
            { name: updatedConfig.name }
          )}
        </p>
        <div className="flex gap-2">
          <Button
            buttonType="primary"
            buttonSize="sm"
            onClick={async () => {
              try {
                await axios.patch(
                  `/api/v1/${endpointBase}/${updatedConfig.id}/${action}`,
                  promoteBody
                );
                revalidate();
                revalidateAll();
              } catch {
                addToast(intl.formatMessage(messages.promotionMismatchFailed), {
                  autoDismiss: true,
                  appearance: 'error',
                });
              }
              if (liveToastId) removeToast(liveToastId);
            }}
          >
            {intl.formatMessage(messages.promotionMismatchConfirm, { action })}
          </Button>
          <Button
            buttonType="default"
            buttonSize="sm"
            onClick={async () => {
              // Declining has to clear the override, not just dismiss the
              // toast. The typed text is stored verbatim so this prompt can
              // happen at all, and a bare "!007_" prefix is written through
              // to Plex as "!007_Name" - so leaving it in place would put the
              // collection in the promoted section anyway and make the prompt
              // look like it decided nothing. Clearing returns it to its
              // automatic position, which is what "Keep in A-Z" means.
              try {
                // The settings routes validate against the full config
                // schema, so a partial body is rejected - send what came
                // back from the save with the override cleared.
                await axios.put(
                  `/api/v1/${endpointBase}/${updatedConfig.id}/settings`,
                  { ...updatedConfig, sortTitleOverride: '' }
                );
                revalidate();
                revalidateAll();
              } catch {
                addToast(
                  intl.formatMessage(messages.sortTitleOverrideCleared),
                  {
                    autoDismiss: true,
                    appearance: 'error',
                  }
                );
              }
              if (liveToastId) removeToast(liveToastId);
            }}
          >
            {intl.formatMessage(
              isPromoted
                ? messages.promotionMismatchKeepDemote
                : messages.promotionMismatchKeepPromote
            )}
          </Button>
        </div>
      </div>,
      { autoDismiss: false, appearance: 'warning' },
      (id) => {
        liveToastId = id;
      }
    );
  };

  // Typing a rank that matches the reposition pattern (e.g.
  // "!001_ExactName") on a still-demoted collection auto-promotes it as
  // part of the same save, clearing sortTitleOverride back to '' - so
  // checkForPromotionMismatch's very first check (bail if there's no
  // sortTitleOverride) means it never has anything to say about this case,
  // even though a real, meaningful state change just happened. This fires
  // instead, specifically for that one case, so promoting a collection via
  // typed reposition gives the same kind of feedback demoting/promoting via
  // the toast or a direct button click already does.
  const notifyImplicitPromotion = (
    originalConfig: { isLibraryPromoted?: boolean },
    updatedConfig: {
      name: string;
      isLibraryPromoted?: boolean;
      sortOrderLibrary?: number;
      sortTitleOverride?: string;
    }
  ) => {
    const wasPromoted = originalConfig.isLibraryPromoted === true;
    const isPromotedNow = updatedConfig.isLibraryPromoted === true;
    if (wasPromoted || !isPromotedNow || updatedConfig.sortTitleOverride) {
      return false;
    }

    // Matches checkForPromotionMismatch's toast shape (JSX content,
    // autoDismiss: false) - that one is proven to render reliably
    // throughout testing, this plain-string version was not, despite
    // confirmed via alert() that addToast is genuinely reached with
    // autoDismiss: false. JSX vs string content was the last structural
    // difference between the two calls.
    addToast(
      <div>
        &quot;{updatedConfig.name}&quot; was promoted to rank{' '}
        {updatedConfig.sortOrderLibrary} in the Promoted section.
      </div>,
      { autoDismiss: false, appearance: 'success' }
    );
    return true;
  };

  // Collection configuration handlers
  const saveCollectionConfigs = async (
    configs: CollectionFormConfig[],
    suppressNotification = false
  ) => {
    try {
      let didShowSpecificToast = false;
      // Use individual PUT calls for each config
      for (const config of configs) {
        // Create submission payload excluding computed fields like isActive (same pattern as saveIndividualConfigs)
        const submissionConfig: Omit<
          CollectionFormConfig,
          'isActive' | 'missing'
        > = {
          id: config.id,
          name: config.name,
          type: config.type,
          subtype: config.subtype,
          template: config.template,
          customMovieTemplate: config.customMovieTemplate,
          customTVTemplate: config.customTVTemplate,
          dynamicTitlePrefix: config.dynamicTitlePrefix,
          visibilityConfig: config.visibilityConfig,
          maxItems: config.maxItems,
          // Separator settings travel with every save. Left out of this
          // whitelist they were silently dropped on edit - the toggle would
          // not move in either direction, while creating a collection (a
          // different path) applied it fine.
          useSeparator: config.useSeparator,
          separatorTitle: config.separatorTitle,
          mediaType: config.mediaType,
          libraryId: config.libraryId,
          libraryName: config.libraryName,
          sortOrderHome: config.sortOrderHome,
          sortOrderLibrary: config.sortOrderLibrary,
          customDays: config.customDays,
          createPlaceholdersForMissing: config.createPlaceholdersForMissing,
          placeholderDaysAhead: config.placeholderDaysAhead,
          placeholderReleasedDays: config.placeholderReleasedDays,
          placeholderSkipEstimatedDates: config.placeholderSkipEstimatedDates,
          placeholderMinimumYear: config.placeholderMinimumYear,
          placeholderMinimumImdbRating: config.placeholderMinimumImdbRating,
          placeholderMinimumRottenTomatoesRating:
            config.placeholderMinimumRottenTomatoesRating,
          placeholderMinimumRottenTomatoesAudienceRating:
            config.placeholderMinimumRottenTomatoesAudienceRating,
          placeholderFilterSettings: config.placeholderFilterSettings,
          includeAllReleasedItems: config.includeAllReleasedItems,
          tautulliStatType: config.tautulliStatType,
          minimumPlays: config.minimumPlays,
          searchMissingMovies: config.searchMissingMovies,
          searchMissingTV: config.searchMissingTV,
          autoApproveMovies: config.autoApproveMovies,
          autoApproveTV: config.autoApproveTV,
          maxSeasonsToRequest: config.maxSeasonsToRequest,
          seasonsPerShowLimit: config.seasonsPerShowLimit,
          seasonGrabOrder: config.seasonGrabOrder || 'first',
          traktCustomListUrl: config.traktCustomListUrl,
          tmdbCustomCollectionUrl: config.tmdbCustomCollectionUrl,
          imdbCustomListUrl: config.imdbCustomListUrl,
          letterboxdCustomListUrl: config.letterboxdCustomListUrl,
          mdblistCustomListUrl: config.mdblistCustomListUrl,
          tvdbCustomListUrl: config.tvdbCustomListUrl,
          anilistCustomListUrl: config.anilistCustomListUrl,
          radarrInstanceId: config.radarrInstanceId,
          radarrTagId: config.radarrTagId,
          sonarrInstanceId: config.sonarrInstanceId,
          sonarrTagId: config.sonarrTagId,
          comingSoonRadarrServerId: config.comingSoonRadarrServerId,
          comingSoonSonarrServerId: config.comingSoonSonarrServerId,
          comingSoonFilterByTags: config.comingSoonFilterByTags,
          comingSoonTagMode: config.comingSoonTagMode,
          comingSoonRadarrTagIds: config.comingSoonRadarrTagIds,
          comingSoonSonarrTagIds: config.comingSoonSonarrTagIds,
          comingSoonRadarrRootFolder: config.comingSoonRadarrRootFolder,
          comingSoonSonarrRootFolder: config.comingSoonSonarrRootFolder,
          comingSoonIncludeMidSeason: config.comingSoonIncludeMidSeason,
          imdbSkipNewsLists: config.imdbSkipNewsLists,
          sortOrder: config.sortOrder,
          timeRestriction: config.timeRestriction,
          customPoster: config.customPoster,
          autoPoster: config.autoPoster,
          autoPosterTemplate: config.autoPosterTemplate,
          useTmdbFranchisePoster: config.useTmdbFranchisePoster,
          hideIndividualItems: config.hideIndividualItems,
          applyOverlaysDuringSync: config.applyOverlaysDuringSync,
          showUnwatchedOnly: config.showUnwatchedOnly,
          filterUnwatched: config.filterUnwatched,
          smartCollectionSort: config.smartCollectionSort,
          // Plex Library person collections
          personMinimumItems: config.personMinimumItems,
          franchiseMinimumItems: config.franchiseMinimumItems,
          franchiseCountReleasedOnly: config.franchiseCountReleasedOnly,
          franchiseOverrides: config.franchiseOverrides,
          randomizeHomeOrder: config.randomizeHomeOrder,
          customWallpaper: config.customWallpaper,
          customSummary: config.customSummary,
          sortTitleOverride: config.sortTitleOverride,
          ...(config.groupSortTitleOptIn === false && {
            groupSortTitleOptIn: false,
          }),
          customTheme: config.customTheme,
          enableCustomWallpaper: config.enableCustomWallpaper,
          enableCustomSummary: config.enableCustomSummary,
          enableCustomTheme: config.enableCustomTheme,
          customSyncSchedule: config.customSyncSchedule,
          collectionRatingKey: config.collectionRatingKey,
          ...(config.configType && { configType: config.configType }),
          ...(config.downloadMode && { downloadMode: config.downloadMode }),
          ...(config.directDownloadRadarrServerId !== undefined && {
            directDownloadRadarrServerId: config.directDownloadRadarrServerId,
          }),
          ...(config.directDownloadRadarrProfileId !== undefined && {
            directDownloadRadarrProfileId: config.directDownloadRadarrProfileId,
          }),
          ...(config.directDownloadRadarrRootFolder !== undefined && {
            directDownloadRadarrRootFolder:
              config.directDownloadRadarrRootFolder,
          }),
          ...(config.directDownloadSonarrServerId !== undefined && {
            directDownloadSonarrServerId: config.directDownloadSonarrServerId,
          }),
          ...(config.directDownloadSonarrProfileId !== undefined && {
            directDownloadSonarrProfileId: config.directDownloadSonarrProfileId,
          }),
          ...(config.directDownloadSonarrRootFolder !== undefined && {
            directDownloadSonarrRootFolder:
              config.directDownloadSonarrRootFolder,
          }),
          ...(config.directDownloadRadarrTags !== undefined && {
            directDownloadRadarrTags: config.directDownloadRadarrTags,
          }),
          ...(config.directDownloadRadarrMonitor !== undefined && {
            directDownloadRadarrMonitor: config.directDownloadRadarrMonitor,
          }),
          ...(config.directDownloadRadarrSearchOnAdd !== undefined && {
            directDownloadRadarrSearchOnAdd:
              config.directDownloadRadarrSearchOnAdd,
          }),
          ...(config.directDownloadSonarrTags !== undefined && {
            directDownloadSonarrTags: config.directDownloadSonarrTags,
          }),
          ...(config.directDownloadSonarrMonitor !== undefined && {
            directDownloadSonarrMonitor: config.directDownloadSonarrMonitor,
          }),
          ...(config.directDownloadSonarrMonitorType !== undefined && {
            directDownloadSonarrMonitorType:
              config.directDownloadSonarrMonitorType,
          }),
          ...(config.directDownloadSonarrSearchOnAdd !== undefined && {
            directDownloadSonarrSearchOnAdd:
              config.directDownloadSonarrSearchOnAdd,
          }),
          ...(config.overseerrRadarrServerId !== undefined && {
            overseerrRadarrServerId: config.overseerrRadarrServerId,
          }),
          ...(config.overseerrRadarrProfileId !== undefined && {
            overseerrRadarrProfileId: config.overseerrRadarrProfileId,
          }),
          ...(config.overseerrRadarrRootFolder !== undefined && {
            overseerrRadarrRootFolder: config.overseerrRadarrRootFolder,
          }),
          ...(config.overseerrSonarrServerId !== undefined && {
            overseerrSonarrServerId: config.overseerrSonarrServerId,
          }),
          ...(config.overseerrSonarrProfileId !== undefined && {
            overseerrSonarrProfileId: config.overseerrSonarrProfileId,
          }),
          ...(config.overseerrSonarrRootFolder !== undefined && {
            overseerrSonarrRootFolder: config.overseerrSonarrRootFolder,
          }),
          ...(config.overseerrRadarrTags !== undefined && {
            overseerrRadarrTags: config.overseerrRadarrTags,
          }),
          ...(config.overseerrSonarrTags !== undefined && {
            overseerrSonarrTags: config.overseerrSonarrTags,
          }),
          isLinked: config.isLinked,
          linkId: config.linkId,
          isUnlinked: config.isUnlinked,
          ...(config.maxPositionToProcess !== undefined && {
            maxPositionToProcess: config.maxPositionToProcess,
          }),
          ...(config.minimumYear !== undefined && {
            minimumYear: config.minimumYear,
          }),
          ...(config.minimumImdbRating !== undefined && {
            minimumImdbRating: config.minimumImdbRating,
          }),
          ...(config.minimumImdbVotes !== undefined && {
            minimumImdbVotes: config.minimumImdbVotes,
          }),
          ...(config.minimumRuntime !== undefined && {
            minimumRuntime: config.minimumRuntime,
          }),
          ...(config.minimumRottenTomatoesRating !== undefined && {
            minimumRottenTomatoesRating: config.minimumRottenTomatoesRating,
          }),
          ...(config.minimumRottenTomatoesAudienceRating !== undefined && {
            minimumRottenTomatoesAudienceRating:
              config.minimumRottenTomatoesAudienceRating,
          }),
          ...(config.filterSettings !== undefined && {
            filterSettings: config.filterSettings,
          }),
          ...(config.tmdbAdvancedFilters !== undefined && {
            tmdbAdvancedFilters: config.tmdbAdvancedFilters,
          }),
          ...(config.tmdbMovieSortBy !== undefined && {
            tmdbMovieSortBy: config.tmdbMovieSortBy,
          }),
          ...(config.tmdbTvSortBy !== undefined && {
            tmdbTvSortBy: config.tmdbTvSortBy,
          }),
          ...(config.excludeFromCollections !== undefined && {
            excludeFromCollections: config.excludeFromCollections,
          }),
          ...(config.excludeLabels !== undefined && {
            excludeLabels: config.excludeLabels,
          }),
          ...(config.timePeriod && { timePeriod: config.timePeriod }),
          ...(config.libraryIds && { libraryIds: config.libraryIds }),
          ...(config.libraryNames && { libraryNames: config.libraryNames }),
          ...(config.isMultiSource !== undefined && {
            isMultiSource: config.isMultiSource,
          }),
          ...(config.sources !== undefined && {
            sources: config.sources,
          }),
          ...(config.combineMode !== undefined && {
            combineMode: config.combineMode,
          }),
          ...(config.targetUserId !== undefined && {
            targetUserId: config.targetUserId,
          }),
          ...(config.targetUserLabel !== undefined && {
            targetUserLabel: config.targetUserLabel,
          }),
          ...buildSelectionFieldsPayload(config),
        };
        const putResponse = await axios.put(
          `/api/v1/collections/${config.id}/settings`,
          submissionConfig
        );
        if (putResponse.data?.collectionConfig) {
          checkForPromotionMismatch(putResponse.data.collectionConfig);
          if (
            notifyImplicitPromotion(config, putResponse.data.collectionConfig)
          ) {
            // Skip the generic "saved" toast below for this save - the
            // implicit-promotion toast already said something more
            // specific, and firing both back-to-back was very likely why
            // the more specific one never got noticed (see the "no toast"
            // investigation this was added for).
            didShowSpecificToast = true;
          }
        }
      }

      onUpdateConfigs(configs);
      revalidate();

      if (!suppressNotification && !didShowSpecificToast) {
        addToast(intl.formatMessage(messages.collectionConfigSaved), {
          autoDismiss: true,
          appearance: 'success',
        });
      }
    } catch (error) {
      addToast(
        apiErrorMessage(
          error,
          intl.formatMessage(messages.collectionConfigError)
        ),
        {
          autoDismiss: true,
          appearance: 'error',
        }
      );
      throw error;
    }
  };

  const addCollectionConfig = () => {
    // Get default Radarr instance (first default or first in array)
    const defaultRadarr =
      radarrSettings?.find((r) => r.isDefault) || radarrSettings?.[0];
    // Get default Sonarr instance (first default or first in array)
    const defaultSonarr =
      sonarrSettings?.find((s) => s.isDefault) || sonarrSettings?.[0];

    const newConfig: CollectionFormConfig = {
      id: '', // Will be assigned on save
      name: '', // Will be generated from template
      type: undefined, // Start with no selection to show "Select Source..."
      subtype: '',
      template: '',
      customMovieTemplate: '', // Initialize empty custom movie template
      customTVTemplate: '', // Initialize empty custom TV template
      dynamicTitlePrefix: '', // Initialize empty dynamic title prefix
      visibilityConfig: {
        usersHome: true,
        serverOwnerHome: true,
        libraryRecommended: true,
      }, // Default to Users Home, Server Owner Home and Library Recommended
      isActive: true, // Placeholder for TypeScript - backend will compute actual value
      maxItems: 30,
      libraryId: '', // Start with no selection to show "Select Libraries..."
      libraryName: '',
      sortOrderHome: 1, // Default positioned item (0 is void)
      sortOrderLibrary: 1, // Default promoted section (0 is A-Z)
      customDays: 30, // Default for Tautulli collections
      tautulliStatType: 'plays', // Default stat type
      searchMissingMovies: false,
      searchMissingTV: false,
      autoApproveMovies: false,
      autoApproveTV: false,
      maxSeasonsToRequest: 0, // Default: no limit
      seasonsPerShowLimit: 0, // Default: all seasons
      seasonGrabOrder: 'first', // Default to first N seasons
      // Overseerr defaults
      overseerrRadarrServerId: overseerrSettings?.radarrServerId,
      overseerrRadarrProfileId: overseerrSettings?.radarrProfileId,
      overseerrRadarrRootFolder: overseerrSettings?.radarrRootFolder,
      overseerrRadarrTags: overseerrSettings?.radarrTags || [],
      overseerrSonarrServerId: overseerrSettings?.sonarrServerId,
      overseerrSonarrProfileId: overseerrSettings?.sonarrProfileId,
      overseerrSonarrRootFolder: overseerrSettings?.sonarrRootFolder,
      overseerrSonarrTags: overseerrSettings?.sonarrTags || [],
      // Direct download Radarr defaults
      directDownloadRadarrServerId: defaultRadarr?.id,
      directDownloadRadarrProfileId: defaultRadarr?.activeProfileId,
      directDownloadRadarrRootFolder: defaultRadarr?.activeDirectory,
      directDownloadRadarrTags: defaultRadarr?.tags || [],
      directDownloadRadarrMonitor: defaultRadarr?.monitorByDefault ?? true,
      directDownloadRadarrSearchOnAdd: defaultRadarr?.searchOnAdd ?? true,
      // Direct download Sonarr defaults
      directDownloadSonarrServerId: defaultSonarr?.id,
      directDownloadSonarrProfileId: defaultSonarr?.activeProfileId,
      directDownloadSonarrRootFolder: defaultSonarr?.activeDirectory,
      directDownloadSonarrTags: defaultSonarr?.tags || [],
      directDownloadSonarrMonitor: defaultSonarr?.monitorByDefault ?? true,
      directDownloadSonarrMonitorType: defaultSonarr?.monitorType,
      directDownloadSonarrSearchOnAdd: defaultSonarr?.searchOnAdd ?? true,
    };
    setEditingConfig(newConfig);
    setShowConfigForm(true);
  };

  const syncCollections = async () => {
    setSyncing(true);
    setSyncStarting(true);
    try {
      const response = await axios.post('/api/v1/collections/sync');

      // Immediately refresh sync status to see backend changes
      if (refreshSyncStatus && typeof refreshSyncStatus === 'function') {
        refreshSyncStatus();
      }

      const message =
        response.status === 202
          ? messages.collectionsSyncQueued
          : messages.collectionsSyncStarted;
      addToast(intl.formatMessage(message), {
        autoDismiss: true,
        appearance: 'success',
      });
      // Clear starting state after a short delay to allow real status to come through
      setTimeout(() => setSyncStarting(false), 2000);
    } catch (error) {
      addToast(intl.formatMessage(messages.failedStartSync), {
        autoDismiss: true,
        appearance: 'error',
      });
      setSyncStarting(false);
    } finally {
      setSyncing(false);
    }
  };

  const editCollectionConfig = (config: CollectionFormConfig) => {
    // Check if this is a hub config
    if (config.configType === 'hub') {
      // Find the actual hub config to check linking status
      const targetHub = localHubConfigs.find(
        (h: PlexHubConfig) => h.id === config.id
      );

      let configToEdit = config;

      // If this hub is linked to others, we need to edit them as a linked set
      if (targetHub?.isLinked && targetHub?.linkId) {
        // Find all hubs in the same link group
        const linkedHubs = localHubConfigs.filter(
          (h: PlexHubConfig) =>
            h.linkId === targetHub.linkId && h.isLinked && h.id !== config.id
        );

        if (linkedHubs.length > 0) {
          // Create a parent config representing all libraries for this linked hub group
          const allLibraryIds = [
            config.libraryId,
            ...linkedHubs.map((h: PlexHubConfig) => h.libraryId),
          ];
          const allLibraryNames = [
            config.libraryName,
            ...linkedHubs.map((h: PlexHubConfig) => h.libraryName),
          ];

          configToEdit = {
            ...config,
            libraryIds: allLibraryIds,
            libraryNames: allLibraryNames,
            // Use the actual linking properties from the hub
            isLinked: true,
            linkId: targetHub.linkId,
          };
        }
      }

      // Mark the config with its type for the form to render appropriately
      const hubConfig = {
        ...configToEdit,
        // Backend properties are already present on config, no need to copy them
      };
      setEditingConfig(hubConfig);
      setShowConfigForm(true);
      return;
    }

    // Check if this is a linked collection - if so, prepare for linked editing
    const configToEdit = prepareLinkedConfigForEditing(
      config,
      localCollectionConfigs
    );

    // Determine if this is a linked/managed collection
    // A collection is linked if:
    // 1. It has libraryId: 'all' (applies to all libraries)
    // 2. It has multiple libraryIds (applies to multiple specific libraries)
    // 3. There are other collections with the same type/subtype (manual linking)

    // Mark the config with appropriate flags for the form to render correctly
    // For linked collections, we want them to show as normal editable collections (not preexisting)
    const editConfig = {
      ...configToEdit,
      isAgregarrManaged: true, // All our collections are managed by Agregarr
    };

    setEditingConfig(editConfig);
    setShowConfigForm(true);
  };

  // Edit handlers for hubs and pre-existing collections
  const editHubConfig = (config: PlexHubConfig) => {
    // Check if this hub is linked to others - if so, prepare for linked editing
    const targetHub = config;
    let configToEdit:
      | CollectionFormConfig
      | PlexHubConfig
      | PreExistingCollectionConfig = config;

    if (targetHub?.isLinked && targetHub?.linkId) {
      // Find all hubs in the same link group
      const linkedHubs = localHubConfigs.filter(
        (h: PlexHubConfig) =>
          h.linkId === targetHub.linkId && h.isLinked && h.id !== config.id
      );

      if (linkedHubs.length > 0) {
        // Create a parent config representing all libraries for this linked hub group
        const allLibraryIds = [
          config.libraryId,
          ...linkedHubs.map((h: PlexHubConfig) => h.libraryId),
        ];
        const allLibraryNames = [
          config.libraryName,
          ...linkedHubs.map((h: PlexHubConfig) => h.libraryName),
        ];

        configToEdit = {
          ...config,
          libraryIds: allLibraryIds,
          libraryNames: allLibraryNames,
          // Use the actual linking properties from the hub
          isLinked: true,
          linkId: targetHub.linkId,
          // Mark as hub type for form detection
          configType: 'hub',
        };
      } else {
        configToEdit = {
          ...config,
          configType: 'hub',
        };
      }
    } else {
      configToEdit = {
        ...config,
        configType: 'hub',
      };
    }

    setEditingHubConfig(configToEdit as PlexHubConfig);
    setShowHubForm(true);
  };

  const editPreExistingConfig = (config: PreExistingCollectionConfig) => {
    // Check if this pre-existing collection is linked to others - if so, prepare for linked editing
    let configToEdit:
      | CollectionFormConfig
      | PlexHubConfig
      | PreExistingCollectionConfig = config;

    if (config?.isLinked && config?.linkId) {
      // Find all pre-existing collections in the same link group
      const linkedPreExisting = (localPreExistingConfigs || []).filter(
        (c: PreExistingCollectionConfig) =>
          c.linkId === config.linkId && c.isLinked && c.id !== config.id
      );

      if (linkedPreExisting.length > 0) {
        // Create a parent config representing all libraries for this linked group
        const allLibraryIds = [
          config.libraryId,
          ...linkedPreExisting.map(
            (c: PreExistingCollectionConfig) => c.libraryId
          ),
        ];
        const allLibraryNames = [
          config.libraryName,
          ...linkedPreExisting.map(
            (c: PreExistingCollectionConfig) => c.libraryName
          ),
        ];

        configToEdit = {
          ...config,
          libraryIds: allLibraryIds,
          libraryNames: allLibraryNames,
          // Use the actual linking properties
          isLinked: true,
          linkId: config.linkId,
          // Mark as pre-existing type for form detection
          configType: 'preExisting', // Metadata for form detection
        };
      } else {
        configToEdit = {
          ...config,
          configType: 'preExisting', // Metadata for form detection
        };
      }
    } else {
      configToEdit = {
        ...config,
        configType: 'preExisting', // Metadata for form detection
      };
    }

    // Set as pre-existing collection for proper form handling
    setEditingPreExistingConfig(configToEdit as PreExistingCollectionConfig);
    setShowPreExistingForm(true);
  };

  const saveHubConfig = async (
    config: CollectionFormConfig | PlexHubConfig | PreExistingCollectionConfig
  ) => {
    try {
      // Strip computed fields to avoid OpenAPI validation errors
      const hubConfig = config as PlexHubConfig;
      const payload: Omit<
        PlexHubConfig,
        'isActive' | 'collectionType' | 'missing'
      > = {
        id: hubConfig.id,
        hubIdentifier: hubConfig.hubIdentifier,
        name: hubConfig.name,
        libraryId: hubConfig.libraryId,
        libraryName: hubConfig.libraryName,
        mediaType: hubConfig.mediaType,
        sortOrderHome: hubConfig.sortOrderHome,
        sortOrderLibrary: hubConfig.sortOrderLibrary,
        isLibraryPromoted: hubConfig.isLibraryPromoted,
        visibilityConfig: hubConfig.visibilityConfig,
        isLinked: hubConfig.isLinked,
        linkId: hubConfig.linkId,
        isUnlinked: hubConfig.isUnlinked,
        ...(hubConfig.randomizeHomeOrder !== undefined && {
          randomizeHomeOrder: hubConfig.randomizeHomeOrder,
        }),
        ...(hubConfig.timeRestriction && {
          timeRestriction: hubConfig.timeRestriction,
        }),
      };
      await axios.put(`/api/v1/defaulthubs/${config.id}/settings`, payload);
      await revalidateDefaultHubs();
      addToast(intl.formatMessage(messages.hubConfigSaved), {
        autoDismiss: true,
        appearance: 'success',
      });
      setShowHubForm(false);
      setEditingHubConfig(null);
    } catch (error) {
      addToast(intl.formatMessage(messages.failedSaveHubConfig), {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  const savePreExistingConfig = async (
    config: CollectionFormConfig | PlexHubConfig | PreExistingCollectionConfig
  ) => {
    try {
      // Strip computed fields to avoid OpenAPI validation errors
      const preExistingConfig = config as PreExistingCollectionConfig;
      const payload: Omit<
        PreExistingCollectionConfig,
        'isActive' | 'collectionType' | 'missing'
      > = {
        id: preExistingConfig.id,
        collectionRatingKey: preExistingConfig.collectionRatingKey,
        name: preExistingConfig.name,
        libraryId: preExistingConfig.libraryId,
        libraryName: preExistingConfig.libraryName,
        mediaType: preExistingConfig.mediaType,
        sortOrderHome: preExistingConfig.sortOrderHome,
        sortOrderLibrary: preExistingConfig.sortOrderLibrary,
        isLibraryPromoted: preExistingConfig.isLibraryPromoted,
        visibilityConfig: preExistingConfig.visibilityConfig,
        isLinked: preExistingConfig.isLinked,
        linkId: preExistingConfig.linkId,
        isUnlinked: preExistingConfig.isUnlinked,
        ...(preExistingConfig.titleSort && {
          titleSort: preExistingConfig.titleSort,
        }),
        ...(preExistingConfig.randomizeHomeOrder !== undefined && {
          randomizeHomeOrder: preExistingConfig.randomizeHomeOrder,
        }),
        ...(preExistingConfig.everLibraryPromoted !== undefined && {
          everLibraryPromoted: preExistingConfig.everLibraryPromoted,
        }),
        ...(preExistingConfig.isPromotedToHub !== undefined && {
          isPromotedToHub: preExistingConfig.isPromotedToHub,
        }),
        ...(preExistingConfig.timeRestriction && {
          timeRestriction: preExistingConfig.timeRestriction,
        }),
        ...(preExistingConfig.customPoster && {
          customPoster: preExistingConfig.customPoster,
        }),
        ...(preExistingConfig.autoPoster !== undefined && {
          autoPoster: preExistingConfig.autoPoster,
        }),
        ...(preExistingConfig.autoPosterTemplate !== undefined && {
          autoPosterTemplate: preExistingConfig.autoPosterTemplate,
        }),
        ...(preExistingConfig.customWallpaper && {
          customWallpaper: preExistingConfig.customWallpaper,
        }),
        ...(preExistingConfig.customSummary && {
          customSummary: preExistingConfig.customSummary,
        }),
        ...(preExistingConfig.sortTitleOverride !== undefined && {
          sortTitleOverride: preExistingConfig.sortTitleOverride,
        }),
        ...(preExistingConfig.collectionSuffixMode && {
          collectionSuffixMode: preExistingConfig.collectionSuffixMode,
        }),
        ...(preExistingConfig.customTheme && {
          customTheme: preExistingConfig.customTheme,
        }),
        ...(preExistingConfig.enableCustomWallpaper !== undefined && {
          enableCustomWallpaper: preExistingConfig.enableCustomWallpaper,
        }),
        ...(preExistingConfig.enableCustomSummary !== undefined && {
          enableCustomSummary: preExistingConfig.enableCustomSummary,
        }),
        ...(preExistingConfig.enableCustomTheme !== undefined && {
          enableCustomTheme: preExistingConfig.enableCustomTheme,
        }),
      };
      const putResponse = await axios.put(
        `/api/v1/preexisting/${config.id}/settings`,
        payload
      );
      let didShowSpecificToast = false;
      if (putResponse.data?.preExistingCollectionConfig) {
        checkForPromotionMismatch(
          putResponse.data.preExistingCollectionConfig,
          'preexisting'
        );
        didShowSpecificToast = notifyImplicitPromotion(
          preExistingConfig,
          putResponse.data.preExistingCollectionConfig
        );
      }
      await revalidatePreExisting();
      if (!didShowSpecificToast) {
        addToast(intl.formatMessage(messages.preExistingConfigSaved), {
          autoDismiss: true,
          appearance: 'success',
        });
      }
      setShowPreExistingForm(false);
      setEditingPreExistingConfig(null);
    } catch (error) {
      addToast(intl.formatMessage(messages.failedSavePreExistingConfig), {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  const closeHubModal = () => {
    setShowHubForm(false);
    setEditingHubConfig(null);
  };

  const closePreExistingModal = () => {
    setShowPreExistingForm(false);
    setEditingPreExistingConfig(null);
  };

  // Unified hide handler that routes to appropriate type-specific handler
  const handleHideConfig = async (
    config: CollectionFormConfig | PlexHubConfig | PreExistingCollectionConfig
  ) => {
    const hiddenVisibility = {
      usersHome: false,
      serverOwnerHome: false,
      libraryRecommended: false,
    };

    if ('collectionRatingKey' in config) {
      // This is a PreExistingCollectionConfig - handle linking
      const preExistingConfig = config as PreExistingCollectionConfig;

      // Check if this is linked to others
      const isLinked = Boolean(
        preExistingConfig.isLinked && preExistingConfig.linkId
      );
      const itemsToUpdate =
        isLinked && preExistingConfig.linkId
          ? localPreExistingConfigs.filter(
              (c: PreExistingCollectionConfig) =>
                c.linkId === preExistingConfig.linkId && c.isLinked
            )
          : [preExistingConfig];

      const updatedPreExistingConfigs = localPreExistingConfigs.map(
        (c: PreExistingCollectionConfig) => {
          const shouldUpdate = itemsToUpdate.some((item) => item.id === c.id);
          return shouldUpdate
            ? { ...c, visibilityConfig: hiddenVisibility }
            : c;
        }
      );

      // Update each pre-existing config individually
      const configsToUpdate = itemsToUpdate.map((config) => ({
        ...config,
        visibilityConfig: hiddenVisibility,
      }));
      await saveIndividualConfigs(configsToUpdate);

      setLocalPreExistingConfigs(updatedPreExistingConfigs);
      revalidateAll();
      const itemCount = itemsToUpdate.length;
      addToast(
        `${
          itemCount === 1
            ? 'Pre-existing collection'
            : `${itemCount} linked pre-existing collections`
        } hidden successfully`,
        { autoDismiss: true, appearance: 'success' }
      );
    } else if ('hubIdentifier' in config && !('subtype' in config)) {
      // This is a PlexHubConfig - handle linking
      const hubConfig = config as PlexHubConfig;

      // Check if this is linked to others
      const isLinked = Boolean(hubConfig.isLinked && hubConfig.linkId);
      const itemsToUpdate =
        isLinked && hubConfig.linkId
          ? localHubConfigs.filter(
              (h: PlexHubConfig) => h.linkId === hubConfig.linkId && h.isLinked
            )
          : [hubConfig];

      // Update each config individually
      const updatedConfigs = itemsToUpdate.map((config) => ({
        ...config,
        visibilityConfig: hiddenVisibility,
      }));

      // Use individual API calls for each config
      await saveIndividualConfigs(updatedConfigs);

      // Update local state after successful API calls
      const updatedHubConfigs = localHubConfigs.map((h: PlexHubConfig) => {
        const shouldUpdate = itemsToUpdate.some((item) => item.id === h.id);
        return shouldUpdate ? { ...h, visibilityConfig: hiddenVisibility } : h;
      });
      setLocalHubConfigs(updatedHubConfigs);

      revalidateAll();
      const itemCount = itemsToUpdate.length;
      addToast(
        `${
          itemCount === 1 ? 'Hub' : `${itemCount} linked hubs`
        } hidden successfully`,
        { autoDismiss: true, appearance: 'success' }
      );
    } else {
      // This is a CollectionFormConfig (hub converted to collection form)
      await hideHubConfig(config as CollectionFormConfig);
    }
  };

  const hideHubConfig = async (config: CollectionFormConfig) => {
    if (config.configType !== 'hub') {
      return;
    }

    // Check if this hub is linked to other hubs using the proper isLinked/linkId properties
    const targetHub = localHubConfigs.find(
      (h: PlexHubConfig) => h.id === config.id
    );
    const isLinked = Boolean(targetHub?.isLinked && targetHub?.linkId);

    // Update all hubs in the same link group or just this one
    const hubsToUpdate =
      isLinked && targetHub?.linkId
        ? localHubConfigs.filter(
            (h: PlexHubConfig) => h.linkId === targetHub.linkId && h.isLinked
          )
        : localHubConfigs.filter((h: PlexHubConfig) => h.id === config.id);

    const updatedHubConfigs = localHubConfigs.map((h: PlexHubConfig) => {
      const shouldUpdate = hubsToUpdate.some(
        (hub: PlexHubConfig) => hub.id === h.id
      );
      return shouldUpdate
        ? {
            ...h,
            visibilityConfig: {
              usersHome: false,
              serverOwnerHome: false,
              libraryRecommended: false,
            },
          }
        : h;
    });

    try {
      // Update each hub individually using individual API calls
      const configsToUpdate = hubsToUpdate.map((hub) => ({
        ...hub,
        visibilityConfig: {
          usersHome: false,
          serverOwnerHome: false,
          libraryRecommended: false,
        },
      }));

      await saveIndividualConfigs(configsToUpdate);

      // Update local state after successful API calls
      setLocalHubConfigs(updatedHubConfigs);
      revalidateAll();

      const message = isLinked
        ? `Linked hub hidden across ${hubsToUpdate.length} libraries successfully`
        : 'Hub hidden successfully';

      addToast(message, {
        autoDismiss: true,
        appearance: 'success',
      });
    } catch (error) {
      // Rollback on error
      setLocalHubConfigs(localHubConfigs);
      const errorMessage = isLinked
        ? 'Failed to hide linked hubs'
        : 'Failed to hide hub';

      addToast(errorMessage, {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  const deleteCollectionConfig = async (configId: string) => {
    // Only collections can be deleted - hubs and pre-existing collections cannot be deleted, only hidden
    // Find the collection to delete - it must exist in localCollectionConfigs
    const configToDelete = localCollectionConfigs.find(
      (c: CollectionFormConfig) => c.id === configId
    );
    if (!configToDelete) {
      addToast(intl.formatMessage(messages.collectionNotFound), {
        autoDismiss: true,
        appearance: 'error',
      });
      return;
    }

    // Determine which configs will be deleted (for UI state updates)
    let configIdsToDelete: string[] = [configId];

    // If this is a linked collection, find all configs in the same group for UI state update
    const linkedConfigs =
      configToDelete.isLinked && configToDelete.linkId
        ? localCollectionConfigs.filter(
            (c: CollectionFormConfig) =>
              c.type === configToDelete.type &&
              c.subtype === configToDelete.subtype &&
              c.linkId === configToDelete.linkId && // Same group ID
              c.isLinked && // Must also be actively linked
              c.id !== configId
          )
        : [];

    if (linkedConfigs.length > 0) {
      // This is a linked collection - all linked configs will be deleted by backend
      configIdsToDelete = [
        configId,
        ...linkedConfigs.map((c: CollectionFormConfig) => c.id),
      ];
    }

    // Filter out all configs that will be deleted (for UI state)
    const updatedConfigs = localCollectionConfigs.filter(
      (c: CollectionFormConfig) => !configIdsToDelete.includes(c.id)
    );
    const isLastCollection = updatedConfigs.length === 0;

    // Update local state immediately
    setLocalCollectionConfigs(updatedConfigs);

    try {
      // Make single DELETE request - backend handles linked collection deletion
      await axios.delete(`/api/v1/collections/${configId}`);

      // Refresh cached collections list (used for name uniqueness checks, etc.)
      await revalidateCollections();

      // If this was the last collection, trigger final sync to clean up Plex
      if (isLastCollection && data) {
        try {
          // First trigger a final sync to clean up all collections and labels
          await axios.post('/api/v1/collections/sync');

          // Then save current Plex settings
          await axios.post('/api/v1/settings/plex', {
            ip: data.ip,
            port: data.port,
            useSsl: data.useSsl,
            webAppUrl: data.webAppUrl,
          });

          addToast(intl.formatMessage(messages.lastCollectionDeleted), {
            autoDismiss: true,
            appearance: 'success',
          });
        } catch (error) {
          // Failed to complete final cleanup after deleting last config
          addToast(
            'Collection deleted but failed to complete final cleanup. Manual cleanup may be required.',
            {
              autoDismiss: true,
              appearance: 'warning',
            }
          );
        }
      } else {
        const successMessage =
          configIdsToDelete.length > 1
            ? `${configIdsToDelete.length} linked collections deleted successfully`
            : intl.formatMessage(messages.collectionConfigDeleted);

        addToast(successMessage, {
          autoDismiss: true,
          appearance: 'success',
        });
      }
    } catch (error) {
      // Error already handled in saveCollectionConfigs
    }
  };

  const saveCollectionConfig = async (
    config: CollectionFormConfig | PlexHubConfig | PreExistingCollectionConfig
  ) => {
    // Handle hub configs separately
    if ((config as CollectionFormConfig).configType === 'hub') {
      // Cast to CollectionFormConfig since form converts everything to this format
      const hubConfig = config as CollectionFormConfig;
      try {
        // Check if this is a linked hub (affects multiple libraries)
        const isLinked = Boolean(hubConfig.isLinked);

        if (isLinked && hubConfig.linkId) {
          // This is a linked hub - update all related hubs in the same link group
          const updatedHubConfigs = [...localHubConfigs];

          // Find and update all hubs with the same linkId
          const linkedHubIndices = updatedHubConfigs
            .map((h, index) => ({ hub: h, index }))
            .filter(
              ({ hub }) => hub.linkId === hubConfig.linkId && hub.isLinked
            )
            .map(({ index }) => index);

          linkedHubIndices.forEach((hubIndex) => {
            // Update the existing hub config
            updatedHubConfigs[hubIndex] = {
              ...updatedHubConfigs[hubIndex],
              visibilityConfig: hubConfig.visibilityConfig,
              timeRestriction: hubConfig.timeRestriction,
              // Preserve linking properties
              isLinked: true,
              linkId: hubConfig.linkId,
            };
          });

          // Update local state immediately
          setLocalHubConfigs(updatedHubConfigs);

          // Save updated hub configs individually
          await saveIndividualConfigs(
            updatedHubConfigs.filter((h) =>
              linkedHubIndices.some(
                (index) => updatedHubConfigs[index].id === h.id
              )
            )
          );

          addToast(
            `Linked hub configuration saved successfully across ${linkedHubIndices.length} hubs!`,
            {
              autoDismiss: true,
              appearance: 'success',
            }
          );
        } else {
          // This is a single hub - update just this one
          const existingHubIndex = localHubConfigs.findIndex(
            (h: PlexHubConfig) => h.id === hubConfig.id
          );
          if (existingHubIndex >= 0) {
            const updatedHubConfigs = [...localHubConfigs];
            // Convert back to hub config format with proper type handling
            updatedHubConfigs[existingHubIndex] = {
              ...updatedHubConfigs[existingHubIndex],
              hubIdentifier:
                hubConfig.subtype ||
                updatedHubConfigs[existingHubIndex].hubIdentifier,
              name: hubConfig.name,
              libraryId: hubConfig.libraryId,
              libraryName: hubConfig.libraryName,
              mediaType: hubConfig.mediaType || 'movie',
              sortOrderLibrary: hubConfig.sortOrderLibrary || 0,
              visibilityConfig: hubConfig.visibilityConfig,
              timeRestriction: hubConfig.timeRestriction,
            };

            // Update local state immediately
            setLocalHubConfigs(updatedHubConfigs);

            // Save the single updated hub config
            await saveIndividualConfigs([updatedHubConfigs[existingHubIndex]]);

            addToast(intl.formatMessage(messages.hubConfigSaved), {
              autoDismiss: true,
              appearance: 'success',
            });
          }
        }

        revalidateAll();
      } catch (error) {
        addToast(intl.formatMessage(messages.failedSaveHubConfig), {
          autoDismiss: true,
          appearance: 'error',
        });
      }

      setShowConfigForm(false);
      setEditingConfig(null);
      return;
    }

    // Handle regular collection configs (and pre-existing that don't have hub routing)
    // Cast to CollectionFormConfig since we're in the collection handling branch
    try {
      const collectionConfig = config as CollectionFormConfig;
      const existingIndex = localCollectionConfigs.findIndex(
        (c: CollectionFormConfig) => c.id === collectionConfig.id
      );
      let updatedConfigs: CollectionFormConfig[] = [];
      let changedConfigs: CollectionFormConfig[] = [];

      if (existingIndex >= 0) {
        // Update existing config - backend will handle linked collection propagation
        updatedConfigs = [...localCollectionConfigs];
        updatedConfigs[existingIndex] = collectionConfig;

        // Always send API call for only the single config that changed
        // Backend will automatically propagate changes to linked configs
        changedConfigs = [collectionConfig];
      } else {
        // Add new config(s) - Use new simplified backend API
        try {
          // Use the new backend create endpoint that handles multi-library expansion
          const response = await axios.post(
            '/api/v1/collections/create',
            collectionConfig
          );

          if (response.status === 201 && response.data.collectionConfigs) {
            const createdConfigs = response.data.collectionConfigs;

            // Update local state with the created configs
            updatedConfigs = [...localCollectionConfigs, ...createdConfigs];
            setLocalCollectionConfigs(updatedConfigs);

            // A Sort Title typed at creation can disagree with the section
            // the collection is created into just as easily as one typed
            // later, and the mismatch is silent either way - the collection
            // sits in one section here and sorts into the other in Plex.
            // Only the edit path asked about it, so creating with a non-"!"
            // Sort Title on a promoted collection said nothing at all.
            for (const created of createdConfigs) {
              checkForPromotionMismatch(created);
            }

            const configCount = createdConfigs.length;
            const successMessage =
              configCount === 1
                ? 'Collection created successfully!'
                : `${configCount} linked collections created successfully!`;

            addToast(successMessage, {
              autoDismiss: true,
              appearance: 'success',
            });

            // Check for inactive collections
            if (hideInactiveCollections) {
              const hasInactiveNewCollection = createdConfigs.some(
                (newConfig: CollectionFormConfig) => {
                  return (
                    newConfig.timeRestriction &&
                    !newConfig.timeRestriction.alwaysActive
                  );
                }
              );

              if (hasInactiveNewCollection) {
                setShowInactiveHelp(true);
                setTimeout(() => setShowInactiveHelp(false), 10000);
              }
            }

            setShowConfigForm(false);
            setEditingConfig(null);
            revalidateAll();
            return; // Early return - we're done
          }
        } catch (error) {
          addToast(
            apiErrorMessage(
              error,
              'Failed to create collection. Please try again.'
            ),
            {
              autoDismiss: true,
              appearance: 'error',
            }
          );

          return; // Early return on error
        }
      }

      // Only send API calls for collections that actually changed
      if (changedConfigs.length > 0) {
        await saveCollectionConfigs(changedConfigs);
        // Refresh data from backend - this will pick up any linked collection changes
        // that the backend automatically propagated
        revalidateAll();
      } else {
        // Update local React state if no API calls needed
        setLocalCollectionConfigs(updatedConfigs);
      }

      setShowConfigForm(false);
      setEditingConfig(null);
    } catch {
      // saveCollectionConfigs already toasted the specific reason; skipping the close below keeps the modal open with the user's edits
    }
  };

  // Helper function to apply tab filtering to different config types
  const filterConfigsByTab = <
    T extends {
      isActive: boolean;
      visibilityConfig: {
        usersHome: boolean;
        serverOwnerHome: boolean;
        libraryRecommended: boolean;
      };
      timeRestriction?: {
        alwaysActive?: boolean;
        removeFromPlexWhenInactive?: boolean;
        inactiveVisibilityConfig?: {
          usersHome?: boolean;
          serverOwnerHome?: boolean;
          libraryRecommended?: boolean;
        };
      };
      collectionType?: CollectionType;
    }
  >(
    configs: T[],
    isHubConfig = false
  ): T[] => {
    return configs.filter((config) => {
      if (activeTab === 'home') {
        // Home tab: Items with home visibility
        if (hideInactiveCollections && !config.isActive) {
          // First check: if collection is removed from Plex when inactive, hide it
          if (config.timeRestriction?.removeFromPlexWhenInactive) return false;

          // Second check: use inactive visibility config for promotion settings
          const inactiveVisibilityConfig = config.timeRestriction
            ?.inactiveVisibilityConfig ?? {
            usersHome: false,
            serverOwnerHome: false,
            libraryRecommended: true,
          };

          return (
            inactiveVisibilityConfig.usersHome ||
            inactiveVisibilityConfig.serverOwnerHome
          );
        }

        // Active collections: use regular visibility config
        return (
          config.visibilityConfig?.usersHome ||
          config.visibilityConfig?.serverOwnerHome
        );
      } else if (activeTab === 'recommended') {
        // Recommended tab: Items with library recommended visibility
        if (hideInactiveCollections && !config.isActive) {
          // First check: if collection is removed from Plex when inactive, hide it
          if (config.timeRestriction?.removeFromPlexWhenInactive) return false;

          // Second check: use inactive visibility config for promotion settings
          const inactiveVisibilityConfig = config.timeRestriction
            ?.inactiveVisibilityConfig ?? {
            usersHome: false,
            serverOwnerHome: false,
            libraryRecommended: true,
          };
          return inactiveVisibilityConfig.libraryRecommended;
        }

        // Active collections: use regular visibility config
        return config.visibilityConfig?.libraryRecommended;
      } else {
        // Library tab: Show all collections that exist in Plex
        if (hideInactiveCollections && !config.isActive) {
          // Only hide if collection is completely removed from Plex
          return !config.timeRestriction?.removeFromPlexWhenInactive;
        }

        // For hub configs in library tab, only show promoted collections (not default algorithmic hubs)
        if (
          isHubConfig &&
          config.collectionType === CollectionType.DEFAULT_PLEX_HUB
        ) {
          return false; // Don't show default Plex hubs in library tab
        }

        // Show all regular collections and promoted hubs in library tab
        return true;
      }
    });
  };

  // Apply filtering to each config type separately using raw data
  const filteredCollectionConfigs = localCollectionConfigs.filter(
    (config: CollectionFormConfig) => {
      return filterConfigsByTab([config], false).length > 0;
    }
  );

  const filteredHubConfigs = filterConfigsByTab(filteredBuiltInHubs, true);
  const filteredPreExistingConfigs = filterConfigsByTab(
    deduplicatedPreExistingConfigs,
    true
  );

  // Work with native types - no conversion needed!
  // Group each type separately by library
  const collectionsByLibrary = new Map<string, CollectionFormConfig[]>();
  const hubsByLibrary = new Map<string, PlexHubConfig[]>();
  const preExistingByLibrary = new Map<string, PreExistingCollectionConfig[]>();

  // Group collections by library
  filteredCollectionConfigs.forEach((config) => {
    const libraryId = config.libraryId;
    if (!collectionsByLibrary.has(libraryId)) {
      collectionsByLibrary.set(libraryId, []);
    }
    collectionsByLibrary.get(libraryId)?.push(config);
  });

  // Group hubs by library
  filteredHubConfigs.forEach((hub) => {
    const libraryId = hub.libraryId;
    if (!hubsByLibrary.has(libraryId)) {
      hubsByLibrary.set(libraryId, []);
    }
    hubsByLibrary.get(libraryId)?.push(hub);
  });

  // Group pre-existing by library
  filteredPreExistingConfigs.forEach((preExisting) => {
    const libraryId = preExisting.libraryId;
    if (!preExistingByLibrary.has(libraryId)) {
      preExistingByLibrary.set(libraryId, []);
    }
    preExistingByLibrary.get(libraryId)?.push(preExisting);
  });

  // Get all libraries that have any content
  const allLibraryIds = new Set([
    ...Array.from(collectionsByLibrary.keys()),
    ...Array.from(hubsByLibrary.keys()),
    ...Array.from(preExistingByLibrary.keys()),
  ]);

  const allLibraries = libraries;

  // Calculate missing collections count for cleanup button
  const missingCount = useMemo(() => {
    const missingCollections = localCollectionConfigs.filter(
      (c) => c.missing
    ).length;
    const missingHubs = localHubConfigs.filter((h) => h.missing).length;
    const missingPreExisting = localPreExistingConfigs.filter(
      (p) => p.missing
    ).length;
    return missingCollections + missingHubs + missingPreExisting;
  }, [localCollectionConfigs, localHubConfigs, localPreExistingConfigs]);

  // Cleanup missing collections function
  const cleanupMissingCollections = async () => {
    if (missingCount === 0) return;

    const confirmed = window.confirm(
      `Remove ${missingCount} missing collection configuration${
        missingCount !== 1 ? 's' : ''
      }? This cannot be undone.`
    );

    if (!confirmed) return;

    try {
      // Call cleanup API endpoint (to be implemented)
      await axios.delete('/api/v1/collections/cleanup-missing');

      // Remove missing items from local state
      setLocalCollectionConfigs((prev) => prev.filter((c) => !c.missing));
      setLocalHubConfigs((prev) => prev.filter((h) => !h.missing));
      setLocalPreExistingConfigs((prev) => prev.filter((p) => !p.missing));

      // Revalidate all data
      revalidateAll();

      addToast(
        `${missingCount} missing collection configuration${
          missingCount !== 1 ? 's' : ''
        } removed successfully`,
        {
          autoDismiss: true,
          appearance: 'success',
        }
      );
    } catch (error) {
      addToast(intl.formatMessage(messages.failedCleanupMissing), {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  // Promote/Demote handlers - separate handlers for each collection type
  const handlePromoteCollection = async (config: CollectionFormConfig) => {
    try {
      const response = await axios.patch(
        `/api/v1/collections/${config.id}/promote`
      );

      // Update local state
      const updatedConfig = response.data.config;
      setLocalCollectionConfigs((prev: CollectionFormConfig[]) =>
        prev.map((c: CollectionFormConfig) =>
          c.id === config.id ? updatedConfig : c
        )
      );

      // Revalidate all data
      revalidateAll();

      addToast(intl.formatMessage(messages.collectionPromoted), {
        autoDismiss: true,
        appearance: 'success',
      });
    } catch (error) {
      addToast(intl.formatMessage(messages.failedPromoteCollection), {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  const handleDemoteCollection = async (config: CollectionFormConfig) => {
    try {
      const response = await axios.patch(
        `/api/v1/collections/${config.id}/demote`
      );

      // Update local state
      const updatedConfig = response.data.config;
      setLocalCollectionConfigs((prev: CollectionFormConfig[]) =>
        prev.map((c: CollectionFormConfig) =>
          c.id === config.id ? updatedConfig : c
        )
      );

      // Revalidate all data
      revalidateAll();

      addToast(intl.formatMessage(messages.collectionMovedToAlphabetical), {
        autoDismiss: true,
        appearance: 'success',
      });
    } catch (error) {
      addToast(intl.formatMessage(messages.failedDemoteCollection), {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  const handlePromotePreExisting = async (
    config: PreExistingCollectionConfig
  ) => {
    try {
      const response = await axios.patch(
        `/api/v1/preexisting/${config.id}/promote`
      );

      // Update local state
      const updatedConfig = response.data.config;
      setLocalPreExistingConfigs((prev: PreExistingCollectionConfig[]) =>
        prev.map((c: PreExistingCollectionConfig) =>
          c.id === config.id ? updatedConfig : c
        )
      );

      // Revalidate all data
      revalidateAll();

      addToast(intl.formatMessage(messages.collectionPromoted), {
        autoDismiss: true,
        appearance: 'success',
      });
    } catch (error) {
      addToast(intl.formatMessage(messages.failedPromoteCollection), {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  const handleDemotePreExisting = async (
    config: PreExistingCollectionConfig
  ) => {
    try {
      const response = await axios.patch(
        `/api/v1/preexisting/${config.id}/demote`
      );

      // Update local state
      const updatedConfig = response.data.config;
      setLocalPreExistingConfigs((prev: PreExistingCollectionConfig[]) =>
        prev.map((c: PreExistingCollectionConfig) =>
          c.id === config.id ? updatedConfig : c
        )
      );

      // Revalidate all data
      revalidateAll();

      addToast(intl.formatMessage(messages.collectionMovedToAlphabetical), {
        autoDismiss: true,
        appearance: 'success',
      });
    } catch (error) {
      addToast(intl.formatMessage(messages.failedDemoteCollection), {
        autoDismiss: true,
        appearance: 'error',
      });
    }
  };

  const {
    showExportPicker,
    setShowExportPicker,
    exportPickerItems,
    handleExport,
  } = useCollectionExport(localCollectionConfigs);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          <Button
            buttonType="primary"
            onClick={addCollectionConfig}
            disabled={isFirstTimeUser}
            className={`flex items-center space-x-2 ${
              isFirstTimeUser
                ? 'pointer-events-none cursor-not-allowed opacity-30'
                : ''
            }`}
            title={
              isFirstTimeUser
                ? 'Please discover your Plex setup first'
                : undefined
            }
          >
            <PlusIcon className="h-4 w-4" />
            <span>{intl.formatMessage(messages.addCollection)}</span>
          </Button>

          {/* First-time setup discovery hint */}
          <div className="relative">
            <Button
              buttonType="default"
              onClick={() =>
                discoverPlexHubs({
                  localCollectionConfigs,
                  localHubConfigs,
                  localPreExistingConfigs,
                  setLocalCollectionConfigs,
                  setLocalHubConfigs,
                  setLocalPreExistingConfigs,
                  setDiscoveringHubs,
                  revalidateAll,
                  addToast,
                })
              }
              disabled={discoveringHubs}
              className={`flex items-center space-x-2 ${
                isFirstTimeUser && !discoveringHubs
                  ? 'scale-105 transform border-4 border-orange-700 bg-orange-700 text-base font-bold text-white shadow-sm shadow-orange-600/50 hover:bg-orange-800'
                  : ''
              }`}
              style={
                isFirstTimeUser && !discoveringHubs
                  ? {
                      animation: 'border-pulse 2s infinite',
                    }
                  : undefined
              }
            >
              <MagnifyingGlassIcon className="h-4 w-4" />
              <span>
                {discoveringHubs
                  ? 'Discovering...'
                  : 'Discover Existing Collections & Hubs'}
              </span>
            </Button>
          </div>

          {/* Cleanup missing collections button - only show when there are missing items */}
          {missingCount > 0 && (
            <Button
              buttonType="warning"
              onClick={cleanupMissingCollections}
              className="flex items-center space-x-2"
            >
              <ExclamationTriangleIcon className="h-4 w-4" />
              <span>
                {intl.formatMessage(messages.cleanUpMissingCollections, {
                  count: missingCount,
                })}
              </span>
            </Button>
          )}

          {/* Export/Import buttons */}
          <Button
            buttonType="default"
            onClick={() => setShowExportPicker(true)}
            disabled={localCollectionConfigs.length === 0}
            className="flex items-center space-x-2"
          >
            <ArrowDownTrayIcon className="h-4 w-4" />
            <span>Export</span>
          </Button>
          <ImportCollections
            trigger={
              <Button
                buttonType="default"
                className="flex items-center space-x-2"
              >
                <ArrowUpTrayIcon className="h-4 w-4" />
                <span>Import</span>
              </Button>
            }
          />
        </div>
        {(localCollectionConfigs.length > 0 || localHubConfigs.length > 0) && (
          <div className="flex items-center space-x-4">
            <GlobalSyncStatus
              isStarting={syncStarting}
              onSyncStart={(refreshFn) => setRefreshSyncStatus(() => refreshFn)}
              onSyncComplete={revalidateAll}
            />
            <div className="relative inline-block">
              <div className="flex">
                <Button
                  buttonType="primary"
                  onClick={syncCollections}
                  disabled={syncing || isFirstTimeUser}
                  className={`flex items-center space-x-2 rounded-r-none ${
                    isFirstTimeUser
                      ? 'pointer-events-none cursor-not-allowed opacity-30'
                      : ''
                  }`}
                >
                  <ArrowPathIcon
                    className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`}
                  />
                  <span>{syncing ? 'Syncing...' : 'Sync Collections'}</span>
                </Button>
                <Menu as="div" className="relative inline-block">
                  <Menu.Button
                    disabled={syncing || isFirstTimeUser}
                    className={`focus:ring-orange inline-flex h-full items-center rounded-r-md border-l border-orange-500 bg-orange-500 bg-opacity-80 px-2 text-white transition hover:bg-opacity-100 focus:border-orange-500 focus:outline-none focus:ring ${
                      syncing || isFirstTimeUser
                        ? 'cursor-not-allowed opacity-30'
                        : ''
                    }`}
                  >
                    <ChevronDownIcon className="h-4 w-4" aria-hidden="true" />
                  </Menu.Button>
                  <Transition
                    as={React.Fragment}
                    enter="transition ease-out duration-100"
                    enterFrom="transform opacity-0 scale-95"
                    enterTo="transform opacity-100 scale-100"
                    leave="transition ease-in duration-75"
                    leaveFrom="transform opacity-100 scale-100"
                    leaveTo="transform opacity-0 scale-95"
                  >
                    <Menu.Items className="absolute right-0 z-10 mt-2 w-56 origin-top-right rounded-md bg-gray-800 shadow-lg ring-1 ring-black ring-opacity-5 focus:outline-none">
                      <div className="py-1">
                        <Menu.Item>
                          {({ active }) => (
                            <button
                              onClick={() => router.push('/settings/jobs')}
                              className={`${
                                active
                                  ? 'bg-gray-700 text-white'
                                  : 'text-gray-300'
                              } block w-full px-4 py-2 text-left text-sm`}
                            >
                              {intl.formatMessage(messages.changeSchedule)}
                            </button>
                          )}
                        </Menu.Item>
                      </div>
                    </Menu.Items>
                  </Transition>
                </Menu>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Placeholder/Filtered Hub Warning Alert */}
      {shouldShowPlaceholderAlert && (
        <Alert type="warning" title="Filtered Hubs Recommended">
          <div className="space-y-2">
            <p>
              <FormattedMessage
                {...messages.placeholderWarning}
                values={{
                  strong: (chunks) => <strong>{chunks}</strong>,
                }}
              />
            </p>
            {libraryIssues.map((issue) => (
              <div key={issue.libraryName} className="ml-4">
                <p className="font-semibold text-orange-300">
                  {issue.libraryName}:
                </p>
                <ul className="ml-4 list-disc space-y-1">
                  {issue.problematicHubs.map((hub) => (
                    <li key={hub.hubName}>
                      {hub.hubName} -{' '}
                      {hub.hasFilteredHub ? (
                        <FormattedMessage
                          {...messages.disableVisibilityFilteredHub}
                          values={{
                            filteredHubType: hub.filteredHubType,
                            strong: (chunks) => <strong>{chunks}</strong>,
                          }}
                        />
                      ) : (
                        <FormattedMessage
                          {...messages.createFilteredHub}
                          values={{
                            filteredHubType: hub.filteredHubType,
                            strong: (chunks) => <strong>{chunks}</strong>,
                          }}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </Alert>
      )}

      {/* Main Tabs for Home, Recommended, Library, and Inactive - only show when not filtering */}
      {!filterTab && (
        <div className="border-b border-gray-700">
          <nav className="-mb-px flex space-x-8">
            <button
              onClick={() => {
                if (!isFirstTimeUser) {
                  setActiveTab('home');
                  setActiveLibraryId('');
                }
              }}
              disabled={isFirstTimeUser}
              className={`border-b-2 px-1 py-2 text-sm font-medium ${
                isFirstTimeUser
                  ? 'cursor-not-allowed border-transparent text-gray-600 opacity-50'
                  : activeTab === 'home'
                  ? 'border-orange-400 text-orange-300'
                  : 'border-transparent text-gray-400 hover:border-gray-300 hover:text-gray-300'
              }`}
            >
              {intl.formatMessage(messages.home)}
            </button>
            <button
              onClick={() => {
                if (!isFirstTimeUser) {
                  setActiveTab('recommended');
                  setActiveLibraryId(allLibraries[0]?.key || '');
                }
              }}
              disabled={isFirstTimeUser}
              className={`border-b-2 px-1 py-2 text-sm font-medium ${
                isFirstTimeUser
                  ? 'cursor-not-allowed border-transparent text-gray-600 opacity-50'
                  : activeTab === 'recommended'
                  ? 'border-orange-400 text-orange-300'
                  : 'border-transparent text-gray-400 hover:border-gray-300 hover:text-gray-300'
              }`}
            >
              {intl.formatMessage(messages.recommended)}
            </button>
            <button
              onClick={() => {
                if (!isFirstTimeUser) {
                  setActiveTab('library');
                  setActiveLibraryId(allLibraries[0]?.key || '');
                }
              }}
              disabled={isFirstTimeUser}
              className={`border-b-2 px-1 py-2 text-sm font-medium ${
                isFirstTimeUser
                  ? 'cursor-not-allowed border-transparent text-gray-600 opacity-50'
                  : activeTab === 'library'
                  ? 'border-orange-400 text-orange-300'
                  : 'border-transparent text-gray-400 hover:border-gray-300 hover:text-gray-300'
              }`}
            >
              {intl.formatMessage(messages.library)}
            </button>
          </nav>

          {/* Ordering Explanation */}
          <div className="bg-stone-800/30 px-4 py-2 text-center text-xs text-gray-500">
            <FormattedMessage
              {...messages.orderingExplanation}
              values={{
                strong: (chunks) => <strong>{chunks}</strong>,
              }}
            />
          </div>
        </div>
      )}

      {/* Toggle control for hiding/showing inactive collections - only show when collections are present */}
      {(localCollectionConfigs.length > 0 ||
        localHubConfigs.length > 0 ||
        localPreExistingConfigs.length > 0) && (
        <div className="flex items-center justify-between border-b border-gray-700 bg-stone-800/20 px-4 py-2">
          <div className="flex items-center space-x-2">
            <span className="text-sm text-gray-400">
              {hideInactiveCollections
                ? 'Hiding inactive not shown in Plex'
                : 'Showing All'}
            </span>
          </div>
          <button
            onClick={() => {
              setHideInactiveCollections(!hideInactiveCollections);
              // Hide the help when user clicks the button
              if (showInactiveHelp) {
                setShowInactiveHelp(false);
              }
            }}
            className={`relative rounded px-3 py-1 text-xs font-medium transition-colors ${
              hideInactiveCollections
                ? 'bg-orange-600 text-white hover:bg-orange-700'
                : 'bg-gray-600 text-gray-300 hover:bg-gray-500'
            }`}
          >
            {hideInactiveCollections
              ? 'Show All'
              : 'Hide Inactive Not Shown in Plex'}

            {/* Helper text for inactive collection added */}
            {showInactiveHelp && hideInactiveCollections && (
              <div className="absolute right-full top-1/2 z-50 mr-3 -translate-y-1/2 transform">
                <div className="relative animate-pulse whitespace-nowrap rounded-lg border border-orange-500 bg-orange-900/95 px-3 py-1 text-sm text-orange-100 shadow-sm">
                  <span className="font-semibold">
                    {intl.formatMessage(messages.clickToSeeInactive)}
                  </span>
                  {/* Arrow pointing to the button */}
                  <div className="absolute left-full top-1/2 h-0 w-0 -translate-y-1/2 transform border-b-4 border-l-4 border-t-4 border-b-transparent border-l-orange-500 border-t-transparent"></div>
                </div>
              </div>
            )}
          </button>
        </div>
      )}

      {/* Library Tabs for Recommended and Library tabs */}
      {(activeTab === 'recommended' || activeTab === 'library') && (
        <div className="border-b border-gray-700">
          <nav className="-mb-px flex space-x-8">
            {allLibraries.map((library: Library) => {
              const libraryCollections =
                collectionsByLibrary.get(library.key) || [];
              const libraryHubs = hubsByLibrary.get(library.key) || [];
              const libraryPreExisting =
                preExistingByLibrary.get(library.key) || [];
              const hasConfigs =
                libraryCollections.length > 0 ||
                libraryHubs.length > 0 ||
                libraryPreExisting.length > 0;

              return (
                <button
                  key={library.key}
                  onClick={() => setActiveLibraryId(library.key)}
                  disabled={!hasConfigs}
                  className={`border-b-2 px-1 py-2 text-sm font-medium ${
                    activeLibraryId === library.key
                      ? 'border-orange-400 text-orange-300'
                      : hasConfigs
                      ? 'border-transparent text-gray-400 hover:border-gray-300 hover:text-gray-300'
                      : 'cursor-not-allowed border-transparent text-gray-600'
                  }`}
                >
                  {library.name}
                  {hasConfigs && (
                    <span className="ml-1 text-sm text-gray-500">
                      (
                      {libraryCollections.length +
                        libraryHubs.length +
                        libraryPreExisting.length}
                      )
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      )}

      {/* Content based on active tab */}
      {librariesError ? (
        <div className="py-8 text-center">
          <p className="text-red-400">
            {intl.formatMessage(messages.failedLoadPlexLibraries)}
          </p>
        </div>
      ) : libraries.length === 0 ? (
        <div className="py-8 text-center">
          <p className="text-gray-400">Loading Plex libraries...</p>
        </div>
      ) : allLibraryIds.size === 0 ? (
        <div className="py-8 text-center">
          <p className="text-gray-400">
            {intl.formatMessage(messages.noCollectionsFound)}
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {activeTab === 'home' ? (
            // Home/Inactive tabs: Show all libraries with relevant configs
            allLibraries.map((library: Library) => {
              const libraryCollections =
                collectionsByLibrary.get(library.key) || [];
              const libraryHubs = hubsByLibrary.get(library.key) || [];
              const libraryPreExisting =
                preExistingByLibrary.get(library.key) || [];

              // Always show library header, even when empty

              return (
                <LibraryCollectionGroup
                  key={library.key}
                  library={library}
                  collections={libraryCollections}
                  hubs={libraryHubs}
                  preExisting={libraryPreExisting}
                  onEditCollection={editCollectionConfig}
                  onEditHub={editHubConfig}
                  onEditPreExisting={editPreExistingConfig}
                  onDelete={deleteCollectionConfig}
                  onHide={handleHideConfig}
                  onPromoteCollection={handlePromoteCollection}
                  onDemoteCollection={handleDemoteCollection}
                  onPromotePreExisting={handlePromotePreExisting}
                  onDemotePreExisting={handleDemotePreExisting}
                  onReorderItems={handleReorderItems}
                  activeTab={activeTab}
                  onBulkEdit={() => setShowBulkEditModal(true)}
                />
              );
            })
          ) : // Recommended/Library tabs: Show only the selected library
          activeLibraryId && allLibraryIds.has(activeLibraryId) ? (
            <LibraryCollectionGroup
              key={activeLibraryId}
              library={
                allLibraries.find(
                  (lib: Library) => lib.key === activeLibraryId
                ) || {
                  key: activeLibraryId,
                  name: 'Unknown Library',
                  type: 'movie',
                }
              }
              collections={collectionsByLibrary.get(activeLibraryId) || []}
              hubs={hubsByLibrary.get(activeLibraryId) || []}
              preExisting={preExistingByLibrary.get(activeLibraryId) || []}
              onEditCollection={editCollectionConfig}
              onEditHub={editHubConfig}
              onEditPreExisting={editPreExistingConfig}
              onDelete={deleteCollectionConfig}
              onHide={handleHideConfig}
              onPromoteCollection={handlePromoteCollection}
              onDemoteCollection={handleDemoteCollection}
              onPromotePreExisting={handlePromotePreExisting}
              onDemotePreExisting={handleDemotePreExisting}
              onReorderItems={handleReorderItems}
              activeTab={activeTab}
              onBulkEdit={() => setShowBulkEditModal(true)}
            />
          ) : (
            <div className="py-8 text-center">
              <p className="text-gray-400">
                {activeTab === 'recommended'
                  ? 'No recommended collections found for this library.'
                  : 'No collections found for this library.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Bottom Sync Button */}
      {(localCollectionConfigs.length > 0 || localHubConfigs.length > 0) && (
        <div className="mt-8 flex items-center justify-end space-x-4">
          <GlobalSyncStatus
            isStarting={syncStarting}
            onSyncStart={(refreshFn) => setRefreshSyncStatus(() => refreshFn)}
            onSyncComplete={revalidateAll}
          />
          <Button
            buttonType="primary"
            onClick={syncCollections}
            disabled={syncing || isFirstTimeUser}
            className={`flex items-center space-x-2 px-6 py-3 ${
              isFirstTimeUser
                ? 'pointer-events-none cursor-not-allowed opacity-30'
                : ''
            }`}
          >
            <ArrowPathIcon
              className={`h-5 w-5 ${syncing ? 'animate-spin' : ''}`}
            />
            <span>{syncing ? 'Syncing...' : 'Sync Collections'}</span>
          </Button>
        </div>
      )}

      {/* Collection/Hub Configuration Form Modal */}
      {showConfigForm && editingConfig && (
        <CollectionConfigForm
          config={editingConfig}
          activeTab={activeTab}
          libraries={libraries}
          onSave={saveCollectionConfig}
          onCancel={() => {
            setShowConfigForm(false);
            setEditingConfig(null);
          }}
          onUnlink={(config) =>
            unlinkCollectionConfig(config, {
              localCollectionConfigs,
              localHubConfigs,
              setLocalCollectionConfigs,
              setLocalHubConfigs,
              revalidateAll,
              addToast,
              saveCollectionConfigs,
            })
          }
          onLink={(config) =>
            linkCollectionConfig(config, {
              localCollectionConfigs,
              localHubConfigs,
              setLocalCollectionConfigs,
              setLocalHubConfigs,
              revalidateAll,
              addToast,
              saveCollectionConfigs,
            })
          }
          allCollectionConfigs={localCollectionConfigs}
          allHubConfigs={localHubConfigs}
        />
      )}

      {/* Hub Configuration Form Modal */}
      {showHubForm && editingHubConfig && (
        <CollectionConfigForm
          config={editingHubConfig}
          activeTab={activeTab}
          onSave={saveHubConfig}
          onCancel={closeHubModal}
          libraries={libraries}
          onUnlink={(config) =>
            unlinkCollectionConfig(config, {
              localCollectionConfigs,
              localHubConfigs,
              setLocalCollectionConfigs,
              setLocalHubConfigs,
              revalidateAll,
              addToast,
              saveCollectionConfigs,
            })
          }
          onLink={(config) =>
            linkCollectionConfig(config, {
              localCollectionConfigs,
              localHubConfigs,
              setLocalCollectionConfigs,
              setLocalHubConfigs,
              revalidateAll,
              addToast,
              saveCollectionConfigs,
            })
          }
          allCollectionConfigs={localCollectionConfigs}
          allHubConfigs={localHubConfigs}
        />
      )}

      {/* Pre-existing Collection Configuration Form Modal */}
      {showPreExistingForm && editingPreExistingConfig && (
        <CollectionConfigForm
          config={editingPreExistingConfig}
          activeTab={activeTab}
          onSave={savePreExistingConfig}
          onCancel={closePreExistingModal}
          libraries={libraries}
          allCollectionConfigs={localCollectionConfigs}
          allHubConfigs={localHubConfigs}
        />
      )}

      {/* Export Picker Modal */}
      {showExportPicker && (
        <CollectionPickerModal
          title="Export Collections"
          actionLabel="Export"
          items={exportPickerItems}
          onConfirm={handleExport}
          onClose={() => setShowExportPicker(false)}
        />
      )}

      {/* Bulk Edit Modal */}
      {showBulkEditModal && (
        <BulkEditModal
          collections={localCollectionConfigs}
          hubs={localHubConfigs}
          preExisting={localPreExistingConfigs}
          onClose={() => setShowBulkEditModal(false)}
          onSave={revalidateAll}
        />
      )}
    </div>
  );
};

export default CollectionSettings;
