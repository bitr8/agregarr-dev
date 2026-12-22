import Modal from '@app/components/Common/Modal';
import globalMessages from '@app/i18n/globalMessages';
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
import { Bars3Icon } from '@heroicons/react/24/solid';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useToasts } from 'react-toast-notifications';
import type { OverlaySetSummary } from './api';
import { exportSet, fetchExportPrefill } from './api';
import type { ExportItem } from './logic';
import {
  canExport,
  exportDisabledReason,
  exportFileName,
  orderByPrefill,
  orderedSetMembers,
  toggleMediaType,
} from './logic';
import messages from './messages';

export type ExportMode =
  | { kind: 'new' }
  | { kind: 'set'; set: OverlaySetSummary; asNew: boolean };

interface ExportTemplate {
  id: number;
  name: string;
  isDefault: boolean;
}

interface ExportSetDialogProps {
  mode: ExportMode;
  templates: ExportTemplate[];
  sets: OverlaySetSummary[];
  onClose: () => void;
  onExported: () => void;
}

const toggleClass = (active: boolean) =>
  `px-2 py-1 text-xs transition-colors ${
    active
      ? 'bg-orange-600 text-white'
      : 'bg-stone-700 text-stone-300 hover:bg-stone-600'
  }`;

const SortableRow: React.FC<{
  item: ExportItem;
  name: string;
  onChange: (next: ExportItem) => void;
}> = ({ item, name, onChange }) => {
  const intl = useIntl();
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({ id: item.templateId });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className="flex flex-wrap items-center gap-3 rounded-md bg-stone-900/40 p-2"
    >
      <div
        {...attributes}
        {...listeners}
        className="flex-shrink-0 cursor-grab touch-none active:cursor-grabbing"
      >
        <Bars3Icon className="h-5 w-5 text-stone-500" />
      </div>
      <span className="min-w-0 flex-1 truncate text-white">{name}</span>
      <div className="flex overflow-hidden rounded-md border border-stone-600">
        {(['movie', 'show'] as const).map((type) => (
          <button
            key={type}
            type="button"
            aria-pressed={item.mediaTypes.includes(type)}
            onClick={() =>
              onChange({
                ...item,
                mediaTypes: toggleMediaType(item.mediaTypes, type),
              })
            }
            className={toggleClass(item.mediaTypes.includes(type))}
          >
            {intl.formatMessage(
              type === 'movie' ? messages.movies : messages.tvShows
            )}
          </button>
        ))}
      </div>
      <div className="flex overflow-hidden rounded-md border border-stone-600">
        {([true, false] as const).map((value) => (
          <button
            key={String(value)}
            type="button"
            aria-pressed={item.defaultEnabled === value}
            onClick={() => onChange({ ...item, defaultEnabled: value })}
            className={toggleClass(item.defaultEnabled === value)}
          >
            {intl.formatMessage(value ? messages.onByDefault : messages.optIn)}
          </button>
        ))}
      </div>
    </div>
  );
};

const defaultItem = (templateId: number): ExportItem => ({
  templateId,
  mediaTypes: ['movie', 'show'],
  defaultEnabled: true,
});

