import Modal from '@app/components/Common/Modal';
import globalMessages from '@app/i18n/globalMessages';
import { useMemo, useState } from 'react';
import { useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import useSWR from 'swr';
import type { OverlaySetSummary, RemoveRequest, RemoveResponse } from './api';
import { removeSet } from './api';
import { librariesWithMembers, setTemplateIds } from './logic';
import messages from './messages';

interface PlexLibrary {
  key: string;
  name: string;
  type: 'movie' | 'show';
}

interface RemoveSetDialogProps {
  set: OverlaySetSummary;
  onClose: () => void;
  onRemoved: (response: RemoveResponse, request: RemoveRequest) => void;
}

const radioClass =
  'h-4 w-4 flex-shrink-0 border-stone-600 text-orange-500 focus:ring-orange-500';

const RemoveSetDialog: React.FC<RemoveSetDialogProps> = ({
  set,
  onClose,
  onRemoved,
}) => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const { data: libraries, error: librariesError } = useSWR<PlexLibrary[]>(
    '/api/v1/settings/plex/libraries'
  );
  const { data: configsData, error: configsError } = useSWR<{
    configs: { libraryId: string; enabledOverlays: { templateId: number }[] }[];
  }>('/api/v1/overlay-library-configs');
  const [mode, setMode] = useState<'libraries' | 'uninstall'>('libraries');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [templates, setTemplates] = useState<'keep' | 'delete'>('keep');
  const [busy, setBusy] = useState(false);

  const usedLibraries = useMemo(() => {
    const ids = new Set(
      librariesWithMembers(configsData?.configs ?? [], setTemplateIds(set))
    );
    return (libraries ?? []).filter((l) => ids.has(l.key));
  }, [configsData, libraries, set]);

  const handleRemove = async () => {
    const request: RemoveRequest =
      mode === 'libraries'
        ? { mode: 'libraries', libraryIds: Array.from(picked) }
        : { mode: 'uninstall', templates };
    setBusy(true);
    try {
      const response = await removeSet(set.uuid, request);
      onRemoved(response, request);
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Remove failed', {
        appearance: 'error',
        autoDismiss: true,
      });
      setBusy(false);
    }
  };

  const togglePicked = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Modal
      title={intl.formatMessage(messages.removeTitle, { set: set.name })}
      onCancel={onClose}
      cancelText={intl.formatMessage(globalMessages.cancel)}
      cancelDisabled={busy}
      onOk={handleRemove}
      okText={intl.formatMessage(messages.remove)}
      okButtonType="danger"
      okDisabled={busy || (mode === 'libraries' && picked.size === 0)}
      backgroundClickable={false}
    >
      <div className="flex flex-col gap-4">
        {(librariesError || configsError) && (
          <p className="text-red-400">
            {intl.formatMessage(messages.librariesLoadFailed)}
          </p>
        )}
        <div>
          <label className="flex items-center gap-3">
            <input
              type="radio"
              name="remove-mode"
              checked={mode === 'libraries'}
              onChange={() => setMode('libraries')}
              className={radioClass}
            />
            <span className="text-white">
              {intl.formatMessage(messages.takeOffLibraries)}
            </span>
          </label>
          {mode === 'libraries' && (
            <div className="ml-7 mt-2 flex flex-col gap-2">
              {usedLibraries.map((library) => (
                <label key={library.key} className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={picked.has(library.key)}
                    onChange={() => togglePicked(library.key)}
                    className="h-4 w-4 flex-shrink-0 rounded border-stone-600 text-orange-500 focus:ring-orange-500"
                  />
                  <span>{library.name}</span>
                </label>
              ))}
            </div>
          )}
        </div>
        <div>
          <label className="flex items-center gap-3">
            <input
              type="radio"
              name="remove-mode"
              checked={mode === 'uninstall'}
              onChange={() => setMode('uninstall')}
              className={radioClass}
            />
            <span className="text-white">
              {intl.formatMessage(messages.uninstall)}
            </span>
          </label>
          {mode === 'uninstall' && (
            <div className="ml-7 mt-2 flex flex-col gap-2">
              <label className="flex items-center gap-3">
                <input
                  type="radio"
                  name="remove-templates"
                  checked={templates === 'keep'}
                  onChange={() => setTemplates('keep')}
                  className={radioClass}
                />
                <span>{intl.formatMessage(messages.keepTemplates)}</span>
              </label>
              <label className="flex items-center gap-3">
                <input
                  type="radio"
                  name="remove-templates"
                  checked={templates === 'delete'}
                  onChange={() => setTemplates('delete')}
                  className={radioClass}
                />
                <span>{intl.formatMessage(messages.deleteTemplates)}</span>
              </label>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default RemoveSetDialog;
