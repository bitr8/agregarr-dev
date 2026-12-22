import Button from '@app/components/Common/Button';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import Modal from '@app/components/Common/Modal';
import { CheckCircleIcon } from '@heroicons/react/24/solid';
import { useEffect, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import { getPlexContinueAction } from './posterSetupGuard';

const messages = defineMessages({
  title: 'Overlay Output Settings',
  description:
    'Select the source to use as the base artwork and the JPEG quality used for overlays when Posterizarr Integration is on.',
  outputQuality: 'Output JPEG Quality',
  outputQualityDescription:
    'Only used while Posterizarr Integration is on; otherwise overlays are uploaded as WebP at a fixed quality and this slider has no effect. Applies to movie and show posters, season posters, and episode artwork. Higher values preserve fine text and colour detail but create larger files. It preserves the source dimensions rather than upscaling low-resolution artwork.',
  posterizarrIntegration: 'Posterizarr Integration',
  posterizarrIntegrationDescription:
    'Allow authenticated Posterizarr callbacks to start targeted collection and overlay processing. Keep this off unless Posterizarr is configured to call this Agregarr instance.',
  tmdbOption: 'TMDB Posters',
  tmdbDescription:
    'Grabs the most popular poster from TMDB every run, language option can be selected in Settings -> General',
  plexOption: 'Plex Posters',
  plexDescription:
    'Plex posters will be downloaded and used as the base poster for future overlay runs. If you want to change the base poster used, just update it in Plex and Agregarr will detect the change on the next run and download the new poster and use it going forward.',
  localOption: 'Local Posters',
  localDescription:
    'Use custom poster images from organized folders. Place images in the folder structure shown below. Can be populated with Plex Posters. Falls back to TMDB if file not found.',
  localFolderFormat: 'Folder Format',
  localFolderExample:
    '/config/plex-base-posters/{LibraryName}-{ID}/{Title} ({Year}) tmdb-{TMDBID}/',
  localFileFormat: 'Supported Files',
  localFilesSupported: 'poster.jpg, poster.png, or any .jpg/.png/.webp file',
  generateFolders: 'Generate Folder Structure',
  generateFoldersDescription:
    'Create empty folders for all library items upfront. Note: Folders are also created automatically when overlays are applied to new items.',
  populateFromPlex: 'Populate from Plex',
  populateFromPlexDescription:
    'Download all current Plex posters and save them to local folders. Great for migrating from Plex posters to local posters.',
  generatingFoldersTitle: 'Generating Folder Structure',
  populatingTitle: 'Populating from Plex',
  operationComplete: 'Operation Complete',
  cancelOperation: 'Cancel Operation',
  cancel: 'Cancel',
  continue: 'Continue',
  redownloadPlexPosters: 'Re-download Plex Posters',
  redownloadWarningTitle: 'WARNING: Re-download Plex Posters',
  redownloadWarningMessage:
    'This will re-download ALL posters from Plex. If you have NOT cleaned your Plex posters (removed overlays), this will cause overlays to be applied ON TOP of existing overlays. Only proceed if you have reset all your Plex posters to clean, non-overlaid versions.',
  redownloadConfirmPrompt: 'Type "I HAVE CLEAN POSTERS" exactly to confirm:',
  redownloadConfirmPlaceholder: 'Type here...',
  redownloadInvalidConfirmation:
    'You must type "I HAVE CLEAN POSTERS" exactly to proceed',
  downloadingTitle: 'Downloading Base Posters',
  downloadingDescription:
    'Downloading posters from your Plex libraries for overlay processing...',
  downloadComplete: 'Download Complete',
  cancelDownload: 'Cancel Download',
  runInBackground: 'Run in Background',
  itemsFailed: '{count} items failed (no poster available)',
  itemsSkippedOverlaid:
    '{count} posters skipped: they already show Agregarr overlays. Reset them in Plex, then download again.',
  done: 'Done',
  settingsSaved: 'Settings saved successfully',
  settingsFailed: 'Failed to save settings',
  confirm: 'Confirm',
  redownloadInstructions:
    'Only re-download if you have reset all your Plex posters to clean versions (Plex Dance or Manual)',
  utilityButtons: 'Utility buttons to help manage local posters:',
});

interface PosterSourceSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onComplete: () => void;
  isInitialSetup?: boolean; // True if this is first-time setup, false if changing settings later
  currentPosterSource?: 'tmdb' | 'plex' | 'local'; // Current saved poster source
  currentJpegQuality?: number;
  currentPosterizarrIntegrationEnabled?: boolean;
}

