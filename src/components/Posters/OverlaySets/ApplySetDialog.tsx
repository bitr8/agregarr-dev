import Modal from '@app/components/Common/Modal';
import globalMessages from '@app/i18n/globalMessages';
import { useEffect, useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';
import type { ApplyResponse, OverlaySetSummary } from './api';
import { applySet, previewApply } from './api';
import { applyResultParts, librariesForSet, needsTargetsKind } from './logic';
import messages from './messages';

interface PlexLibrary {
  key: string;
  name: string;
  type: 'movie' | 'show';
}

interface ApplySetDialogProps {
  set: OverlaySetSummary;
  onClose: () => void;
  onFineTune: (libraryId: string) => void;
  onApplied: (libraryId: string) => void;
}

const needsMessages = {
  season: messages.needsSeason,
  episode: messages.needsEpisode,
  both: messages.needsSeasonEpisode,
} as const;

const partMessages = {
  enabled: messages.appliedEnabled,
  optIn: messages.appliedOptIn,
  others: messages.appliedOthers,
} as const;

const ApplySetDialog: React.FC<ApplySetDialogProps> = ({
  set,
  onClose,
  onFineTune,
  onApplied,
}) => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const { data: allLibraries, error: librariesError } = useSWR<PlexLibrary[]>(
    '/api/v1/settings/plex/libraries'
  );
  const libraries = useMemo(
    () => (allLibraries ? librariesForSet(allLibraries, set.members) : []),
    [allLibraries, set.members]
  );
  const [libraryId, setLibraryId] = useState('');
  const [disableOthers, setDisableOthers] = useState(false);
  const [addTargets, setAddTargets] = useState(false);
  const [preview, setPreview] = useState<ApplyResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState<{
    libraryId: string;
    libraryName: string;
    result: ApplyResponse;
  } | null>(null);

  const selectedLibraryId = libraryId || libraries[0]?.key || '';

  useEffect(() => {
    if (!selectedLibraryId) return;
    let cancelled = false;
    setPreview(null);
    setPreviewError(null);
    previewApply(set.uuid, selectedLibraryId, {
      disableOthers,
      addTargets,
    })
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch((error: Error) => {
        if (!cancelled) setPreviewError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [set.uuid, selectedLibraryId, disableOthers, addTargets]);

  const handleApply = async () => {
    setBusy(true);
    try {
      const result = await applySet(set.uuid, selectedLibraryId, {
        disableOthers,
        addTargets,
      });
      setApplied({
        libraryId: selectedLibraryId,
        libraryName:
          libraries.find((l) => l.key === selectedLibraryId)?.name ?? '',
        result,
      });
      onApplied(selectedLibraryId);
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Apply failed', {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const title = intl.formatMessage(messages.applyTitle, { set: set.name });

  if (applied) {
    const parts = applyResultParts(applied.result);
    return (
      <Modal
        title={title}
        onOk={onClose}
        okText={intl.formatMessage(messages.done)}
        onSecondary={() => onFineTune(applied.libraryId)}
        secondaryText={intl.formatMessage(messages.fineTune)}
        backgroundClickable={false}
      >
        {parts.length === 0
          ? intl.formatMessage(messages.estimateNone)
          : intl.formatMessage(messages.applied, {
              set: set.name,
              library: applied.libraryName,
              parts: parts
                .map(({ part, count }) =>
                  intl.formatMessage(partMessages[part], { count })
                )
                .join(', '),
            })}
      </Modal>
    );
  }

  const needsKind = preview ? needsTargetsKind(preview.needsTargets) : 'none';

  return (
    <Modal
      title={title}
      onCancel={onClose}
      cancelText={intl.formatMessage(globalMessages.cancel)}
      cancelDisabled={busy}
      onOk={handleApply}
      okText={intl.formatMessage(messages.apply)}
      okDisabled={busy || !preview || !selectedLibraryId}
      backgroundClickable={false}
    >
      {librariesError ? (
        <p className="text-red-400">
          {intl.formatMessage(messages.librariesLoadFailed)}
        </p>
      ) : allLibraries && libraries.length === 0 ? (
        <p>{intl.formatMessage(messages.noLibraries)}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <div>
            <label
              htmlFor="apply-set-library"
              className="mb-1 block text-sm font-medium text-white"
            >
              {intl.formatMessage(messages.library)}
            </label>
            <select
              id="apply-set-library"
              value={selectedLibraryId}
              onChange={(e) => setLibraryId(e.target.value)}
              className="w-full rounded-md border-stone-600 bg-stone-700 px-3 py-1.5 text-sm text-white"
            >
              {libraries.map((library) => (
                <option key={library.key} value={library.key}>
                  {library.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={disableOthers}
                onChange={(e) => setDisableOthers(e.target.checked)}
                className="h-4 w-4 flex-shrink-0 rounded border-stone-600 text-orange-500 focus:ring-orange-500"
              />
              <span className="text-white">
                {intl.formatMessage(messages.turnOffOthers)}
              </span>
            </label>
            <div className="ml-7 text-xs text-stone-400">
              {intl.formatMessage(messages.turnOffOthersHelp)}
            </div>
          </div>

          {needsKind !== 'none' && (
            <div className="flex flex-col gap-2">
              <p className="text-yellow-300">
                {intl.formatMessage(needsMessages[needsKind])}
              </p>
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={addTargets}
                  onChange={(e) => setAddTargets(e.target.checked)}
                  className="mt-0.5 h-4 w-4 flex-shrink-0 rounded border-stone-600 text-orange-500 focus:ring-orange-500"
                />
                <span className="text-white">
                  {intl.formatMessage(messages.alsoEnableArtwork)}
                </span>
              </label>
            </div>
          )}

          <p className="min-h-[1.25rem] text-stone-300">
            {previewError ??
              (preview
                ? intl.formatMessage(
                    preview.changed ? messages.estimate : messages.estimateNone,
                    { count: intl.formatNumber(preview.estimate) }
                  )
                : '')}
          </p>
        </div>
      )}
    </Modal>
  );
};

export default ApplySetDialog;
