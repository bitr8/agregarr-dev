import Tooltip from '@app/components/Common/Tooltip';
import { ArrowUturnLeftIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { CheckIcon, MinusIcon } from '@heroicons/react/24/solid';
import type {
  LayerOverride,
  LayerOverrideState,
} from '@server/lib/overlays/layerOverrides';
import {
  getOverlayTargets,
  targetsArtwork,
  type OverlayArtworkTarget,
} from '@server/lib/overlays/overlayTargets';
import { useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import Select from 'react-select';

const messages = defineMessages({
  layerOverrides: 'Layer overrides',
  layerOverridesDescription:
    "Change where a layer draws in this library only. Each target follows the layer's template until you set it here.",
  layer: 'Layer',
  showColumn: 'Show',
  mainTarget: 'Main',
  seasonTarget: 'Season',
  episodeTarget: 'Episode',
  layerPlaceholder: 'Type a layer name...',
  notEnabled: 'Not enabled',
  includeDisabled:
    'Not seeing your layer? Enable it in the list above, or <link>include layers that are not enabled</link>.',
  hideDisabled:
    'Layers that are not enabled are shown greyed out. <link>Hide them</link>',
  defaultOn: 'Template default (on)',
  defaultOff: 'Template default (off)',
  on: 'On for this library',
  off: 'Off for this library',
  outOfScope: '{state}. {target} is off in Sync scope',
  countdownOnly:
    '{state}. {target} is off in Sync scope, so only countdown layers draw',
  targetControl: '{layer}, {target}: {state}',
  removeOverride: 'Remove {layer}',
  undoRemoveOverride: 'Undo removing {layer}',
  removedNote: 'Highlighted rows will be removed when you save.',
});

const TAG_LABELS = {
  main: messages.mainTarget,
  season: messages.seasonTarget,
  episode: messages.episodeTarget,
};
const COLUMN_LABELS = { ...TAG_LABELS, main: messages.showColumn };

interface Layer {
  id: number;
  name: string;
  tags?: string[];
}

export interface OverrideRow extends LayerOverride {
  key: number;
  /** Highlighted, and left out of the next save. */
  removed?: boolean;
}

let nextKey = 0;

export const toOverrideRows = (
  overrides: readonly LayerOverride[] = []
): OverrideRow[] =>
  overrides.map(({ templateId, targets = {} }) => ({
    key: nextKey++,
    templateId,
    targets,
  }));

export const toLayerOverrides = (
  rows: readonly OverrideRow[]
): LayerOverride[] =>
  rows
    .filter((row) => !row.removed)
    .map(({ templateId, targets }) => ({ templateId, targets }));

/** Starts with the opposite of the default, so the first click always changes something. */
const nextState = (
  state: LayerOverrideState | undefined,
  defaultOn: boolean
): LayerOverrideState | undefined => {
  const [first, second] = defaultOn
    ? (['off', 'on'] as const)
    : (['on', 'off'] as const);
  return state === undefined ? first : state === first ? second : undefined;
};

/** Id of the list's last line, which shows or hides the layers that aren't enabled. */
const DISABLED_LAYERS_LINE = -1;

interface LayerFieldProps {
  picked?: Layer;
  layers: Layer[];
  isEnabled: (templateId: number) => boolean;
  onPick: (templateId: number) => void;
}

const LayerField = ({ picked, layers, isEnabled, onPick }: LayerFieldProps) => {
  const intl = useIntl();
  // Controlled, so the last line can keep the text and leave the list open
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [showDisabled, setShowDisabled] = useState(false);
  const quiet = picked && !open;
  const lastLine = showDisabled
    ? messages.hideDisabled
    : messages.includeDisabled;
  const options: Layer[] = [
    ...layers.filter((layer) => showDisabled || isEnabled(layer.id)),
    {
      id: DISABLED_LAYERS_LINE,
      // Read out by screen readers
      name: intl.formatMessage(lastLine, {
        link: (chunks: string[]) => chunks.join(''),
      }),
    },
  ];

  return (
    <Select<Layer>
      options={options}
      value={picked ?? null}
      getOptionValue={(layer) => String(layer.id)}
      getOptionLabel={(layer) => layer.name}
      filterOption={({ data, label }, input) =>
        data.id === DISABLED_LAYERS_LINE ||
        label.toLowerCase().includes(input.trim().toLowerCase())
      }
      inputValue={text}
      onInputChange={(value, { action }) => {
        if (action !== 'set-value') setText(value);
      }}
      onChange={(layer) => {
        if (!layer) return;
        if (layer.id === DISABLED_LAYERS_LINE) {
          setShowDisabled(!showDisabled);
          return;
        }
        setText('');
        setOpen(false);
        onPick(layer.id);
      }}
      menuIsOpen={open}
      onMenuOpen={() => setOpen(true)}
      onMenuClose={() => setOpen(false)}
      closeMenuOnSelect={false}
      blurInputOnSelect={false}
      // Tab moves on, or it would change the row's layer
      tabSelectsValue={false}
      formatOptionLabel={(layer, { context }) =>
        layer.id === DISABLED_LAYERS_LINE ? (
          <span className="text-xs text-stone-400">
            {intl.formatMessage(lastLine, {
              link: (chunks: React.ReactNode) => (
                <span className="text-orange-400 underline">{chunks}</span>
              ),
            })}
          </span>
        ) : (
          <span
            className={`flex w-full items-center gap-1.5 text-sm ${
              isEnabled(layer.id) ? '' : 'italic text-stone-400'
            } ${context === 'menu' ? 'flex-wrap' : ''}`}
          >
            <span className="truncate">{layer.name}</span>
            {context === 'menu' &&
              getOverlayTargets(layer.tags).map((target) => (
                <span
                  key={target}
                  className="rounded bg-stone-800 px-1.5 py-0.5 text-[10px] uppercase not-italic tracking-wide text-stone-400"
                >
                  {intl.formatMessage(TAG_LABELS[target])}
                </span>
              ))}
            {!isEnabled(layer.id) && (
              <span className="ml-auto flex-shrink-0 rounded border border-stone-500 px-1.5 py-0.5 text-[10px] uppercase not-italic tracking-wide">
                {intl.formatMessage(messages.notEnabled)}
              </span>
            )}
          </span>
        )
      }
      placeholder={intl.formatMessage(messages.layerPlaceholder)}
      aria-label={intl.formatMessage(messages.layer)}
      className="react-select-container"
      classNamePrefix="react-select"
      components={{ IndicatorSeparator: null }}
      // The dialog scrolls, which would cut the list off
      menuPortalTarget={document.body}
      menuPlacement="auto"
      classNames={{
        // A picked layer reads as text until it's hovered, focused or opened
        control: ({ isFocused }) =>
          quiet
            ? `group !cursor-pointer !bg-transparent hover:!bg-stone-700/50 ${
                isFocused ? '' : '!border-transparent'
              }`
            : '',
        dropdownIndicator: () =>
          quiet ? 'opacity-50 group-hover:opacity-100' : '',
        // Outside the container, the list needs its class for the app's styles
        menuPortal: () => 'react-select-container',
        option: () => 'before:!hidden',
      }}
      styles={{ menuPortal: (base) => ({ ...base, zIndex: 9999 }) }}
    />
  );
};

type TargetScope = 'in' | 'countdownOnly' | 'out';

interface TargetControlProps {
  layerName: string;
  targetName: string;
  state?: LayerOverrideState;
  defaultOn: boolean;
  scope: TargetScope;
  disabled: boolean;
  onChange: (state?: LayerOverrideState) => void;
}

const TargetControl = ({
  layerName,
  targetName,
  state,
  defaultOn,
  scope,
  disabled,
  onChange,
}: TargetControlProps) => {
  const intl = useIntl();
  const stateName = intl.formatMessage(
    state
      ? messages[state]
      : defaultOn
      ? messages.defaultOn
      : messages.defaultOff
  );
  // An explicit Off stops countdown layers too
  const description =
    scope === 'in' || (scope === 'countdownOnly' && state === 'off')
      ? stateName
      : intl.formatMessage(
          scope === 'out' ? messages.outOfScope : messages.countdownOnly,
          { state: stateName, target: targetName }
        );
  // Off has no icon
  const Icon = state === 'on' || defaultOn ? CheckIcon : MinusIcon;
  const inactive = disabled || scope === 'out';

  return (
    <Tooltip
      content={description}
      tooltipConfig={{
        followCursor: false,
        offset: [0, 6],
        placement: 'top',
        trigger: ['hover', 'focus'],
      }}
    >
      {/* Not `disabled`, which would also stop the tooltip that says why */}
      <button
        type="button"
        aria-disabled={inactive}
        aria-label={intl.formatMessage(messages.targetControl, {
          layer: layerName,
          target: targetName,
          state: description,
        })}
        onClick={() => !inactive && onChange(nextState(state, defaultOn))}
        className={`mx-auto flex h-6 w-6 items-center justify-center rounded-md border text-white focus:outline-none focus:ring-2 focus:ring-orange-500 focus:ring-offset-2 focus:ring-offset-stone-800 ${
          !state
            ? 'border-blue-500 bg-blue-500'
            : state === 'on'
            ? 'border-orange-600 bg-orange-600'
            : 'border-stone-600 bg-white'
        } ${inactive ? 'cursor-not-allowed opacity-30' : ''}`}
      >
        {state !== 'off' && <Icon className="h-4 w-4 stroke-white stroke-2" />}
      </button>
    </Tooltip>
  );
};

interface LayerOverridesSectionProps {
  layers: Layer[];
  isEnabled: (templateId: number) => boolean;
  targets: OverlayArtworkTarget[];
  getScope: (target: OverlayArtworkTarget) => TargetScope;
  rows: OverrideRow[];
  onChange: (rows: OverrideRow[]) => void;
}

// On a phone the layer gets a line of its own, above its targets
const COLUMNS =
  'grid grid-cols-[repeat(3,minmax(0,1fr))_40px] items-center gap-y-3 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_64px_64px_64px_40px]';
const LAYER_CELL = 'col-span-full min-w-0 sm:col-span-1 sm:pr-4';

const LayerOverridesSection = ({
  layers,
  isEnabled,
  targets,
  getScope,
  rows,
  onChange,
}: LayerOverridesSectionProps) => {
  const intl = useIntl();
  const unusedLayers = layers.filter(
    ({ id }) => !rows.some((row) => row.templateId === id && !row.removed)
  );
  const update = (key: number, change: Partial<OverrideRow>) =>
    onChange(
      rows.map((row) => (row.key === key ? { ...row, ...change } : row))
    );
  // Picking a layer again replaces the row it was removed from
  const pick = (templateId: number, key?: number) => {
    const others = rows.filter(
      (row) => row.key === key || row.templateId !== templateId
    );
    onChange(
      key === undefined
        ? [...others, { key: nextKey++, templateId, targets: {} }]
        : others.map((row) =>
            row.key === key ? { ...row, templateId, removed: false } : row
          )
    );
  };

  return (
    <div className="mt-4 border-t border-stone-700 pt-4">
      <h3 className="text-sm font-semibold text-white">
        {intl.formatMessage(messages.layerOverrides)}
      </h3>
      <p className="mt-1 text-xs text-stone-400">
        {intl.formatMessage(messages.layerOverridesDescription)}
      </p>
      <div className="mt-3 rounded-md border border-stone-700">
        <div
          className={`${COLUMNS} rounded-t-md bg-stone-800 text-xs font-medium text-stone-300`}
        >
          <span className="hidden sm:block">
            {intl.formatMessage(messages.layer)}
          </span>
          {targets.map((target) => (
            <span
              key={target}
              className={`text-center ${
                getScope(target) === 'out' ? 'opacity-50' : ''
              }`}
            >
              {intl.formatMessage(COLUMN_LABELS[target])}
            </span>
          ))}
        </div>
        {rows.map((row) => {
          const { removed } = row;
          const layer = layers.find(({ id }) => id === row.templateId);
          if (!layer) return null;

          return (
            <div
              key={row.key}
              className={`${COLUMNS} border-t border-stone-700 text-sm ${
                removed ? 'bg-amber-500/20 shadow-[inset_3px_0_0_#f59e0b]' : ''
              }`}
            >
              <div className={LAYER_CELL}>
                <LayerField
                  picked={removed ? undefined : layer}
                  layers={unusedLayers}
                  isEnabled={isEnabled}
                  onPick={(templateId) => pick(templateId, row.key)}
                />
              </div>
              {targets.map((target) => (
                <TargetControl
                  key={target}
                  layerName={layer.name}
                  targetName={intl.formatMessage(COLUMN_LABELS[target])}
                  state={row.targets[target]}
                  defaultOn={targetsArtwork(layer.tags, target)}
                  scope={getScope(target)}
                  disabled={!isEnabled(layer.id)}
                  onChange={(state) =>
                    update(row.key, {
                      targets: { ...row.targets, [target]: state },
                    })
                  }
                />
              ))}
              <button
                type="button"
                aria-label={intl.formatMessage(
                  removed
                    ? messages.undoRemoveOverride
                    : messages.removeOverride,
                  { layer: layer.name }
                )}
                onClick={() => update(row.key, { removed: !removed })}
                className={`mx-auto rounded p-1 hover:bg-stone-700 hover:text-white ${
                  removed ? 'text-amber-300' : 'text-stone-400'
                }`}
              >
                {removed ? (
                  <ArrowUturnLeftIcon className="h-4 w-4" />
                ) : (
                  <XMarkIcon className="h-4 w-4" />
                )}
              </button>
            </div>
          );
        })}
        <div className={`${COLUMNS} border-t border-stone-700`}>
          <div className={LAYER_CELL}>
            <LayerField
              layers={unusedLayers}
              isEnabled={isEnabled}
              onPick={pick}
            />
          </div>
        </div>
      </div>
      <p
        role="status"
        className="mt-2 flex min-h-[1rem] items-center gap-1.5 text-xs text-amber-300"
      >
        {rows.some((row) => row.removed) && (
          <>
            <span className="h-3 w-3 rounded-sm bg-yellow-700" />
            {intl.formatMessage(messages.removedNote)}
          </>
        )}
      </p>
    </div>
  );
};

export default LayerOverridesSection;
