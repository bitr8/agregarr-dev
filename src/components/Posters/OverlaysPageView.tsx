import Spinner from '@app/assets/spinner.svg';
import Button from '@app/components/Common/Button';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import { OverlayEditorModal } from '@app/components/OverlayEditor';
import {
  ArrowUpTrayIcon,
  BeakerIcon,
  Cog6ToothIcon,
  ExclamationTriangleIcon,
  PlayIcon,
  PlusIcon,
  Square3Stack3DIcon,
} from '@heroicons/react/24/solid';
import type {
  ApplicationCondition,
  OverlayTemplateData,
  OverlayTemplateType,
} from '@server/entity/OverlayTemplate';
import axios from 'axios';
import { useRouter } from 'next/router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import useSWR, { mutate as globalMutate } from 'swr';
import LibraryConfigView from './LibraryConfigView';
import type { InspectSetResult, OverlaySetSummary } from './OverlaySets/api';
import { fetchSets, inspectFile, SETS_KEY } from './OverlaySets/api';
import ApplySetDialog from './OverlaySets/ApplySetDialog';
import type { ExportMode } from './OverlaySets/ExportSetDialog';
import ExportSetDialog from './OverlaySets/ExportSetDialog';
import ImportSetDialog from './OverlaySets/ImportSetDialog';
import {
  chipLabels,
  setTemplateIds,
  templateSetInfo,
} from './OverlaySets/logic';
import setMessages from './OverlaySets/messages';
import RemoveSetDialog from './OverlaySets/RemoveSetDialog';
import SetBar from './OverlaySets/SetBar';
import OverlayTemplateGrid from './OverlayTemplateGrid';
import PosterSourceSetupModal from './PosterSourceSetupModal';
import TestItemModal from './TestItemModal';

const messages = defineMessages({
  overlaySystemTitle: 'Overlay System',
  overlaySystemDescription:
    'Create overlay templates and apply them to your Plex library posters',
  templatesTab: 'Overlay Templates',
  librariesTab: 'Library Configuration',
  createOverlayTemplate: 'Create Overlay Template',
  overlayImportSuccess: 'Overlay template imported successfully',
  overlayImportError: 'Failed to import overlay template',
  overlayLoadError: 'Failed to load overlay data',
  overlayTemplatesDescription:
    'Design reusable overlay templates for ratings, metadata, and more',
  librariesDescription: 'Configure which overlays are applied to each library',
  overlaySettings: 'Overlay Settings',
  fullOverlaysSync: 'Full Overlays Sync',
  fullOverlaysSyncConfirm: 'Confirm Full Sync?',
  fullOverlaySyncStarted: 'Full overlay sync started',
  overlaySyncQueued:
    'Per-library syncs are running. Full sync will start when they complete.',
  overlaySyncError: 'Failed to start overlay sync',
  testItem: 'Test Specific Media',
  allTags: 'All',
  showActiveOnly: 'Show Active only',
  showAll: 'Show All',
});

