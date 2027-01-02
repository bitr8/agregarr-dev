import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import Modal from '@app/components/Common/Modal';
import { AVAILABLE_VARIABLES } from '@app/components/OverlayEditor/types';
import { TMDB_LANGUAGES } from '@app/utils/tmdbConstants';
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
  ArrowPathIcon,
  Bars3Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeSlashIcon,
} from '@heroicons/react/24/outline';
import type {
  ApplicationCondition,
  OverlayTemplateType,
} from '@server/entity/OverlayTemplate';
import {
  layerDrawsOn,
  type LayerOverride,
} from '@server/lib/overlays/layerOverrides';
import {
  ALL_OVERLAY_ARTWORK_TARGETS,
  getDefaultOverlaySyncTargets,
  getOverlayTargets,
  isOverlayCompatibleWithLibrary,
  normalizeOverlaySyncTargets,
  type OverlayArtworkTarget,
} from '@server/lib/overlays/overlayTargets';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import useSWR, { mutate } from 'swr';
import LayerOverridesSection, {
  toLayerOverrides,
  toOverrideRows,
  type OverrideRow,
} from './LayerOverridesSection';

// Operator display labels
const OPERATOR_LABELS: Record<string, string> = {
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  in: 'in',
  contains: 'contains',
  notContains: '!contains',
};

// Get field label from AVAILABLE_VARIABLES
const getFieldLabel = (field: string): string => {
  const allVars = Object.values(AVAILABLE_VARIABLES).flat();
  return allVars.find((v) => v.field === field)?.label || field;
};

// Format flat condition for display
const formatCondition = (
  condition: ApplicationCondition | undefined
): string | null => {
  if (!condition || !condition.sections || condition.sections.length === 0) {
    return null;
  }

  const formattedSections = condition.sections.map((section) => {
    const formattedRules = section.rules.map((rule) => {
      const fieldLabel = getFieldLabel(rule.field);
      const op = OPERATOR_LABELS[rule.operator] || rule.operator;
      return `${fieldLabel} ${op} ${rule.value}`;
    });

    // Join rules within section with their operators
    let sectionText = formattedRules[0];
    for (let i = 1; i < formattedRules.length; i++) {
      const operator = section.rules[i].ruleOperator?.toUpperCase() || 'AND';
      sectionText += ` ${operator} ${formattedRules[i]}`;
    }

    return `(${sectionText})`;
  });

  // Join sections with their operators
  let result = formattedSections[0];
  for (let i = 1; i < formattedSections.length; i++) {
    const operator =
      condition.sections[i].sectionOperator?.toUpperCase() || 'OR';
    result += ` ${operator} ${formattedSections[i]}`;
  }

  return result;
};