interface OperationStatus {
  running: boolean;
  cancelled: boolean;
  libraries: {
    [libraryId: string]: {
      libraryName: string;
      current: number;
      total: number;
      failed: number;
      skipped?: number;
      skippedOverlaid?: number;
    };
  };
  overallProgress: {
    current: number;
    total: number;
    failed: number;
    skipped?: number;
    skippedOverlaid?: number;
    percentage: number;
  };
}

type DownloadStatus = OperationStatus;

const PosterSourceSetupModal: React.FC<PosterSourceSetupModalProps> = ({
  isOpen,
  onClose,
  onComplete,
  isInitialSetup = false,
  // Plex can't safely be pre-selected: there is no reliable way to tell whether existing posters carry overlays
  currentPosterSource = 'tmdb',
  currentJpegQuality = 95,
  currentPosterizarrIntegrationEnabled = false,
}) => {
  const intl = useIntl();
  const { addToast } = useToasts();

  const [selectedSource, setSelectedSource] = useState<
    'tmdb' | 'plex' | 'local'
  >(currentPosterSource);
  const [jpegQuality, setJpegQuality] = useState(currentJpegQuality);
  const [posterizarrIntegrationEnabled, setPosterizarrIntegrationEnabled] =
    useState(currentPosterizarrIntegrationEnabled);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<DownloadStatus | null>(
    null
  );
  const [isGeneratingFolders, setIsGeneratingFolders] = useState(false);
  const [generateFoldersStatus, setGenerateFoldersStatus] =
    useState<OperationStatus | null>(null);
  const [isPopulatingFromPlex, setIsPopulatingFromPlex] = useState(false);
  const [populateFromPlexStatus, setPopulateFromPlexStatus] =
    useState<OperationStatus | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [showRedownloadConfirm, setShowRedownloadConfirm] = useState(false);
  const [redownloadConfirmText, setRedownloadConfirmText] = useState('');
  const [confirmPurpose, setConfirmPurpose] = useState<'download' | 'populate'>(
    'download'
  );

  // Reset to current saved value when modal opens
  useEffect(() => {
    if (isOpen) {
      setSelectedSource(currentPosterSource);
      setJpegQuality(currentJpegQuality);
      setPosterizarrIntegrationEnabled(currentPosterizarrIntegrationEnabled);
      setShowRedownloadConfirm(false);
      setRedownloadConfirmText('');
    }
  }, [
    isOpen,
    currentPosterSource,
    currentJpegQuality,
    currentPosterizarrIntegrationEnabled,
  ]);

  // Close the confirmation when switching away from the source it belongs to
  useEffect(() => {
    const owner = confirmPurpose === 'populate' ? 'local' : 'plex';
    if (selectedSource !== owner) {
      setShowRedownloadConfirm(false);
      setRedownloadConfirmText('');
      setConfirmPurpose('download');
    }
  }, [selectedSource, confirmPurpose]);

  // Poll download status
  useEffect(() => {
    if (!isDownloading) return;

    const interval = setInterval(async () => {
      try {
        const response = await fetch(
          '/api/v1/overlay-settings/download-status'
        );
        const status: DownloadStatus = await response.json();
        setDownloadStatus(status);

        if (!status.running) {
          clearInterval(interval);
          if (!status.cancelled && (status.overallProgress.skipped ?? 0) > 0) {
            // Stay open so the skipped posters are visible
            return;
          }
          setIsDownloading(false);
          if (!status.cancelled) {
            addToast(intl.formatMessage(messages.downloadComplete), {
              appearance: 'success',
              autoDismiss: true,
            });
            onComplete();
            onClose();
          }
        }
      } catch (error) {
        // Silently fail - status will be polled again
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [isDownloading, addToast, intl, onComplete, onClose]);

  // Poll folder generation status
  useEffect(() => {
    if (!isGeneratingFolders) return;

    const interval = setInterval(async () => {
      try {
        const response = await fetch(
          '/api/v1/overlay-settings/generate-local-folders-status'
        );
        const status: OperationStatus = await response.json();
        setGenerateFoldersStatus(status);

        if (!status.running) {
          setIsGeneratingFolders(false);
          if (!status.cancelled) {
            addToast(intl.formatMessage(messages.operationComplete), {
              appearance: 'success',
              autoDismiss: true,
            });
          }
        }
      } catch (error) {
        // Silently fail - status will be polled again
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [isGeneratingFolders, addToast, intl]);

  // Poll Plex population status
  useEffect(() => {
    if (!isPopulatingFromPlex) return;

    const interval = setInterval(async () => {
      try {
        const response = await fetch(
          '/api/v1/overlay-settings/populate-local-from-plex-status'
        );
        const status: OperationStatus = await response.json();
        setPopulateFromPlexStatus(status);

        if (!status.running) {
          setIsPopulatingFromPlex(false);
          if (!status.cancelled) {
            addToast(intl.formatMessage(messages.operationComplete), {
              appearance: 'success',
              autoDismiss: true,
            });
          }
        }
      } catch (error) {
        // Silently fail - status will be polled again
      }
    }, 1000);

    return () => clearInterval(interval);
  }, [isPopulatingFromPlex, addToast, intl]);

  const startDownload = async () => {
    setDownloadStatus(null);
    try {
      const downloadResponse = await fetch(
        '/api/v1/overlay-settings/download-base-posters',
        {
          method: 'POST',
        }
      );

      if (!downloadResponse.ok) {
        throw new Error('Failed to start download');
      }

      setIsDownloading(true);
      setShowRedownloadConfirm(false);
      setRedownloadConfirmText('');
    } catch (error) {
      addToast(intl.formatMessage(messages.settingsFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  const startGenerateFolders = async () => {
    try {
      const response = await fetch(
        '/api/v1/overlay-settings/generate-local-folders',
        {
          method: 'POST',
        }
      );

      if (!response.ok) {
        throw new Error('Failed to start folder generation');
      }

      setIsGeneratingFolders(true);
    } catch (error) {
      addToast(intl.formatMessage(messages.settingsFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  const startPopulateFromPlex = async () => {
    setPopulateFromPlexStatus(null);
    try {
      const response = await fetch(
        '/api/v1/overlay-settings/populate-local-from-plex',
        {
          method: 'POST',
        }
      );

      if (!response.ok) {
        throw new Error('Failed to start Plex population');
      }

      setIsPopulatingFromPlex(true);
    } catch (error) {
      addToast(intl.formatMessage(messages.settingsFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  const plexContinueAction = getPlexContinueAction({
    isInitialSetup,
    selectedSource,
  });

  const handleContinue = async () => {
    if (plexContinueAction === 'confirm') {
      // Nothing is saved or downloaded until the typed confirmation
      setShowRedownloadConfirm(true);
      return;
    }
    setIsSaving(true);

    try {
      // Save settings
      const response = await fetch('/api/v1/overlay-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultPosterSource: selectedSource,
          jpegQuality,
          posterizarrIntegrationEnabled,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save settings');
      }

      addToast(intl.formatMessage(messages.settingsSaved), {
        appearance: 'success',
        autoDismiss: true,
      });
      onComplete();
    } catch (error) {
      addToast(intl.formatMessage(messages.settingsFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRedownloadConfirm = async () => {
    if (redownloadConfirmText !== 'I HAVE CLEAN POSTERS') {
      addToast(intl.formatMessage(messages.redownloadInvalidConfirmation), {
        appearance: 'error',
        autoDismiss: true,
      });
      return;
    }

    if (confirmPurpose === 'populate') {
      setShowRedownloadConfirm(false);
      setRedownloadConfirmText('');
      setConfirmPurpose('download');
      await startPopulateFromPlex();
      return;
    }

    // Save settings first before downloading
    try {
      const response = await fetch('/api/v1/overlay-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultPosterSource: selectedSource,
          jpegQuality,
          posterizarrIntegrationEnabled,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to save settings');
      }

      // Settings saved, now start download
      await startDownload();
    } catch (error) {
      addToast(intl.formatMessage(messages.settingsFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    }
  };

  const handleCancelDownload = async () => {
    try {
      await fetch('/api/v1/overlay-settings/cancel-download', {
        method: 'POST',
      });
    } catch (error) {
      // Silently fail
    }
  };

  if (!isOpen) return null;

  // Get appropriate title based on operation
  const getModalTitle = () => {
    if (isDownloading) return intl.formatMessage(messages.downloadingTitle);
    return intl.formatMessage(messages.title);
  };

  return (
    <Modal
      title={getModalTitle()}
      onCancel={onClose}
      cancelText={intl.formatMessage(messages.cancel)}
      okText=""
    >
      {!isDownloading ? (
        <div className="space-y-6">
          <p className="text-sm text-gray-300">
            {intl.formatMessage(messages.description)}
          </p>

          <div className="rounded-lg border-2 border-gray-600 p-4">
            <label
              aria-label={intl.formatMessage(messages.posterizarrIntegration)}
              className="flex cursor-pointer items-start gap-3"
            >
              <input
                type="checkbox"
                checked={posterizarrIntegrationEnabled}
                onChange={(event) =>
                  setPosterizarrIntegrationEnabled(event.target.checked)
                }
                className="mt-1"
              />
              <span>
                <span className="block font-medium text-white">
                  {intl.formatMessage(messages.posterizarrIntegration)}
                </span>
                <span className="mt-1 block text-sm text-gray-400">
                  {intl.formatMessage(
                    messages.posterizarrIntegrationDescription
                  )}
                </span>
              </span>
            </label>
          </div>

          <div className="rounded-lg border-2 border-gray-600 p-4">
            <div className="mb-2 flex items-center justify-between gap-4">
              <label
                htmlFor="overlayJpegQuality"
                className="font-medium text-white"
              >
                {intl.formatMessage(messages.outputQuality)}
              </label>
              <span className="min-w-[3.5rem] rounded bg-gray-800 px-2 py-1 text-center text-sm font-semibold text-white">
                {jpegQuality}%
              </span>
            </div>
            <input
              id="overlayJpegQuality"
              type="range"
              min="1"
              max="100"
              step="1"
              value={jpegQuality}
              onChange={(event) => setJpegQuality(Number(event.target.value))}
              className="w-full accent-orange-500"
            />
            <div className="mt-1 flex justify-between text-xs text-gray-500">
              <span>1</span>
              <span>100</span>
            </div>
            <p className="mt-2 text-sm text-gray-400">
              {intl.formatMessage(messages.outputQualityDescription)}
            </p>
          </div>

          {/* Plex Option */}
          <div
            className={`cursor-pointer rounded-lg border-2 p-4 transition ${
              selectedSource === 'plex'
                ? 'border-indigo-500 bg-indigo-500 bg-opacity-10'
                : 'border-gray-600 hover:border-gray-500'
            }`}
            onClick={() => setSelectedSource('plex')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelectedSource('plex');
              }
            }}
            role="button"
            tabIndex={0}
          >
            <div className="flex items-start justify-between">
              <div className="flex items-start">
                <input
                  type="radio"
                  checked={selectedSource === 'plex'}
                  onChange={() => setSelectedSource('plex')}
                  className="mt-1"
                />
                <div className="ml-3">
                  <div className="font-medium text-white">
                    {intl.formatMessage(messages.plexOption)}
                  </div>
                  <div className="mt-1 text-sm text-gray-400">
                    {intl.formatMessage(messages.plexDescription)}
                  </div>
                </div>
              </div>
              {currentPosterSource === 'plex' && (
                <CheckCircleIcon className="h-6 w-6 flex-shrink-0 text-green-500" />
              )}
            </div>
          </div>

          {/* Local Option */}
          <div
            className={`cursor-pointer rounded-lg border-2 p-4 transition ${
              selectedSource === 'local'
                ? 'border-indigo-500 bg-indigo-500 bg-opacity-10'
                : 'border-gray-600 hover:border-gray-500'
            }`}
            onClick={() => setSelectedSource('local')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelectedSource('local');
              }
            }}
            role="button"
            tabIndex={0}
          >
            <div className="flex items-start justify-between">
              <div className="flex items-start">
                <input
                  type="radio"
                  checked={selectedSource === 'local'}
                  onChange={() => setSelectedSource('local')}
                  className="mt-1"
                />
                <div className="ml-3">
                  <div className="font-medium text-white">
                    {intl.formatMessage(messages.localOption)}
                  </div>
                  <div className="mt-1 text-sm text-gray-400">
                    {intl.formatMessage(messages.localDescription)}
                  </div>
                  <div className="mt-2 rounded bg-gray-800 p-2 font-mono text-xs text-gray-300">
                    <div className="mb-1 font-semibold text-gray-200">
                      {intl.formatMessage(messages.localFolderFormat)}:
                    </div>
                    <div className="text-gray-400">
                      {intl.formatMessage(messages.localFolderExample)}
                    </div>
                    <div className="mt-2 font-semibold text-gray-200">
                      {intl.formatMessage(messages.localFileFormat)}:
                    </div>
                    <div className="text-gray-400">
                      {intl.formatMessage(messages.localFilesSupported)}
                    </div>
                  </div>
                </div>
              </div>
              {currentPosterSource === 'local' && (
                <CheckCircleIcon className="h-6 w-6 flex-shrink-0 text-green-500" />
              )}
            </div>
          </div>

          {/* TMDB Option */}
          <div
            className={`cursor-pointer rounded-lg border-2 p-4 transition ${
              selectedSource === 'tmdb'
                ? 'border-indigo-500 bg-indigo-500 bg-opacity-10'
                : 'border-gray-600 hover:border-gray-500'
            }`}
            onClick={() => setSelectedSource('tmdb')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelectedSource('tmdb');
              }
            }}
            role="button"
            tabIndex={0}
          >
            <div className="flex items-start justify-between">
              <div className="flex items-start">
                <input
                  type="radio"
                  checked={selectedSource === 'tmdb'}
                  onChange={() => setSelectedSource('tmdb')}
                  className="mt-1"
                />
                <div className="ml-3">
                  <div className="font-medium text-white">
                    {intl.formatMessage(messages.tmdbOption)}
                  </div>
                  <div className="mt-1 text-sm text-gray-400">
                    {intl.formatMessage(messages.tmdbDescription)}
                  </div>
                </div>
              </div>
              {currentPosterSource === 'tmdb' && (
                <CheckCircleIcon className="h-6 w-6 flex-shrink-0 text-green-500" />
              )}
            </div>
          </div>

          {/* Show re-download button if not initial setup and Plex is selected */}
          {!isInitialSetup &&
            selectedSource === 'plex' &&
            !showRedownloadConfirm && (
              <div className="rounded-lg border-2 border-gray-600 bg-gray-600 bg-opacity-10 p-4">
                <p className="mb-3 text-sm text-gray-200">
                  {intl.formatMessage(messages.redownloadInstructions)}
                </p>
                <Button
                  buttonType="warning"
                  onClick={() => setShowRedownloadConfirm(true)}
                >
                  {intl.formatMessage(messages.redownloadPlexPosters)}
                </Button>
              </div>
            )}

          {/* Confirmation dialog for re-download */}
          {showRedownloadConfirm && (
            <div className="space-y-4 rounded-lg border-2 border-red-600 bg-red-600 bg-opacity-10 p-4">
              <div className="text-red-200">
                <div className="mb-2 text-lg font-bold">
                  {intl.formatMessage(messages.redownloadWarningTitle)}
                </div>
                <p className="mb-4 text-sm">
                  {intl.formatMessage(messages.redownloadWarningMessage)}
                </p>
                <label className="mb-2 block text-sm font-medium">
                  {intl.formatMessage(messages.redownloadConfirmPrompt)}
                </label>
                <input
                  type="text"
                  value={redownloadConfirmText}
                  onChange={(e) => setRedownloadConfirmText(e.target.value)}
                  placeholder={intl.formatMessage(
                    messages.redownloadConfirmPlaceholder
                  )}
                  className="w-full rounded-md border-gray-600 bg-gray-800 px-3 py-2 text-white"
                />
              </div>
              <div className="flex justify-end space-x-3">
                <Button
                  buttonType="default"
                  onClick={() => {
                    setShowRedownloadConfirm(false);
                    setRedownloadConfirmText('');
                    setConfirmPurpose('download');
                  }}
                >
                  {intl.formatMessage(messages.cancel)}
                </Button>
                <Button
                  buttonType="danger"
                  onClick={handleRedownloadConfirm}
                  disabled={redownloadConfirmText !== 'I HAVE CLEAN POSTERS'}
                >
                  {intl.formatMessage(messages.confirm)}
                </Button>
              </div>
            </div>
          )}

          {/* Utility buttons for Local source */}
          {selectedSource === 'local' && !showRedownloadConfirm && (
            <div className="space-y-3 rounded-lg border-2 border-gray-600 bg-gray-600 bg-opacity-10 p-4">
              <p className="mb-3 text-sm text-gray-200">
                {intl.formatMessage(messages.utilityButtons)}
              </p>
              <div className="space-y-4">
                {/* Generate Folders Section */}
                <div>
                  <Button
                    buttonType="primary"
                    onClick={startGenerateFolders}
                    className="w-full"
                    disabled={isGeneratingFolders || isPopulatingFromPlex}
                  >
                    {isGeneratingFolders ? (
                      <span className="flex items-center justify-center">
                        <LoadingSpinner />
                        <span className="ml-2">
                          {intl.formatMessage(messages.generatingFoldersTitle)}
                        </span>
                      </span>
                    ) : (
                      intl.formatMessage(messages.generateFolders)
                    )}
                  </Button>
                  <p className="mt-1 text-xs text-gray-400">
                    {intl.formatMessage(messages.generateFoldersDescription)}
                  </p>

                  {/* Inline progress for folder generation */}
                  {isGeneratingFolders && generateFoldersStatus && (
                    <div className="mt-3 space-y-2">
                      {Object.entries(generateFoldersStatus.libraries).map(
                        ([libraryId, lib]) => (
                          <div key={libraryId} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-white">
                                {lib.libraryName}
                              </span>
                              <span className="text-gray-400">
                                {lib.current}/{lib.total} (
                                {lib.total > 0
                                  ? Math.round((lib.current / lib.total) * 100)
                                  : 0}
                                %)
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-700">
                              <div
                                className="h-full bg-indigo-500 transition-all"
                                style={{
                                  width: `${
                                    lib.total > 0
                                      ? (lib.current / lib.total) * 100
                                      : 0
                                  }%`,
                                }}
                              />
                            </div>
                          </div>
                        )
                      )}
                      {generateFoldersStatus.running && (
                        <div className="flex justify-end pt-1">
                          <button
                            onClick={() => {
                              fetch(
                                '/api/v1/overlay-settings/cancel-generate-local-folders',
                                {
                                  method: 'POST',
                                }
                              ).catch(() => {
                                // Silently fail
                              });
                            }}
                            className="text-xs text-red-400 hover:text-red-300"
                          >
                            {intl.formatMessage(messages.cancelOperation)}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Populate from Plex Section */}
                <div>
                  <Button
                    buttonType="primary"
                    onClick={() => {
                      setConfirmPurpose('populate');
                      setShowRedownloadConfirm(true);
                    }}
                    className="w-full"
                    disabled={isGeneratingFolders || isPopulatingFromPlex}
                  >
                    {isPopulatingFromPlex ? (
                      <span className="flex items-center justify-center">
                        <LoadingSpinner />
                        <span className="ml-2">
                          {intl.formatMessage(messages.populatingTitle)}
                        </span>
                      </span>
                    ) : (
                      intl.formatMessage(messages.populateFromPlex)
                    )}
                  </Button>
                  <p className="mt-1 text-xs text-gray-400">
                    {intl.formatMessage(messages.populateFromPlexDescription)}
                  </p>

                  {populateFromPlexStatus &&
                    !populateFromPlexStatus.running &&
                    (populateFromPlexStatus.overallProgress.skippedOverlaid ??
                      0) > 0 && (
                      <p className="mt-2 text-sm text-yellow-500">
                        {intl.formatMessage(messages.itemsSkippedOverlaid, {
                          count:
                            populateFromPlexStatus.overallProgress
                              .skippedOverlaid,
                        })}
                      </p>
                    )}

                  {/* Inline progress for Plex population */}
                  {isPopulatingFromPlex && populateFromPlexStatus && (
                    <div className="mt-3 space-y-2">
                      {Object.entries(populateFromPlexStatus.libraries).map(
                        ([libraryId, lib]) => (
                          <div key={libraryId} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-medium text-white">
                                {lib.libraryName}
                              </span>
                              <span className="text-gray-400">
                                {lib.current}/{lib.total} (
                                {lib.total > 0
                                  ? Math.round((lib.current / lib.total) * 100)
                                  : 0}
                                %)
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-700">
                              <div
                                className="h-full bg-indigo-500 transition-all"
                                style={{
                                  width: `${
                                    lib.total > 0
                                      ? (lib.current / lib.total) * 100
                                      : 0
                                  }%`,
                                }}
                              />
                            </div>
                          </div>
                        )
                      )}
                      {populateFromPlexStatus.running && (
                        <div className="flex justify-end pt-1">
                          <button
                            onClick={() => {
                              fetch(
                                '/api/v1/overlay-settings/cancel-populate-local-from-plex',
                                {
                                  method: 'POST',
                                }
                              ).catch(() => {
                                // Silently fail
                              });
                            }}
                            className="text-xs text-red-400 hover:text-red-300"
                          >
                            {intl.formatMessage(messages.cancelOperation)}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Only show Continue button when not in re-download confirmation flow */}
          {!showRedownloadConfirm && (
            <div className="flex justify-end">
              <Button
                buttonType="primary"
                onClick={handleContinue}
                disabled={isSaving}
              >
                {isSaving ? (
                  <LoadingSpinner />
                ) : (
                  intl.formatMessage(messages.continue)
                )}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <p className="text-sm text-gray-300">
            {intl.formatMessage(messages.downloadingDescription)}
          </p>

          {downloadStatus && (
            <div className="space-y-4">
              {Object.entries(downloadStatus.libraries).map(
                ([libraryId, lib]) => (
                  <div key={libraryId} className="space-y-2">
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium text-white">
                        {lib.libraryName}
                      </span>
                      <span className="text-gray-400">
                        {lib.current}/{lib.total} (
                        {lib.total > 0
                          ? Math.round((lib.current / lib.total) * 100)
                          : 0}
                        %)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-gray-700">
                      <div
                        className="h-full bg-indigo-500 transition-all"
                        style={{
                          width: `${
                            lib.total > 0 ? (lib.current / lib.total) * 100 : 0
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                )
              )}

              {downloadStatus.overallProgress.failed > 0 && (
                <p className="text-sm text-yellow-500">
                  {intl.formatMessage(messages.itemsFailed, {
                    count: downloadStatus.overallProgress.failed,
                  })}
                </p>
              )}
            </div>
          )}

          {downloadStatus &&
            (downloadStatus.overallProgress.skipped ?? 0) > 0 && (
              <p className="text-sm text-yellow-500">
                {intl.formatMessage(messages.itemsSkippedOverlaid, {
                  count: downloadStatus.overallProgress.skipped,
                })}
              </p>
            )}

          {downloadStatus && !downloadStatus.running && (
            <div className="flex justify-end">
              <Button
                buttonType="primary"
                onClick={() => {
                  setIsDownloading(false);
                  onComplete();
                }}
              >
                {intl.formatMessage(messages.done)}
              </Button>
            </div>
          )}

          {downloadStatus?.running && (
            <div className="flex justify-end space-x-3">
              <Button buttonType="default" onClick={onClose}>
                {intl.formatMessage(messages.runInBackground)}
              </Button>
              <Button buttonType="danger" onClick={handleCancelDownload}>
                {intl.formatMessage(messages.cancelDownload)}
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};

export default PosterSourceSetupModal;