interface OverlayTemplate {
  id: number;
  name: string;
  description?: string;
  type: OverlayTemplateType;
  templateData: OverlayTemplateData;
  isDefault: boolean;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

type TabKey = 'templates' | 'libraries';

const OverlaysPageView: React.FC = () => {
  const intl = useIntl();
  const router = useRouter();
  const { addToast } = useToasts();

  // Get active tab from query param, default to 'templates'
  const activeTab = (router.query.tab as TabKey) || 'templates';
  const isLibrariesTab = activeTab === 'libraries';

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSetupModalOpen, setIsSetupModalOpen] = useState(false);
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);
  const [fullSyncConfirmClicked, setFullSyncConfirmClicked] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedSetUuid, setSelectedSetUuid] = useState<string | null>(null);
  const [setImport, setSetImport] = useState<{
    file: File;
    inspect: InspectSetResult;
  } | null>(null);
  const [exportMode, setExportMode] = useState<ExportMode | null>(null);
  const [applyOpen, setApplyOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const expectSetUuidRef = useRef<string | null>(null);
  const [gridSize, setGridSize] = useState<'xs' | 'small' | 'medium' | 'large'>(
    () => {
      // Load from localStorage if available
      if (typeof window !== 'undefined') {
        const saved = localStorage.getItem('overlayGridSize');
        if (
          saved === 'xs' ||
          saved === 'small' ||
          saved === 'medium' ||
          saved === 'large'
        ) {
          return saved;
        }
      }
      return 'medium';
    }
  );
  const [hideInactiveTemplates, setHideInactiveTemplates] = useState<boolean>(
    () => {
      // Load from localStorage if available
      if (typeof window !== 'undefined') {
        return localStorage.getItem('overlayHideInactive') === 'true';
      }
      return false;
    }
  );
  const fullSyncConfirmTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Save grid size to localStorage when it changes
  useEffect(() => {
    localStorage.setItem('overlayGridSize', gridSize);
  }, [gridSize]);

  // Save inactive-template filter to localStorage when it changes
  useEffect(() => {
    localStorage.setItem('overlayHideInactive', String(hideInactiveTemplates));
  }, [hideInactiveTemplates]);

  const handleTabChange = (tab: TabKey) => {
    router.push({ pathname: router.pathname, query: { tab } }, undefined, {
      shallow: true,
    });
  };

  // Poll jobs to check if overlay-application is running
  const { data: jobsData } = useSWR<{ id: string; running: boolean }[]>(
    isLibrariesTab ? '/api/v1/settings/jobs' : null,
    {
      refreshInterval: 3000,
    }
  );

  // Poll for running library overlays
  const { data: runningLibrariesData } = useSWR<{
    runningLibraries: { libraryId: string; libraryName: string }[];
  }>(isLibrariesTab ? '/api/v1/overlay-library-configs/status/all' : null, {
    refreshInterval: 3000,
  });

  const isOverlaySyncRunning =
    jobsData?.find((job) => job.id === 'overlay-application')?.running ?? false;
  const hasRunningLibraries =
    (runningLibrariesData?.runningLibraries.length ?? 0) > 0;

  // Clear confirmation timeout on unmount
  useEffect(() => {
    return () => {
      if (fullSyncConfirmTimeoutRef.current) {
        clearTimeout(fullSyncConfirmTimeoutRef.current);
      }
    };
  }, []);

  // Fetch overlay templates
  const {
    data: templatesData,
    error: templatesError,
    mutate: mutateTemplates,
  } = useSWR<{ templates: OverlayTemplate[] }>('/api/v1/overlay-templates');

  // Fetch overlay settings
  const { data: overlaySettings, mutate: mutateSettings } = useSWR<{
    defaultPosterSource: 'tmdb' | 'plex' | 'local';
    initialSetupComplete: boolean;
    jpegQuality: number;
    posterizarrIntegrationEnabled: boolean;
  }>('/api/v1/overlay-settings');

  // Fetch library configs to determine which templates are active somewhere
  const { data: libraryConfigsData, mutate: mutateLibraryConfigs } = useSWR<{
    configs: {
      libraryId: string;
      enabledOverlays: {
        templateId: number;
        enabled: boolean;
        layerOrder: number;
      }[];
    }[];
  }>('/api/v1/overlay-library-configs');

  const {
    data: setsData,
    error: setsError,
    mutate: mutateSets,
  } = useSWR<OverlaySetSummary[]>(SETS_KEY, fetchSets);
  const sets = useMemo(() => setsData ?? [], [setsData]);
  const setChips = useMemo(() => chipLabels(sets), [sets]);
  const setInfo = useMemo(() => templateSetInfo(sets), [sets]);
  const selectedSet = sets.find((s) => s.uuid === selectedSetUuid) ?? null;

  const templates = useMemo(
    () => templatesData?.templates || [],
    [templatesData?.templates]
  );

  // Template ids enabled in at least one library configuration
  const activeTemplateIds = useMemo(
    () =>
      new Set(
        (libraryConfigsData?.configs ?? []).flatMap((config) =>
          config.enabledOverlays
            .filter((overlay) => overlay.enabled)
            .map((overlay) => overlay.templateId)
        )
      ),
    [libraryConfigsData?.configs]
  );

  // Templates shown in the grid. Only filter once library configs have
  // loaded so a persisted filter doesn't flash an empty grid
  const visibleTemplates = useMemo(() => {
    if (!hideInactiveTemplates || !libraryConfigsData) {
      return templates;
    }
    return templates.filter((template) => activeTemplateIds.has(template.id));
  }, [templates, hideInactiveTemplates, libraryConfigsData, activeTemplateIds]);

  const gridTemplates = useMemo(() => {
    if (!selectedSet) return visibleTemplates;
    const ids = setTemplateIds(selectedSet);
    return visibleTemplates.filter((t) => ids.has(t.id));
  }, [visibleTemplates, selectedSet]);

  useEffect(() => {
    if (selectedSetUuid && setsData && !selectedSet) {
      setSelectedSetUuid(null);
    }
  }, [selectedSetUuid, setsData, selectedSet]);

  // Extract unique tags from visible templates
  const uniqueTags = useMemo(() => {
    const tagsSet = new Set<string>();
    visibleTemplates.forEach((template) => {
      template.tags?.forEach((tag) => tagsSet.add(tag));
    });
    return Array.from(tagsSet).sort();
  }, [visibleTemplates]);

  // Count templates per tag
  const tagCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    uniqueTags.forEach((tag) => {
      counts[tag] = visibleTemplates.filter((t) =>
        t.tags?.includes(tag)
      ).length;
    });
    return counts;
  }, [visibleTemplates, uniqueTags]);

  // Clear tag selection if the active-only filter hides its last template
  useEffect(() => {
    if (selectedTag && !uniqueTags.includes(selectedTag)) {
      setSelectedTag(null);
    }
  }, [selectedTag, uniqueTags]);

  // Show setup modal when navigating to Library Configuration tab if setup not complete
  useEffect(() => {
    if (
      isLibrariesTab &&
      overlaySettings &&
      !overlaySettings.initialSetupComplete
    ) {
      setIsSetupModalOpen(true);
    }
  }, [isLibrariesTab, overlaySettings]);

  const handleSetupComplete = () => {
    setIsSetupModalOpen(false);
    mutateSettings();
  };

  const handleCreateTemplate = () => {
    setIsModalOpen(true);
  };

  const handleImportTemplate = () => {
    expectSetUuidRef.current = null;
    fileInputRef.current?.click();
  };

  const showImportError = (message?: string) =>
    addToast(message || intl.formatMessage(messages.overlayImportError), {
      appearance: 'error',
      autoDismiss: true,
    });

  const handleFileSelect = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    const expectSetUuid = expectSetUuidRef.current ?? undefined;
    expectSetUuidRef.current = null;
    if (event.target) {
      event.target.value = '';
    }
    if (!file || importing) return;

    setImporting(true);
    try {
      if (!file.name.endsWith('.zip')) {
        throw new Error(
          'Invalid file type. Please upload a ZIP file containing an overlay template.'
        );
      }

      const inspected = await inspectFile(file, expectSetUuid);

      if (inspected.kind === 'set') {
        setSetImport({ file, inspect: inspected });
        return;
      }

      if (expectSetUuid) {
        throw new Error(intl.formatMessage(setMessages.notOverlayFile));
      }

      const formData = new FormData();
      formData.append('file', file);

      const response = await fetch('/api/v1/uploads/overlay-template', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Import failed');
      }

      mutateTemplates();
      addToast(intl.formatMessage(messages.overlayImportSuccess), {
        appearance: 'success',
        autoDismiss: true,
      });
    } catch (error) {
      showImportError(error instanceof Error ? error.message : undefined);
    } finally {
      setImporting(false);
    }
  };

  const handleImportNewer = () => {
    expectSetUuidRef.current = selectedSet?.uuid ?? null;
    fileInputRef.current?.click();
  };

  const refreshSetData = () => {
    mutateTemplates();
    mutateSets();
  };

  const exportedSet = () => {
    refreshSetData();
    setTimeout(() => mutateSets(), 1500);
  };

  const refreshLibraryConfigs = (libraryIds: string[]) => {
    mutateLibraryConfigs();
    libraryIds.forEach((id) =>
      globalMutate(`/api/v1/overlay-library-configs/${id}`)
    );
  };

  const handleFineTune = (libraryId: string) => {
    setApplyOpen(false);
    router
      .push(
        {
          pathname: router.pathname,
          query: { tab: 'libraries', configure: libraryId },
        },
        undefined,
        { shallow: true }
      )
      .catch(() => undefined);
  };

  const handleSave = async (data: {
    name: string;
    description?: string;
    type?: string;
    templateData: OverlayTemplateData;
    applicationCondition?: ApplicationCondition;
    tags?: string[];
  }) => {
    const response = await fetch('/api/v1/overlay-templates', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: data.name,
        description: data.description,
        type: data.type || 'generic',
        templateData: data.templateData,
        applicationCondition: data.applicationCondition,
        tags: data.tags,
      }),
    });

    if (!response.ok) {
      throw new Error('Failed to create template');
    }

    mutateTemplates();
    addToast('Template created successfully', {
      appearance: 'success',
      autoDismiss: true,
    });
  };

  const handleFullOverlaysSync = async () => {
    // First click - show confirmation
    if (!fullSyncConfirmClicked) {
      setFullSyncConfirmClicked(true);
      // Reset after 3 seconds
      fullSyncConfirmTimeoutRef.current = setTimeout(() => {
        setFullSyncConfirmClicked(false);
      }, 3000);
      return;
    }

    // Second click - execute sync
    if (fullSyncConfirmTimeoutRef.current) {
      clearTimeout(fullSyncConfirmTimeoutRef.current);
    }
    setFullSyncConfirmClicked(false);

    try {
      // Check if per-library syncs are running
      if (hasRunningLibraries) {
        addToast(intl.formatMessage(messages.overlaySyncQueued), {
          appearance: 'info',
          autoDismiss: true,
        });
      }

      await axios.post('/api/v1/settings/jobs/overlay-application/run');

      // Show different message if queued vs started immediately
      if (!hasRunningLibraries) {
        addToast(intl.formatMessage(messages.fullOverlaySyncStarted), {
          appearance: 'success',
          autoDismiss: true,
        });
      }
    } catch (error) {
      addToast(intl.formatMessage(messages.overlaySyncError), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  const tabs: {
    key: TabKey;
    name: string;
    count?: number;
    description: string;
    icon?: React.ReactNode;
  }[] = [
    {
      key: 'templates',
      name: intl.formatMessage(messages.templatesTab),
      count: templates.length,
      description: intl.formatMessage(messages.overlayTemplatesDescription),
    },
    {
      key: 'libraries',
      name: intl.formatMessage(messages.librariesTab),
      count: undefined,
      description: intl.formatMessage(messages.librariesDescription),
      icon: <Cog6ToothIcon className="h-4 w-4" />,
    },
  ];

  const currentTabData = tabs.find((t) => t.key === activeTab) || tabs[0];

  if (templatesError) {
    return (
      <div className="flex h-96 items-center justify-center">
        <div className="text-red-400">
          {intl.formatMessage(messages.overlayLoadError)}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-2xl font-bold text-white">
          {intl.formatMessage(messages.overlaySystemTitle)}
        </h2>
        <p className="mt-1 text-sm text-stone-400">
          {intl.formatMessage(messages.overlaySystemDescription)}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1 rounded-xl bg-stone-900/20 p-1">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => handleTabChange(tab.key)}
              className={`rounded-lg px-4 py-2.5 text-sm font-medium leading-5 transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:ring-opacity-75 ${
                activeTab === tab.key
                  ? 'border border-orange-500 bg-orange-500 bg-opacity-80 text-white shadow'
                  : 'border border-stone-600 text-stone-100 hover:bg-white/10 hover:text-white'
              }`}
            >
              <span className="flex items-center">
                {tab.icon && <span className="mr-2">{tab.icon}</span>}
                <span>{tab.name}</span>
                {tab.count !== undefined && tab.count > 0 && (
                  <span
                    className={`ml-2 inline-flex items-center justify-center rounded-full px-2 py-1 text-xs font-bold leading-none ${
                      activeTab === tab.key
                        ? 'bg-orange-100 text-orange-800'
                        : 'bg-stone-700 text-stone-200'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>

        {activeTab === 'templates' && (
          <div className="flex flex-wrap items-center gap-2">
            {/* Toggle for hiding templates inactive in every library */}
            <button
              onClick={() => setHideInactiveTemplates(!hideInactiveTemplates)}
              title={
                hideInactiveTemplates
                  ? 'Showing templates active in at least one library'
                  : 'Showing all templates'
              }
              className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                hideInactiveTemplates
                  ? 'border-orange-500 bg-orange-600 text-white hover:bg-orange-700'
                  : 'border-stone-600 bg-stone-800 text-stone-400 hover:bg-stone-700 hover:text-white'
              }`}
            >
              {intl.formatMessage(
                hideInactiveTemplates
                  ? messages.showAll
                  : messages.showActiveOnly
              )}
            </button>
            {/* Grid size control */}
            <div className="flex items-center rounded-md border border-stone-600 bg-stone-800 text-xs font-medium">
              {(['xs', 'small', 'medium', 'large'] as const).map(
                (size, index) => (
                  <button
                    key={size}
                    onClick={() => setGridSize(size)}
                    className={`px-2 py-1.5 transition-colors ${
                      gridSize === size
                        ? 'bg-orange-600 text-white'
                        : 'text-stone-400 hover:bg-stone-700 hover:text-white'
                    } ${index === 0 ? 'rounded-l-md' : ''} ${
                      index === 3 ? 'rounded-r-md' : ''
                    }`}
                    title={`${
                      size.charAt(0).toUpperCase() + size.slice(1)
                    } grid`}
                  >
                    {size === 'xs'
                      ? 'XS'
                      : size === 'small'
                      ? 'S'
                      : size === 'medium'
                      ? 'M'
                      : 'L'}
                  </button>
                )
              )}
            </div>
            <Button
              buttonType="ghost"
              onClick={() => setIsTestModalOpen(true)}
              className="flex items-center space-x-2"
            >
              <BeakerIcon className="h-4 w-4" />
              <span>{intl.formatMessage(messages.testItem)}</span>
            </Button>
            <Button
              buttonType="ghost"
              onClick={handleImportTemplate}
              disabled={importing}
              className="flex items-center space-x-2"
            >
              <ArrowUpTrayIcon className="h-4 w-4" />
              <span>{intl.formatMessage(setMessages.importButton)}</span>
            </Button>
            <Button
              buttonType="ghost"
              onClick={() => setExportMode({ kind: 'new' })}
              className="flex items-center space-x-2"
            >
              <span>{intl.formatMessage(setMessages.exportSetButton)}</span>
            </Button>
            <Button
              buttonType="primary"
              onClick={handleCreateTemplate}
              className="flex items-center space-x-2"
            >
              <PlusIcon className="h-4 w-4" />
              <span>{intl.formatMessage(messages.createOverlayTemplate)}</span>
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".zip"
              onChange={handleFileSelect}
              className="hidden"
            />
          </div>
        )}

        {activeTab === 'libraries' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              buttonType="ghost"
              onClick={() => setIsTestModalOpen(true)}
              className="flex items-center space-x-2"
            >
              <BeakerIcon className="h-4 w-4" />
              <span>{intl.formatMessage(messages.testItem)}</span>
            </Button>
            <Button
              buttonType="ghost"
              onClick={() => setIsSetupModalOpen(true)}
              className="flex items-center space-x-2"
            >
              <Cog6ToothIcon className="h-5 w-5" />
              <span>{intl.formatMessage(messages.overlaySettings)}</span>
            </Button>
            <Button
              buttonType={fullSyncConfirmClicked ? 'warning' : 'primary'}
              onClick={handleFullOverlaysSync}
              disabled={isOverlaySyncRunning}
              className="flex items-center space-x-2"
            >
              {isOverlaySyncRunning ? (
                <Spinner className="h-4 w-4" />
              ) : fullSyncConfirmClicked ? (
                <ExclamationTriangleIcon className="h-4 w-4" />
              ) : (
                <PlayIcon className="h-4 w-4" />
              )}
              <span>
                {fullSyncConfirmClicked
                  ? intl.formatMessage(messages.fullOverlaysSyncConfirm)
                  : intl.formatMessage(messages.fullOverlaysSync)}
              </span>
            </Button>
          </div>
        )}
      </div>

      {/* Tab description */}
      <div className="mt-2 text-sm text-stone-400">
        {currentTabData.description}
      </div>

      {/* Tab content */}
      {activeTab === 'templates' && (
        <>
          {setsError && (
            <div className="mb-3 text-sm text-red-400">
              {intl.formatMessage(setMessages.setsLoadFailed)}
            </div>
          )}
          {/* Set and tag filter chips */}
          {(uniqueTags.length > 0 || sets.length > 0) && (
            <div className="mb-4 flex flex-wrap gap-2">
              <button
                onClick={() => {
                  setSelectedTag(null);
                  setSelectedSetUuid(null);
                }}
                className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${
                  selectedTag === null && selectedSetUuid === null
                    ? 'bg-orange-600 text-white'
                    : 'bg-stone-700 text-stone-300 hover:bg-stone-600 hover:text-white'
                }`}
              >
                {intl.formatMessage(messages.allTags)} (
                {visibleTemplates.length})
              </button>
              {setChips.map((chip) => (
                <button
                  key={chip.uuid}
                  onClick={() => {
                    setSelectedTag(null);
                    setSelectedSetUuid(chip.uuid);
                  }}
                  className={`flex items-center gap-1 rounded-full px-3 py-1 text-sm font-medium transition-colors ${
                    selectedSetUuid === chip.uuid
                      ? 'bg-orange-600 text-white'
                      : 'bg-stone-700 text-stone-300 hover:bg-stone-600 hover:text-white'
                  }`}
                >
                  <Square3Stack3DIcon className="h-4 w-4" />
                  {chip.label}
                </button>
              ))}
              {uniqueTags.map((tag) => (
                <button
                  key={tag}
                  onClick={() => {
                    setSelectedSetUuid(null);
                    setSelectedTag(tag);
                  }}
                  className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${
                    selectedTag === tag
                      ? 'bg-orange-600 text-white'
                      : 'bg-stone-700 text-stone-300 hover:bg-stone-600 hover:text-white'
                  }`}
                >
                  {tag} ({tagCounts[tag]})
                </button>
              ))}
            </div>
          )}
          {selectedSet && (
            <SetBar
              set={selectedSet}
              onApply={() => setApplyOpen(true)}
              onExport={() =>
                setExportMode({ kind: 'set', set: selectedSet, asNew: false })
              }
              onExportAsNew={() =>
                setExportMode({ kind: 'set', set: selectedSet, asNew: true })
              }
              onImportNewer={handleImportNewer}
              importDisabled={importing}
              onRemove={() => setRemoveOpen(true)}
            />
          )}
          {!templatesData ? (
            <div className="flex h-96 items-center justify-center">
              <LoadingSpinner />
            </div>
          ) : (
            <OverlayTemplateGrid
              templates={gridTemplates}
              setInfo={setInfo}
              onTemplateUpdate={refreshSetData}
              selectedTag={selectedTag}
              gridSize={gridSize}
            />
          )}
        </>
      )}

      {activeTab === 'libraries' && <LibraryConfigView />}

      <OverlayEditorModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        mode="create"
        onSave={handleSave}
      />

      <PosterSourceSetupModal
        isOpen={isSetupModalOpen}
        onClose={() => setIsSetupModalOpen(false)}
        onComplete={handleSetupComplete}
        isInitialSetup={!overlaySettings?.initialSetupComplete}
        currentPosterSource={overlaySettings?.defaultPosterSource}
        currentJpegQuality={overlaySettings?.jpegQuality}
        currentPosterizarrIntegrationEnabled={
          overlaySettings?.posterizarrIntegrationEnabled
        }
      />

      {setImport && (
        <ImportSetDialog
          key={setImport.inspect.manifestHash}
          file={setImport.file}
          inspect={setImport.inspect}
          onClose={() => setSetImport(null)}
          onChanged={refreshSetData}
        />
      )}

      {exportMode && (
        <ExportSetDialog
          mode={exportMode}
          templates={templates}
          sets={sets}
          onClose={() => setExportMode(null)}
          onExported={exportedSet}
        />
      )}

      {applyOpen && selectedSet && (
        <ApplySetDialog
          set={selectedSet}
          onClose={() => setApplyOpen(false)}
          onFineTune={handleFineTune}
          onApplied={(libraryId) => refreshLibraryConfigs([libraryId])}
        />
      )}

      {removeOpen && selectedSet && (
        <RemoveSetDialog
          set={selectedSet}
          onClose={() => setRemoveOpen(false)}
          onRemoved={(response, request) => {
            const uninstalled = request.mode === 'uninstall';
            setRemoveOpen(false);
            if (uninstalled) setSelectedSetUuid(null);
            refreshSetData();
            refreshLibraryConfigs(
              uninstalled
                ? [
                    ...(libraryConfigsData?.configs ?? []).map(
                      (c) => c.libraryId
                    ),
                    ...response.removedFrom.map((r) => r.libraryId),
                  ]
                : [
                    ...request.libraryIds,
                    ...response.removedFrom.map((r) => r.libraryId),
                  ]
            );
          }}
        />
      )}

      <TestItemModal
        isOpen={isTestModalOpen}
        onClose={() => setIsTestModalOpen(false)}
      />
    </div>
  );
};

export default OverlaysPageView;