// Component to render condition with styled AND/OR operators
// Rule operators (within parentheses) = ORANGE (all same), Section operators (between parentheses) = BLUE (different)
const ConditionDisplay: React.FC<{ condition: string }> = ({ condition }) => {
  // Split by sections (groups in parentheses) and section operators
  const sectionRegex = /(\([^)]+\))|(\s(?:AND|OR)\s)/g;
  const parts: string[] = [];
  let lastIndex = 0;
  let match;

  while ((match = sectionRegex.exec(condition)) !== null) {
    if (match.index > lastIndex) {
      parts.push(condition.substring(lastIndex, match.index));
    }
    parts.push(match[0]);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < condition.length) {
    parts.push(condition.substring(lastIndex));
  }

  return (
    <>
      {parts.map((part, index) => {
        // Section operators (between sections) - ORANGE
        if (part.match(/^\s(?:AND|OR)\s$/)) {
          const isAfterSection = index > 0 && parts[index - 1]?.endsWith(')');
          if (isAfterSection) {
            return (
              <span key={index} className="font-semibold text-orange-500">
                {part}
              </span>
            );
          }
        }
        // Rule operators (within sections) - BLUE (all same color)
        if (part.match(/^\s(?:AND|OR)\s$/)) {
          return (
            <span key={index} className="font-semibold text-blue-500">
              {part}
            </span>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
};

const messages = defineMessages({
  configureOverlays: 'Configure Overlays',
  libraryType: 'Library type',
  movieLibrary: 'Movies',
  showLibrary: 'TV shows',
  detectedFromPlex: 'Detected from Plex',
  syncScope: 'Sync scope',
  syncScopeDescription:
    'Choose which artwork each overlay job processes for this library. Posterizarr callbacks use the Quick sync targets. A selected target also needs an enabled overlay template for that artwork.',
  missingSyncTemplates:
    'No enabled template for: {targets}. These jobs will skip that artwork.',
  missingSyncTemplateTarget: '{target} ({jobs})',
  quickSyncCallbacks: 'Quick sync / Posterizarr callbacks',
  fullSync: 'Full sync',
  quickSync: 'Quick sync',
  artwork: 'Artwork',
  moviePosters: 'Movie posters',
  showPosters: 'Show posters',
  seasonPosters: 'Season posters',
  episodeCards: 'Episode cards',
  mainTarget: 'Main',
  seasonTarget: 'Season',
  episodeTarget: 'Episode',
  save: 'Save Configuration',
  cancel: 'Cancel',
  saveFailed: 'Failed to save configuration',
  alwaysApply: 'Always apply',
  preview: 'Preview',
  cyclePoster: 'Cycle Poster',
  selectOverlaysPreview: 'Select overlays to see preview',
  dragToReorder:
    'Drag to reorder • Top overlays render on top of bottom overlays',
  tmdbPosterLanguage: 'TMDB Poster Language:',
  useGlobalSetting: 'Use global setting',
  languageDescription: 'Language for fetching poster metadata from TMDB',
});

interface Template {
  id: number;
  name: string;
  description?: string;
  type: OverlayTemplateType;
  isDefault: boolean;
  applicationCondition?: ApplicationCondition;
  tags?: string[];
}

interface EnabledOverlay {
  templateId: number;
  enabled: boolean;
  layerOrder: number;
  config?: {
    daysThreshold?: number;
    timeWindowDays?: number;
    minimumRating?: number;
  };
}

interface LibraryConfig {
  id?: number;
  libraryId: string;
  libraryName: string;
  mediaType: 'movie' | 'show';
  enabledOverlays: EnabledOverlay[];
  layerOverrides?: LayerOverride[];
  fullSyncTargets?: OverlayArtworkTarget[];
  quickSyncTargets?: OverlayArtworkTarget[];
  tmdbLanguage?: string;
  enableEpisodeScanning?: boolean;
  qualityMonitoredSeasonsOnly?: boolean;
  enableMaintainerrSeasonOverlays?: boolean;
  requireAllSeasonsLeaving?: boolean;
  useLatestSeasonDate?: boolean;
  maintainerrConfigured?: boolean;
}

interface LibraryDetailConfigViewProps {
  isOpen: boolean;
  onClose: () => void;
  libraryId: string;
  libraryName: string;
  libraryType: 'movie' | 'show';
}

interface SortableTemplateItemProps {
  template: Template;
  enabled: boolean;
  isHidden: boolean;
  forced: boolean;
  onToggle: () => void;
  onTogglePreview: () => void;
}

const SortableTemplateItem: React.FC<SortableTemplateItemProps> = ({
  template,
  enabled,
  isHidden,
  forced,
  onToggle,
  onTogglePreview,
}) => {
  const intl = useIntl();
  const [isExpanded, setIsExpanded] = useState(false);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: template.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const conditionText = formatCondition(template.applicationCondition);
  const artworkTargets = getOverlayTargets(template.tags);
  const getArtworkTargetLabel = (target: OverlayArtworkTarget): string =>
    intl.formatMessage(
      target === 'main'
        ? messages.mainTarget
        : target === 'season'
        ? messages.seasonTarget
        : messages.episodeTarget
    );

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex items-center space-x-2 rounded-md p-2 transition-colors ${
        enabled ? 'bg-orange-500 bg-opacity-20' : 'hover:bg-stone-700'
      } ${forced ? 'opacity-75' : ''} ${isDragging ? 'z-50 opacity-50' : ''}`}
    >
      {/* Drag Handle */}
      <div
        {...attributes}
        {...listeners}
        className="flex-shrink-0 cursor-grab touch-none active:cursor-grabbing"
      >
        <Bars3Icon className="h-5 w-5 text-stone-500" />
      </div>

      {/* Checkbox */}
      <label
        className="flex flex-shrink-0 cursor-pointer items-center"
        aria-label={template.name}
      >
        <input
          type="checkbox"
          checked={forced || enabled}
          onChange={() => !forced && onToggle()}
          disabled={forced}
          className="h-4 w-4 rounded border-stone-600 text-orange-500 focus:ring-orange-500 disabled:opacity-50"
        />
      </label>

      {/* Template Info */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex-shrink-0"
          >
            {isExpanded ? (
              <ChevronDownIcon className="h-3 w-3 text-stone-400" />
            ) : (
              <ChevronRightIcon className="h-3 w-3 text-stone-400" />
            )}
          </button>
          <div className="text-sm font-medium text-white">{template.name}</div>
          {artworkTargets.map((target) => (
            <span
              key={target}
              className="rounded bg-stone-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-stone-400"
            >
              {getArtworkTargetLabel(target)}
            </span>
          ))}
        </div>
        {/* Expandable details */}
        {isExpanded && (
          <div className="ml-4 space-y-0.5">
            {template.description && (
              <div className="text-xs text-stone-400">
                {template.description}
              </div>
            )}
            {conditionText ? (
              <div className="inline-block rounded bg-stone-800 px-2 py-0.5 text-xs font-medium text-blue-400">
                <ConditionDisplay condition={conditionText} />
              </div>
            ) : (
              <div className="inline-block rounded bg-stone-800 px-2 py-0.5 text-xs font-medium text-stone-500">
                {intl.formatMessage(messages.alwaysApply)}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Preview Toggle */}
      {(enabled || forced) && (
        <button
          onClick={onTogglePreview}
          className={`flex-shrink-0 rounded p-1 transition-colors ${
            isHidden
              ? 'text-stone-500 hover:text-stone-300'
              : 'text-stone-300 hover:text-white'
          }`}
          title={isHidden ? 'Show in preview' : 'Hide from preview'}
        >
          {isHidden ? (
            <EyeSlashIcon className="h-4 w-4" />
          ) : (
            <EyeIcon className="h-4 w-4" />
          )}
        </button>
      )}
    </div>
  );
};

const LibraryDetailConfigView: React.FC<LibraryDetailConfigViewProps> = ({
  isOpen,
  onClose,
  libraryId,
  libraryName,
  libraryType,
}) => {
  const intl = useIntl();
  // libraryType comes from the live Plex libraries response. Keep it as the
  // source of truth instead of allowing an older saved config to drift.
  const detectedLibraryType = libraryType;
  const availableSyncTargets = normalizeOverlaySyncTargets(
    ALL_OVERLAY_ARTWORK_TARGETS,
    detectedLibraryType
  );
  const [saving, setSaving] = useState(false);
  const [enabledOverlays, setEnabledOverlays] = useState<EnabledOverlay[]>([]);
  const [fullSyncTargets, setFullSyncTargets] = useState<
    OverlayArtworkTarget[]
  >(() => getDefaultOverlaySyncTargets());
  const [quickSyncTargets, setQuickSyncTargets] = useState<
    OverlayArtworkTarget[]
  >(() => getDefaultOverlaySyncTargets());
  const [tmdbLanguage, setTmdbLanguage] = useState<string | undefined>(
    undefined
  );
  const [enableEpisodeScanning, setEnableEpisodeScanning] = useState(false);
  const [qualityMonitoredSeasonsOnly, setQualityMonitoredSeasonsOnly] =
    useState(false);
  const [enableMaintainerrSeasonOverlays, setEnableMaintainerrSeasonOverlays] =
    useState(false);
  const [requireAllSeasonsLeaving, setRequireAllSeasonsLeaving] =
    useState(false);
  const [useLatestSeasonDate, setUseLatestSeasonDate] = useState(true);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewDebounceRef = useRef<NodeJS.Timeout | null>(null);
  const previewAbortControllerRef = useRef<AbortController | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [hiddenFromPreview, setHiddenFromPreview] = useState<Set<number>>(
    new Set()
  );

  // Drag and drop sensors
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleCyclePoster = () => {
    setRefreshTrigger((prev) => prev + 1);
  };

  const togglePreviewVisibility = (templateId: number) => {
    setHiddenFromPreview((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(templateId)) {
        newSet.delete(templateId);
      } else {
        newSet.add(templateId);
      }
      return newSet;
    });
  };

  // Fetch templates
  const { data: templatesData } = useSWR<{ templates: Template[] }>(
    isOpen ? '/api/v1/overlay-templates' : null
  );

  // Fetch library config
  const { data: configData } = useSWR<LibraryConfig>(
    isOpen ? `/api/v1/overlay-library-configs/${libraryId}` : null
  );

  // Row keys must survive a render, or the layer field loses focus
  const savedRows = useMemo(
    () => toOverrideRows(configData?.layerOverrides),
    [configData?.layerOverrides]
  );
  const [editedRows, setEditedRows] = useState<OverrideRow[]>();
  const overrideRows = editedRows ?? savedRows;
  const layerOverrides = toLayerOverrides(overrideRows);
  // Main only, and a string: every redraw picks another random poster
  const previewOverrides = JSON.stringify(
    layerOverrides.flatMap(({ templateId, targets: { main } }) =>
      main ? [{ templateId, targets: { main } }] : []
    )
  );

  const { data: overlaySettings } = useSWR<{
    defaultPosterSource: 'tmdb' | 'plex' | 'local';
  }>(isOpen ? '/api/v1/overlay-settings' : null);

  // Initialize enabled overlays and language from config
  useEffect(() => {
    if (configData?.enabledOverlays) {
      setEnabledOverlays(configData.enabledOverlays);
    }
    setEditedRows(undefined);
    setFullSyncTargets(
      normalizeOverlaySyncTargets(
        configData?.fullSyncTargets,
        detectedLibraryType
      )
    );
    setQuickSyncTargets(
      normalizeOverlaySyncTargets(
        configData?.quickSyncTargets,
        detectedLibraryType
      )
    );
    if (configData?.enableEpisodeScanning !== undefined) {
      setEnableEpisodeScanning(configData.enableEpisodeScanning);
    }
    if (configData?.qualityMonitoredSeasonsOnly !== undefined) {
      setQualityMonitoredSeasonsOnly(configData.qualityMonitoredSeasonsOnly);
    }
    if (configData?.enableMaintainerrSeasonOverlays !== undefined) {
      setEnableMaintainerrSeasonOverlays(
        configData.enableMaintainerrSeasonOverlays
      );
    }
    if (configData?.requireAllSeasonsLeaving !== undefined) {
      setRequireAllSeasonsLeaving(configData.requireAllSeasonsLeaving);
    }
    if (configData?.useLatestSeasonDate !== undefined) {
      setUseLatestSeasonDate(configData.useLatestSeasonDate);
    }
    if (configData?.tmdbLanguage !== undefined) {
      setTmdbLanguage(configData.tmdbLanguage);
    }
  }, [configData, detectedLibraryType]);

  // Fetch combined preview when enabled overlays change
  const fetchPreview = useCallback(async () => {
    const enabledIds = enabledOverlays
      .filter((o) => o.enabled && !hiddenFromPreview.has(o.templateId))
      .sort((a, b) => a.layerOrder - b.layerOrder)
      .map((o) => o.templateId);

    if (enabledIds.length === 0) {
      setPreviewUrl(null);
      return;
    }

    // Cancel any in-flight preview request
    if (previewAbortControllerRef.current) {
      previewAbortControllerRef.current.abort();
    }

    // Create new abort controller for this request
    const abortController = new AbortController();
    previewAbortControllerRef.current = abortController;

    setPreviewLoading(true);
    try {
      const response = await fetch(
        '/api/v1/overlay-templates/combined-preview',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            templateIds: enabledIds,
            contextId: 'modal-config', // Scope deduplication to this modal
            target: 'main',
            layerOverrides: JSON.parse(previewOverrides),
          }),
          signal: abortController.signal,
        }
      );

      if (response.ok) {
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        setPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
      }
    } catch (error) {
      // Ignore abort errors and other preview errors
      if (error instanceof Error && error.name !== 'AbortError') {
        // Log non-abort errors if needed
      }
    } finally {
      // Only clear loading if this is still the active request
      if (previewAbortControllerRef.current === abortController) {
        setPreviewLoading(false);
        previewAbortControllerRef.current = null;
      }
    }
  }, [enabledOverlays, hiddenFromPreview, previewOverrides]);

  // Debounce preview fetching
  useEffect(() => {
    if (!isOpen) {
      // Cancel any in-flight request when modal closes
      if (previewAbortControllerRef.current) {
        previewAbortControllerRef.current.abort();
        previewAbortControllerRef.current = null;
      }
      return;
    }

    if (previewDebounceRef.current) {
      clearTimeout(previewDebounceRef.current);
    }

    previewDebounceRef.current = setTimeout(() => {
      fetchPreview();
    }, 300);

    return () => {
      if (previewDebounceRef.current) {
        clearTimeout(previewDebounceRef.current);
      }
    };
  }, [
    enabledOverlays,
    isOpen,
    fetchPreview,
    refreshTrigger,
    hiddenFromPreview,
  ]);

  // Cleanup preview URL on unmount
  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const templates = (templatesData?.templates || []).filter((template) =>
    isOverlayCompatibleWithLibrary(template.tags, detectedLibraryType)
  );

  // Sort templates by layer order from enabledOverlays (descending - higher layers at top)
  const sortedTemplates = [...templates].sort((a, b) => {
    const aOverlay = enabledOverlays.find((o) => o.templateId === a.id);
    const bOverlay = enabledOverlays.find((o) => o.templateId === b.id);
    const aOrder = aOverlay?.layerOrder ?? -1;
    const bOrder = bOverlay?.layerOrder ?? -1;
    return bOrder - aOrder; // Reversed: higher layer order = top of list
  });

  const isEnabled = (templateId: number) => {
    return enabledOverlays.some(
      (o) => o.templateId === templateId && o.enabled
    );
  };

  const getSyncTargetLabel = (target: OverlayArtworkTarget): string =>
    target === 'main'
      ? intl.formatMessage(
          detectedLibraryType === 'movie'
            ? messages.moviePosters
            : messages.showPosters
        )
      : intl.formatMessage(
          target === 'season' ? messages.seasonPosters : messages.episodeCards
        );

  const hasLayerFor = (target: OverlayArtworkTarget) =>
    sortedTemplates.some(
      ({ id, tags = [] }) =>
        isEnabled(id) &&
        layerDrawsOn({ id, getTags: () => tags }, target, layerOverrides)
    );
  const missingTemplateWarnings = availableSyncTargets
    .filter((target) => !hasLayerFor(target))
    .flatMap((target) => {
      const jobs = [
        ...(fullSyncTargets.includes(target)
          ? [intl.formatMessage(messages.fullSync)]
          : []),
        ...(quickSyncTargets.includes(target)
          ? [intl.formatMessage(messages.quickSyncCallbacks)]
          : []),
      ];
      return jobs.length > 0
        ? [
            intl.formatMessage(messages.missingSyncTemplateTarget, {
              target: getSyncTargetLabel(target),
              jobs: jobs.join(', '),
            }),
          ]
        : [];
    });

  const handleToggle = (templateId: number) => {
    setEnabledOverlays((prev) => {
      const existing = prev.find((o) => o.templateId === templateId);

      if (existing) {
        // Toggle enabled
        return prev.map((o) =>
          o.templateId === templateId ? { ...o, enabled: !o.enabled } : o
        );
      } else {
        // Add new
        const maxLayerOrder = Math.max(...prev.map((o) => o.layerOrder), 0);
        return [
          ...prev,
          {
            templateId,
            enabled: true,
            layerOrder: maxLayerOrder + 1,
          },
        ];
      }
    });
  };

  const toggleSyncTarget = (
    mode: 'full' | 'quick',
    target: OverlayArtworkTarget
  ) => {
    const update = (current: OverlayArtworkTarget[]) =>
      current.includes(target)
        ? current.filter((candidate) => candidate !== target)
        : [...current, target];

    if (mode === 'full') {
      setFullSyncTargets(update);
    } else {
      setQuickSyncTargets(update);
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;

    if (!over || active.id === over.id) {
      return;
    }

    const oldIndex = sortedTemplates.findIndex((t) => t.id === active.id);
    const newIndex = sortedTemplates.findIndex((t) => t.id === over.id);

    // Reorder the templates
    const reordered = arrayMove(sortedTemplates, oldIndex, newIndex);

    // Update layer orders based on new positions (reversed - top of list = highest layer)
    setEnabledOverlays((prev) => {
      // Copies: these objects belong to the loaded config
      const updated = prev.map((overlay) => ({ ...overlay }));
      const totalTemplates = reordered.length;
      reordered.forEach((template, index) => {
        const layerOrder = totalTemplates - index - 1; // Reverse: index 0 = highest layer
        const existing = updated.find((o) => o.templateId === template.id);
        if (existing) {
          existing.layerOrder = layerOrder;
        } else {
          updated.push({
            templateId: template.id,
            enabled: false,
            layerOrder,
          });
        }
      });
      return updated;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const response = await fetch(
        `/api/v1/overlay-library-configs/${libraryId}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            libraryName,
            mediaType: detectedLibraryType,
            enabledOverlays,
            // Unedited overrides stay out, so a save can't replace newer ones
            layerOverrides: editedRows && layerOverrides,
            fullSyncTargets,
            quickSyncTargets,
            tmdbLanguage: tmdbLanguage || undefined,
            enableEpisodeScanning,
            qualityMonitoredSeasonsOnly,
            enableMaintainerrSeasonOverlays,
            requireAllSeasonsLeaving,
            useLatestSeasonDate,
          }),
        }
      );

      if (response.ok) {
        await mutate(`/api/v1/overlay-library-configs/${libraryId}`);
        await mutate('/api/v1/overlay-library-configs');
        onClose();
      } else {
        alert(intl.formatMessage(messages.saveFailed));
      }
    } catch (error) {
      alert(intl.formatMessage(messages.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  // Derived so the dropdown can never drift from the two stored booleans.
  const showPosterCountdown = !requireAllSeasonsLeaving
    ? 'any'
    : useLatestSeasonDate
    ? 'all-latest'
    : 'all-earliest';

  const handleShowPosterCountdownChange = (value: string) => {
    setRequireAllSeasonsLeaving(value !== 'any');
    if (value !== 'any') {
      setUseLatestSeasonDate(value === 'all-latest');
    }
  };

  return (
    <Modal
      title={`${intl.formatMessage(
        messages.configureOverlays
      )} - ${libraryName}`}
      onCancel={onClose}
      onOk={handleSave}
      okText={intl.formatMessage(messages.save)}
      okDisabled={saving}
      cancelText={intl.formatMessage(messages.cancel)}
      backgroundClickable={false}
      customMaxWidth="sm:max-w-4xl"
    >
      {!templatesData || !configData ? (
        <div className="flex h-[600px] items-center justify-center">
          <LoadingSpinner />
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-8 lg:h-[600px] lg:flex-row">
            {/* Large Preview Panel - Main Focus */}
            <div className="flex flex-shrink-0 flex-col items-center lg:items-stretch">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">
                  {intl.formatMessage(messages.preview)}
                </h3>
                {previewUrl && !previewLoading && (
                  <button
                    onClick={handleCyclePoster}
                    className="flex items-center gap-1.5 rounded-md bg-stone-700 px-2.5 py-1.5 text-xs text-stone-300 transition-colors hover:bg-stone-600"
                    title="Cycle poster"
                  >
                    <ArrowPathIcon className="h-3.5 w-3.5" />
                    {intl.formatMessage(messages.cyclePoster)}
                  </button>
                )}
              </div>
              <div className="relative aspect-[2/3] w-full max-w-[360px] overflow-hidden rounded-lg bg-stone-900 lg:h-[540px] lg:w-[360px]">
                {previewLoading && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-black bg-opacity-50">
                    <LoadingSpinner />
                  </div>
                )}
                {previewUrl ? (
                  <img
                    src={previewUrl}
                    alt="Combined overlay preview"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-center text-sm text-stone-500">
                    <span>
                      {intl.formatMessage(messages.selectOverlaysPreview)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Overlay Selection - Drag & Drop Scrollable List */}
            <div className="min-w-0 flex-1 pr-2 lg:overflow-y-auto">
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-stone-300">
                    {intl.formatMessage(messages.libraryType)}
                  </div>
                  <div className="text-[11px] text-stone-500">
                    {intl.formatMessage(messages.detectedFromPlex)}
                  </div>
                </div>
                <span className="rounded-full bg-stone-700 px-2.5 py-1 text-xs font-medium text-stone-200">
                  {intl.formatMessage(
                    detectedLibraryType === 'show'
                      ? messages.showLibrary
                      : messages.movieLibrary
                  )}
                </span>
              </div>
              <div className="mb-3 text-xs text-stone-400">
                {intl.formatMessage(messages.dragToReorder)}
              </div>
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEnd}
              >
                <SortableContext
                  items={sortedTemplates.map((t) => t.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <div className="space-y-2">
                    {sortedTemplates.map((template) => {
                      const forced = template.name.startsWith('Coming Soon:');
                      return (
                        <SortableTemplateItem
                          key={template.id}
                          template={template}
                          enabled={isEnabled(template.id)}
                          isHidden={hiddenFromPreview.has(template.id)}
                          forced={forced}
                          onToggle={() => handleToggle(template.id)}
                          onTogglePreview={() =>
                            togglePreviewVisibility(template.id)
                          }
                        />
                      );
                    })}
                  </div>
                </SortableContext>
              </DndContext>
            </div>
          </div>

          <div className="mt-4 border-t border-stone-700 pt-4">
            <h3 className="text-sm font-semibold text-white">
              {intl.formatMessage(messages.syncScope)}
            </h3>
            <p className="mt-1 text-xs text-stone-400">
              {intl.formatMessage(messages.syncScopeDescription)}
            </p>
            <div className="mt-3 overflow-hidden rounded-md border border-stone-700">
              <div className="grid grid-cols-[minmax(0,1fr)_100px_100px] bg-stone-800 px-3 py-2 text-xs font-medium text-stone-300">
                <span>{intl.formatMessage(messages.artwork)}</span>
                <span className="text-center">
                  {intl.formatMessage(messages.fullSync)}
                </span>
                <span className="text-center">
                  {intl.formatMessage(messages.quickSync)}
                </span>
              </div>
              {availableSyncTargets.map((target) => {
                const label = getSyncTargetLabel(target);

                return (
                  <div
                    key={target}
                    className="grid grid-cols-[minmax(0,1fr)_100px_100px] items-center border-t border-stone-700 px-3 py-2 text-sm text-stone-200"
                  >
                    <span>{label}</span>
                    <label
                      className="flex cursor-pointer justify-center"
                      aria-label={`${label} ${intl.formatMessage(
                        messages.fullSync
                      )}`}
                    >
                      <input
                        type="checkbox"
                        checked={fullSyncTargets.includes(target)}
                        onChange={() => toggleSyncTarget('full', target)}
                        className="h-4 w-4 rounded border-stone-600 text-orange-500 focus:ring-orange-500"
                      />
                    </label>
                    <label
                      className="flex cursor-pointer justify-center"
                      aria-label={`${label} ${intl.formatMessage(
                        messages.quickSync
                      )}`}
                    >
                      <input
                        type="checkbox"
                        checked={quickSyncTargets.includes(target)}
                        onChange={() => toggleSyncTarget('quick', target)}
                        className="h-4 w-4 rounded border-stone-600 text-orange-500 focus:ring-orange-500"
                      />
                    </label>
                  </div>
                );
              })}
            </div>
            {missingTemplateWarnings.length > 0 && (
              <div className="mt-3 rounded-md border border-amber-700 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
                {intl.formatMessage(messages.missingSyncTemplates, {
                  targets: missingTemplateWarnings.join('; '),
                })}
              </div>
            )}
          </div>

          {availableSyncTargets.length > 1 && (
            <LayerOverridesSection
              layers={sortedTemplates}
              isEnabled={isEnabled}
              targets={availableSyncTargets}
              getScope={(target) =>
                fullSyncTargets.includes(target) ||
                quickSyncTargets.includes(target)
                  ? 'in'
                  : // The season countdown toggle draws on seasons outside the scope
                  target === 'season' && enableMaintainerrSeasonOverlays
                  ? 'countdownOnly'
                  : 'out'
              }
              rows={overrideRows}
              onChange={setEditedRows}
            />
          )}

          {/* Episode Scanning Toggle - Only for show libraries */}
          {detectedLibraryType === 'show' && (
            <div className="mt-4 border-t border-stone-700 pt-4">
              <div className="flex items-center gap-3">
                <label
                  className="relative inline-flex cursor-pointer items-center"
                  aria-label="Use episode files for quality badges"
                >
                  <input
                    type="checkbox"
                    checked={enableEpisodeScanning}
                    onChange={(e) => setEnableEpisodeScanning(e.target.checked)}
                    className="peer sr-only"
                  />
                  <div className="peer h-5 w-9 rounded-full bg-stone-600 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-indigo-500 peer-checked:after:translate-x-full" />
                </label>
                <div>
                  <span className="text-sm font-medium text-white">
                    Use episode files for quality badges
                  </span>
                  <p className="text-xs text-stone-400">
                    Scans individual episode files to determine show resolution,
                    HDR, and audio. More accurate than Plex&apos;s default show
                    metadata.
                  </p>
                </div>
              </div>
              {enableEpisodeScanning && (
                <div className="mt-3 flex items-center gap-3 pl-12">
                  <label
                    className="relative inline-flex cursor-pointer items-center"
                    aria-label="Only count seasons Sonarr monitors"
                  >
                    <input
                      type="checkbox"
                      checked={qualityMonitoredSeasonsOnly}
                      onChange={(e) =>
                        setQualityMonitoredSeasonsOnly(e.target.checked)
                      }
                      className="peer sr-only"
                    />
                    <div className="peer h-5 w-9 rounded-full bg-stone-600 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-indigo-500 peer-checked:after:translate-x-full" />
                  </label>
                  <div>
                    <span className="text-sm font-medium text-white">
                      Only count seasons Sonarr monitors
                    </span>
                    <p className="text-xs text-stone-400">
                      Show poster quality values and episode counts leave out
                      unmonitored seasons. Season posters always count their own
                      episodes. Shows not in Sonarr, or with no monitored
                      season, use every season.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Show Poster Countdown Mode - Only for show libraries */}
          {detectedLibraryType === 'show' && (
            <div className="mt-4 border-t border-stone-700 pt-4">
              <div className="flex items-center gap-4">
                <label
                  htmlFor="showPosterCountdown"
                  className={`text-sm font-medium ${
                    configData?.maintainerrConfigured
                      ? 'text-white'
                      : 'text-stone-400'
                  }`}
                >
                  Show poster countdown
                </label>
                <select
                  id="showPosterCountdown"
                  value={showPosterCountdown}
                  disabled={!configData?.maintainerrConfigured}
                  onChange={(e) =>
                    handleShowPosterCountdownChange(e.target.value)
                  }
                  className={`rounded-md border-stone-600 bg-stone-700 px-3 py-1.5 text-sm text-white ${
                    configData?.maintainerrConfigured
                      ? ''
                      : 'cursor-not-allowed opacity-50'
                  }`}
                >
                  <option value="any">Any season</option>
                  <option value="all-earliest">All seasons (earliest)</option>
                  <option value="all-latest">All seasons (latest)</option>
                </select>
              </div>
              {!configData?.maintainerrConfigured && (
                <p className="mt-1 text-xs text-amber-500">
                  Connect Maintainerr in Settings to enable this.
                </p>
              )}
              <p className="mt-1 text-xs text-stone-400">
                When a show&apos;s seasons are in Maintainerr collections, this
                decides when the show poster gets a countdown and which date it
                shows. Any season shows the soonest date. All seasons only marks
                a show once every season is scheduled to leave. A show directly
                in a Maintainerr collection always uses its own date.
              </p>
            </div>
          )}

          {/* Maintainerr Season Countdown Toggle - Only for show libraries */}
          {detectedLibraryType === 'show' && (
            <div className="mt-4 border-t border-stone-700 pt-4">
              <div className="flex items-center gap-3">
                <label
                  aria-label="Season deletion countdown"
                  className={`relative inline-flex items-center ${
                    configData?.maintainerrConfigured
                      ? 'cursor-pointer'
                      : 'cursor-not-allowed opacity-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={enableMaintainerrSeasonOverlays}
                    disabled={!configData?.maintainerrConfigured}
                    onChange={(e) =>
                      setEnableMaintainerrSeasonOverlays(e.target.checked)
                    }
                    className="peer sr-only"
                  />
                  <div className="peer h-5 w-9 rounded-full bg-stone-600 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-indigo-500 peer-checked:after:translate-x-full" />
                </label>
                <div>
                  <span
                    className={`text-sm font-medium ${
                      configData?.maintainerrConfigured
                        ? 'text-white'
                        : 'text-stone-400'
                    }`}
                  >
                    Season deletion countdown
                  </span>
                  <p className="text-xs text-stone-400">
                    Applies deletion-countdown overlays to seasons in
                    Maintainerr collections. Requires: a Maintainerr connection,
                    a Maintainerr collection of type Season with a deletion
                    schedule, and a countdown template enabled for this library.
                    Season collections trigger a full-library scan in
                    Maintainerr.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* TMDB Language Setting - Footer Area - Only show if TMDB is the poster source */}
          {overlaySettings?.defaultPosterSource === 'tmdb' && (
            <div className="mt-4 border-t border-stone-700 pt-4">
              <div className="flex items-center gap-4">
                <label
                  htmlFor="tmdbLanguage"
                  className="text-sm font-medium text-white"
                >
                  {intl.formatMessage(messages.tmdbPosterLanguage)}
                </label>
                <select
                  id="tmdbLanguage"
                  value={tmdbLanguage || ''}
                  onChange={(e) => setTmdbLanguage(e.target.value || undefined)}
                  className="rounded-md border-stone-600 bg-stone-700 px-3 py-1.5 text-sm text-white"
                >
                  <option value="">
                    {intl.formatMessage(messages.useGlobalSetting)}
                  </option>
                  {TMDB_LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.name}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-stone-400">
                  {intl.formatMessage(messages.languageDescription)}
                </span>
              </div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
};

export default LibraryDetailConfigView;