const ExportSetDialog: React.FC<ExportSetDialogProps> = ({
  mode,
  templates,
  sets,
  onClose,
  onExported,
}) => {
  const intl = useIntl();
  const { addToast } = useToasts();
  const sourceSet = mode.kind === 'set' ? mode.set : null;
  const asNew = mode.kind === 'set' && mode.asNew;
  const reuseUuid = sourceSet && !asNew ? sourceSet.uuid : undefined;

  const [name, setName] = useState(sourceSet?.name ?? '');
  const [revision, setRevision] = useState(
    sourceSet && !asNew ? sourceSet.revision + 1 : 1
  );
  const [items, setItems] = useState<ExportItem[]>(() =>
    sourceSet
      ? orderedSetMembers(sourceSet).map((m) => ({
          templateId: m.templateId as number,
          mediaTypes: m.mediaTypes,
          defaultEnabled: m.defaultEnabled,
        }))
      : []
  );
  const [pending, setPending] = useState<Set<number>>(new Set());
  const [fonts, setFonts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const touchedRef = useRef<Set<number>>(new Set());
  const reorderedRef = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const idsKey = items
    .map((i) => i.templateId)
    .sort((a, b) => a - b)
    .join(',');

  useEffect(() => {
    if (!idsKey) {
      setFonts([]);
      return;
    }
    let cancelled = false;
    fetchExportPrefill(idsKey.split(',').map(Number), reuseUuid)
      .then((prefill) => {
        if (cancelled) return;
        setFonts(prefill.fonts);
        if (reuseUuid && prefill.set) {
          setRevision(prefill.set.nextRevision);
        }
        setItems((prev) => {
          const filled = prev.map((item) => {
            const suggestion = prefill.templates.find(
              (t) => t.templateId === item.templateId
            );
            return pending.has(item.templateId) &&
              !touchedRef.current.has(item.templateId) &&
              suggestion
              ? {
                  ...item,
                  mediaTypes: suggestion.mediaTypes,
                  defaultEnabled: suggestion.defaultEnabled,
                }
              : item;
          });
          return !sourceSet && !reorderedRef.current
            ? orderByPrefill(filled, prefill.templates)
            : filled;
        });
        setPending(new Set());
        setLoadedKey(idsKey);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setFonts([]);
        addToast(
          error instanceof Error && error.message
            ? error.message
            : intl.formatMessage(messages.exportDefaultsFailed),
          { appearance: 'error', autoDismiss: true }
        );
        setLoadedKey(idsKey);
      });
    return () => {
      cancelled = true;
    };
    // pending, sourceSet and the toast helpers are read when the response lands
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, reuseUuid]);

  const nameById = useMemo(
    () => new Map(templates.map((t) => [t.id, t.name])),
    [templates]
  );

  const toggleTemplate = (id: number) => {
    if (items.some((i) => i.templateId === id)) {
      touchedRef.current.delete(id);
      setItems((prev) => prev.filter((i) => i.templateId !== id));
      return;
    }
    setPending((prev) => new Set(prev).add(id));
    setItems((prev) => [...prev, defaultItem(id)]);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    reorderedRef.current = true;
    setItems((prev) => {
      const from = prev.findIndex((i) => i.templateId === active.id);
      const to = prev.findIndex((i) => i.templateId === over.id);
      return arrayMove(prev, from, to);
    });
  };

  const handleExport = async () => {
    setBusy(true);
    try {
      const { blob, fileName } = await exportSet({
        ...(sourceSet ? { setUuid: sourceSet.uuid } : {}),
        ...(asNew ? { asNew: true } : {}),
        name: name.trim(),
        members: items,
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName ?? exportFileName(name);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      onExported();
      onClose();
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Export failed', {
        appearance: 'error',
        autoDismiss: true,
      });
      setBusy(false);
    }
  };

  const currentSetUuid = sourceSet?.uuid;

  return (
    <Modal
      title={intl.formatMessage(messages.exportTitle)}
      onCancel={onClose}
      cancelText={intl.formatMessage(globalMessages.cancel)}
      cancelDisabled={busy}
      onOk={handleExport}
      okText={intl.formatMessage(messages.export)}
      okDisabled={busy || loadedKey !== idsKey || !canExport(name, items)}
      backgroundClickable={false}
      customMaxWidth="sm:max-w-3xl"
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label
              htmlFor="export-set-name"
              className="mb-1 block text-sm font-medium text-white"
            >
              {intl.formatMessage(messages.setName)}
            </label>
            <input
              id="export-set-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border-stone-600 bg-stone-700 px-3 py-1.5 text-sm text-white"
            />
          </div>
          <div>
            <label
              htmlFor="export-set-revision"
              className="mb-1 block text-sm font-medium text-white"
            >
              {intl.formatMessage(messages.revision)}
            </label>
            <input
              id="export-set-revision"
              type="text"
              readOnly
              value={revision}
              className="w-full rounded-md border-stone-600 bg-stone-900 px-3 py-1.5 text-sm text-stone-400"
            />
          </div>
        </div>

        <div>
          <div className="mb-1 text-sm font-medium text-white">
            {intl.formatMessage(messages.templates)}
          </div>
          <div className="max-h-48 divide-y divide-stone-700 overflow-y-auto rounded-md bg-stone-900/40">
            {templates.map((template) => {
              const reason = exportDisabledReason({
                template,
                sets,
                currentSetUuid,
              });
              const checked = items.some((i) => i.templateId === template.id);
              return (
                <label
                  key={template.id}
                  className={`flex items-center gap-3 px-3 py-2 ${
                    reason ? 'opacity-50' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!!reason}
                    onChange={() => toggleTemplate(template.id)}
                    className="h-4 w-4 flex-shrink-0 rounded border-stone-600 text-orange-500 focus:ring-orange-500"
                  />
                  <span className="min-w-0 flex-1 truncate text-white">
                    {template.name}
                  </span>
                  {reason && (
                    <span className="flex-shrink-0 text-xs text-stone-400">
                      {reason.kind === 'builtIn'
                        ? intl.formatMessage(messages.builtIn)
                        : intl.formatMessage(messages.alreadyInSet, {
                            set: reason.setName,
                          })}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </div>

        {items.length > 0 && (
          <div>
            <div className="mb-1 text-sm font-medium text-white">
              {intl.formatMessage(messages.order)}
            </div>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={items.map((i) => i.templateId)}
                strategy={verticalListSortingStrategy}
              >
                <div className="flex flex-col gap-2">
                  {items.map((item) => (
                    <SortableRow
                      key={item.templateId}
                      item={item}
                      name={nameById.get(item.templateId) ?? ''}
                      onChange={(next) => {
                        touchedRef.current.add(next.templateId);
                        setItems((prev) =>
                          prev.map((i) =>
                            i.templateId === next.templateId ? next : i
                          )
                        );
                      }}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        )}

        {fonts.length > 0 && (
          <div>
            <div className="text-sm font-medium text-white">
              {intl.formatMessage(messages.fontsUsed)}
            </div>
            <div className="text-stone-300">{fonts.join(', ')}</div>
            <div className="text-xs text-stone-400">
              {intl.formatMessage(messages.fontsHelp)}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};

export default ExportSetDialog;
