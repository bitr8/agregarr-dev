import Button from '@app/components/Common/Button';
import Modal from '@app/components/Common/Modal';
import globalMessages from '@app/i18n/globalMessages';
import { useState } from 'react';
import { useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import type { ImportResult, ImportRowStatus, InspectSetResult } from './api';
import { importSetFile } from './api';
import {
  buildImportChoices,
  buildResolveChoices,
  canImport,
  defaultTicked,
  mergeResolvedRow,
  outcomeLabelKey,
  statusHasCheckbox,
} from './logic';
import messages from './messages';

interface ImportSetDialogProps {
  file: File;
  inspect: InspectSetResult;
  onClose: () => void;
  onChanged: () => void;
}

const statusMessages = {
  new: messages.statusNew,
  unchanged: messages.statusUnchanged,
  update: messages.statusUpdate,
  edited: messages.statusEdited,
  retired: messages.statusRetired,
} as const;

const statusClasses: Record<ImportRowStatus, string> = {
  new: 'text-green-400',
  update: 'text-orange-400',
  unchanged: 'text-stone-400',
  edited: 'text-yellow-400',
  retired: 'text-stone-500',
};

const ImportSetDialog: React.FC<ImportSetDialogProps> = ({
  file,
  inspect,
  onClose,
  onChanged,
}) => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const [ticked, setTicked] = useState(() => defaultTicked(inspect.rows));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [resolved, setResolved] = useState<Record<string, 'replace' | 'copy'>>(
    {}
  );
  const [confirmKey, setConfirmKey] = useState<string | null>(null);

  const isOlder = inspect.direction === 'older';

  const showError = (error: unknown) =>
    addToast(
      error instanceof Error && error.message
        ? error.message
        : intl.formatMessage(messages.importFailed),
      { appearance: 'error', autoDismiss: true }
    );

  const toggle = (key: string) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const handleImport = async () => {
    setBusy(true);
    try {
      const response = await importSetFile(
        file,
        buildImportChoices({
          rows: inspect.rows,
          ticked,
          manifestHash: inspect.manifestHash,
          direction: inspect.direction,
        })
      );
      setResult(response);
      onChanged();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async (key: string, mode: 'replace' | 'copy') => {
    setBusy(true);
    try {
      const response = await importSetFile(
        file,
        buildResolveChoices({
          rows: inspect.rows,
          key,
          mode,
          manifestHash: inspect.manifestHash,
          direction: inspect.direction,
        })
      );
      setResult((prev) =>
        prev
          ? { ...prev, rows: mergeResolvedRow(prev.rows, response.rows, key) }
          : prev
      );
      setResolved((prev) => ({ ...prev, [key]: mode }));
      onChanged();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
      setConfirmKey(null);
    }
  };

  const heading = (
    <div className="mb-4">
      <div className="text-lg font-semibold text-white">{inspect.set.name}</div>
      <div className="text-xs text-stone-400">
        {intl.formatMessage(messages.revisionN, {
          revision: inspect.set.revision,
        })}
      </div>
    </div>
  );

  if (result) {
    const editedRows = inspect.rows.filter((r) => r.status === 'edited');
    const confirmRow = inspect.rows.find((r) => r.key === confirmKey);
    return (
      <>
        <Modal
          title={intl.formatMessage(messages.importTitle)}
          onOk={onClose}
          okText={intl.formatMessage(messages.done)}
          backgroundClickable={false}
        >
          {heading}
          <ul className="divide-y divide-stone-700 rounded-md bg-stone-900/40">
            {result.rows.map((row) => {
              const labelKey = outcomeLabelKey(row.outcome);
              const isEdited = editedRows.some((r) => r.key === row.key);
              const done = resolved[row.key];
              return (
                <li key={row.key} className="px-3 py-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-white">
                      {row.name}
                    </span>
                    {labelKey && (
                      <span
                        className={`flex-shrink-0 text-xs ${statusClasses[labelKey]}`}
                      >
                        {intl.formatMessage(statusMessages[labelKey])}
                      </span>
                    )}
                  </div>
                  {isEdited && !done && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        buttonType="ghost"
                        buttonSize="sm"
                        disabled={busy}
                        onClick={() => setConfirmKey(row.key)}
                      >
                        {intl.formatMessage(messages.replaceWithSet)}
                      </Button>
                      <Button
                        buttonType="ghost"
                        buttonSize="sm"
                        disabled={busy}
                        onClick={() => handleResolve(row.key, 'copy')}
                      >
                        {intl.formatMessage(messages.importAsCopy)}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {result.newOnReimport && (
            <p className="mt-3 text-sm text-stone-300">
              {intl.formatMessage(messages.newOnReimport)}
            </p>
          )}
        </Modal>
        {confirmRow && (
          <Modal
            title={intl.formatMessage(messages.replaceTitle)}
            onCancel={() => setConfirmKey(null)}
            onOk={() => handleResolve(confirmRow.key, 'replace')}
            okText={intl.formatMessage(messages.replaceButton)}
            okButtonType="danger"
            okDisabled={busy}
            cancelDisabled={busy}
          >
            {intl.formatMessage(messages.replaceBody, {
              template: confirmRow.currentName ?? confirmRow.name,
              revision: inspect.set.revision,
            })}
          </Modal>
        )}
      </>
    );
  }

  return (
    <Modal
      title={intl.formatMessage(messages.importTitle)}
      onCancel={onClose}
      cancelText={intl.formatMessage(globalMessages.cancel)}
      cancelDisabled={busy}
      onOk={handleImport}
      okText={intl.formatMessage(
        isOlder ? messages.importOlder : messages.importButton
      )}
      okDisabled={
        busy ||
        !canImport({
          tickedCount: ticked.size,
          installedRevision: inspect.installedRevision,
          direction: inspect.direction,
        })
      }
      backgroundClickable={false}
    >
      {heading}
      {isOlder && inspect.installedRevision !== null && (
        <div className="mb-3 rounded-md bg-yellow-900/30 p-3 text-yellow-300">
          {intl.formatMessage(messages.olderWarning, {
            old: inspect.set.revision,
            set: inspect.set.name,
            current: inspect.installedRevision,
          })}
        </div>
      )}
      {inspect.missingFonts.map((font) => (
        <div
          key={font}
          className="mb-3 rounded-md bg-yellow-900/30 p-3 text-yellow-300"
        >
          {intl.formatMessage(messages.fontWarning, { font })}
        </div>
      ))}
      {inspect.collections.length > 0 && (
        <div className="mb-3 rounded-md bg-yellow-900/30 p-3 text-yellow-300">
          {intl.formatMessage(messages.collectionsWarning, {
            collections: inspect.collections
              .map((c) => c.name || c.ref)
              .join(', '),
          })}
        </div>
      )}
      <ul className="divide-y divide-stone-700 rounded-md bg-stone-900/40">
        {inspect.rows.map((row) => (
          <li
            key={row.key}
            className="flex items-center justify-between gap-3 px-3 py-2"
          >
            <label className="flex min-w-0 items-center gap-3">
              {statusHasCheckbox(row.status) ? (
                <input
                  type="checkbox"
                  checked={ticked.has(row.key)}
                  onChange={() => toggle(row.key)}
                  className="h-4 w-4 flex-shrink-0 rounded border-stone-600 text-orange-500 focus:ring-orange-500"
                />
              ) : (
                <span className="h-4 w-4 flex-shrink-0" />
              )}
              <span className="min-w-0 truncate text-white">{row.name}</span>
            </label>
            <span
              className={`flex-shrink-0 text-xs ${statusClasses[row.status]}`}
            >
              {intl.formatMessage(statusMessages[row.status])}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
};

export default ImportSetDialog;
