// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  config: {
    libraryId: '2',
    libraryName: 'Shows',
    mediaType: 'show',
    enabledOverlays: [{ templateId: 1, enabled: true, layerOrder: 0 }],
    fullSyncTargets: undefined as string[] | undefined,
    quickSyncTargets: undefined as string[] | undefined,
    layerOverrides: undefined as object[] | undefined,
    enableMaintainerrSeasonOverlays: undefined as boolean | undefined,
  },
  templates: [
    { id: 1, name: 'Main overlay', type: 'custom', tags: ['target:main'] },
  ],
  configLoaded: true,
  fetch: vi.fn(),
  dragEnd: undefined as undefined | ((event: object) => void),
}));

vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  DndContext: ({
    children,
    onDragEnd,
  }: {
    children: React.ReactNode;
    onDragEnd: (event: object) => void;
  }) => {
    mocks.dragEnd = onDragEnd;
    return React.createElement(React.Fragment, null, children);
  },
}));
vi.mock('swr', () => ({
  default: (url: string) => ({
    data:
      url === '/api/v1/overlay-templates'
        ? { templates: mocks.templates }
        : url?.startsWith('/api/v1/overlay-library-configs/')
        ? mocks.configLoaded
          ? mocks.config
          : undefined
        : {},
  }),
  mutate: vi.fn(),
}));
vi.mock('react-intl', () => ({
  defineMessages: (messages: unknown) => messages,
  useIntl: () => ({
    formatMessage: (message: string, values: Record<string, string> = {}) =>
      message.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? key),
  }),
}));
vi.mock('@app/components/Common/Modal', () => ({
  default: ({
    children,
    onOk,
  }: {
    children: React.ReactNode;
    onOk: () => void;
  }) =>
    React.createElement(
      'div',
      null,
      children,
      React.createElement('button', { onClick: onOk }, 'Save Configuration')
    ),
}));
vi.mock('@app/components/OverlayEditor/types', () => ({
  AVAILABLE_VARIABLES: {},
}));

import LibraryDetailConfigView from './LibraryDetailConfigView';

describe('library overlay scope controls', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', mocks.fetch.mockResolvedValue({ ok: true }));
    mocks.configLoaded = true;
    mocks.config.fullSyncTargets = undefined;
    mocks.config.quickSyncTargets = undefined;
    mocks.config.layerOverrides = undefined;
    mocks.config.enableMaintainerrSeasonOverlays = undefined;
    mocks.config.enabledOverlays = [
      { templateId: 1, enabled: true, layerOrder: 0 },
    ];
    mocks.templates = [
      { id: 1, name: 'Main overlay', type: 'custom', tags: ['target:main'] },
    ];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const render = async (libraryType: 'movie' | 'show' = 'show') => {
    await act(async () =>
      root.render(
        React.createElement(LibraryDetailConfigView, {
          isOpen: true,
          onClose: vi.fn(),
          libraryId: '2',
          libraryName: 'Library',
          libraryType,
        })
      )
    );
  };
  const row = (label: string) =>
    Array.from(container.querySelectorAll('span')).find(
      (span) => span.textContent === label
    )?.parentElement;
  const checkboxes = (label: string) =>
    Array.from(
      row(label)?.querySelectorAll<HTMLInputElement>('input[type=checkbox]') ??
        []
    );
  const save = async () => {
    const button = Array.from(container.querySelectorAll('button')).find(
      (item) => item.textContent === 'Save Configuration'
    );
    if (!button) throw new Error('Save Configuration button is missing');
    await act(async () => button.click());
    const request = mocks.fetch.mock.calls.find(
      ([url]) => url === '/api/v1/overlay-library-configs/2'
    );
    if (!request) throw new Error('Library configuration was not saved');
    return JSON.parse(request[1].body);
  };

  it('shows all TV target rows but defaults both jobs to main only', async () => {
    await render();
    expect(checkboxes('Show posters').map((input) => input.checked)).toEqual([
      true,
      true,
    ]);
    expect(checkboxes('Season posters').map((input) => input.checked)).toEqual([
      false,
      false,
    ]);
    expect(checkboxes('Episode cards').map((input) => input.checked)).toEqual([
      false,
      false,
    ]);
    expect(container.textContent).not.toContain('No enabled template for:');
  });

  it('shows only movie posters for a movie library', async () => {
    await render('movie');
    expect(checkboxes('Movie posters')).toHaveLength(2);
    expect(row('Season posters')).toBeUndefined();
    expect(row('Episode cards')).toBeUndefined();
  });

  it('lets users opt in, warns about missing full-sync templates, and saves the choices', async () => {
    await render();
    await act(async () => checkboxes('Episode cards')[0].click());
    expect(container.textContent).toContain('Episode cards (Full sync)');
    await act(async () => checkboxes('Season posters')[1].click());
    expect(container.textContent).toContain(
      'Season posters (Quick sync / Posterizarr callbacks)'
    );
    const saved = await save();
    expect(saved.fullSyncTargets).toEqual(['main', 'episode']);
    expect(saved.quickSyncTargets).toEqual(['main', 'season']);
  });

  it('lets users untick previously saved child targets', async () => {
    mocks.config.fullSyncTargets = ['main', 'season', 'episode'];
    mocks.config.quickSyncTargets = ['episode'];
    await render();
    await act(async () => {
      checkboxes('Season posters')[0].click();
      checkboxes('Episode cards')[0].click();
      checkboxes('Episode cards')[1].click();
    });
    const saved = await save();
    expect(saved.fullSyncTargets).toEqual(['main']);
    expect(saved.quickSyncTargets).toEqual([]);
    expect(container.textContent).not.toContain('No enabled template for:');
  });

  it('does not warn when an enabled template covers the selected child target', async () => {
    mocks.templates[0].tags = ['target:episode'];
    mocks.config.fullSyncTargets = ['episode'];
    mocks.config.quickSyncTargets = ['episode'];
    await render();
    expect(checkboxes('Episode cards')[0].checked).toBe(true);
    expect(container.textContent).not.toContain('No enabled template for:');
  });

  it('saves a dragged order without changing the loaded config', async () => {
    mocks.config.enabledOverlays = [
      { templateId: 1, enabled: true, layerOrder: 1 },
      { templateId: 2, enabled: true, layerOrder: 0 },
    ];
    mocks.templates = [1, 2].map((id) => ({
      id,
      name: `Overlay ${id}`,
      type: 'custom',
      tags: ['target:main'],
    }));
    const loaded = structuredClone(mocks.config.enabledOverlays);
    await render();
    await act(async () =>
      mocks.dragEnd?.({ active: { id: 1 }, over: { id: 2 } })
    );

    expect((await save()).enabledOverlays).toEqual([
      { templateId: 1, enabled: true, layerOrder: 0 },
      { templateId: 2, enabled: true, layerOrder: 1 },
    ]);
    expect(mocks.config.enabledOverlays).toEqual(loaded);
  });

  describe('layer overrides', () => {
    const button = (label: string) => {
      const found = Array.from(
        container.querySelectorAll<HTMLButtonElement>('button[aria-label]')
      ).find((item) => item.getAttribute('aria-label')?.startsWith(label));
      if (!found) throw new Error(`No button "${label}"`);
      return found;
    };
    const click = (label: string) => act(async () => button(label).click());
    const state = (target: string) =>
      button(`Main overlay, ${target}`)
        .getAttribute('aria-label')
        ?.split(': ')[1];
    // The last field is always the empty row's
    const search = async (text: string, row = -1) => {
      const input = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[role=combobox]')
      ).at(row);
      if (!input) throw new Error('No layer field');
      await act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value'
        )?.set?.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      return input;
    };
    const options = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role=option]'));
    const choose = async (text: string) => {
      const option = options().find((o) => o.textContent?.includes(text));
      if (!option) throw new Error(`No option "${text}"`);
      await act(async () => option.click());
    };

    beforeEach(() => {
      mocks.templates.push(
        {
          id: 2,
          name: 'Season badge',
          type: 'custom',
          tags: ['target:season'],
        },
        { id: 3, name: 'Spare badge', type: 'custom', tags: ['target:main'] }
      );
      mocks.config.enabledOverlays.push({
        templateId: 2,
        enabled: true,
        layerOrder: 1,
      });
      mocks.config.fullSyncTargets = ['main', 'season', 'episode'];
    });

    it('is hidden for a movie library, which has one target', async () => {
      await render('movie');
      expect(container.textContent).not.toContain('Layer overrides');
    });

    it('adds a layer by typing part of its name, then cycles a target', async () => {
      await render();
      await search('OVERL');
      expect(options().map((o) => o.textContent)).toEqual([
        'Main overlayMain',
        expect.stringContaining('Not seeing your layer?'),
      ]);
      await choose('Main overlay');
      // Its layer has a row now, so only the last line is left
      await search('overl');
      expect(options()).toHaveLength(1);

      expect(state('Show')).toBe('Template default (on)');
      expect(state('Season')).toBe('Template default (off)');
      const seen: (string | undefined)[] = [];
      for (const target of ['Show', 'Show', 'Show', 'Season', 'Season']) {
        await click(`Main overlay, ${target}`);
        seen.push(state(target));
      }
      expect(seen).toEqual([
        'Off for this library',
        'On for this library',
        'Template default (on)',
        'On for this library',
        'Off for this library',
      ]);
      // Only what isn't Default is saved, and the empty row is ignored
      expect((await save()).layerOverrides).toEqual([
        { templateId: 1, targets: { season: 'off' } },
      ]);
    });

    it('offers layers that are not enabled on request, keeping what was typed', async () => {
      await render();
      await search('badge');
      expect(options()).toHaveLength(2);
      await choose('Not seeing your layer?');
      expect(options().map((o) => o.textContent)).toEqual([
        'Season badgeSeason',
        'Spare badgeMainNot enabled',
        expect.stringContaining('Hide them'),
      ]);
      await choose('Spare badge');
      expect(button('Spare badge, Show').getAttribute('aria-disabled')).toBe(
        'true'
      );
    });

    it('leaves overrides out of a save made before the config loads', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { main: 'off' } },
      ];
      mocks.configLoaded = false;
      await render();
      expect(container.textContent).not.toContain('Layer overrides');
      expect(await save()).not.toHaveProperty('layerOverrides');

      mocks.fetch.mockClear();
      mocks.configLoaded = true;
      await render();
      await search('season');
      await choose('Season badge');
      await click('Season badge, Season');
      expect((await save()).layerOverrides).toEqual([
        { templateId: 1, targets: { main: 'off' } },
        { templateId: 2, targets: { season: 'off' } },
      ]);
    });

    it('follows a config that changed elsewhere, even after an edit', async () => {
      const refresh = async (main: 'on' | 'off') => {
        mocks.config = {
          ...mocks.config,
          layerOverrides: [{ templateId: 1, targets: { main } }],
        };
        await render();
      };
      await refresh('off');
      await refresh('on');
      expect(state('Show')).toBe('On for this library');
      expect(await save()).not.toHaveProperty('layerOverrides');

      mocks.fetch.mockClear();
      await click('Main overlay, Season');
      await refresh('off');
      expect(state('Show')).toBe('Off for this library');
      expect(state('Season')).toBe('Template default (off)');
      expect(await save()).not.toHaveProperty('layerOverrides');
    });

    it('shows a stored row that has no targets as following the template', async () => {
      mocks.config.layerOverrides = [{ templateId: 1 }];
      await render();
      expect(state('Show')).toBe('Template default (on)');
    });

    it('keeps the layer field when the dialog renders again', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { main: 'off' } },
      ];
      await render();
      const input = await search('badge', 0);
      await render();
      expect(document.activeElement).toBe(input);
    });

    it('marks a removed row, and undo brings back only the layer', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { main: 'off' } },
      ];
      await render();
      await click('Remove Main overlay');
      expect(container.textContent).toContain('Highlighted rows');
      expect((await save()).layerOverrides).toEqual([]);

      mocks.fetch.mockClear();
      await click('Main overlay, Season');
      await click('Undo removing Main overlay');
      expect(container.textContent).not.toContain('Highlighted rows');
      expect((await save()).layerOverrides).toEqual([
        { templateId: 1, targets: { main: 'off', season: 'on' } },
      ]);
    });

    it('replaces a removed row when its layer is picked again', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { main: 'off' } },
      ];
      await render();
      await click('Remove Main overlay');
      await search('main');
      await choose('Main overlay');
      expect(container.textContent).not.toContain('Highlighted rows');
      await click('Main overlay, Season');
      expect((await save()).layerOverrides).toEqual([
        { templateId: 1, targets: { season: 'on' } },
      ]);
    });

    it('leaves the row alone when Tab moves on from an open list', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { main: 'off' } },
      ];
      await render();
      const input = await search('badge', 0);
      const tab = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      await act(async () => input.dispatchEvent(tab));
      expect(tab.defaultPrevented).toBe(false);
      expect(state('Show')).toBe('Off for this library');
    });

    it('changes the layer of a row, keeping its targets', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { main: 'off' } },
      ];
      await render();
      await search('badge', 0);
      await choose('Season badge');
      expect(options()).toHaveLength(0);
      expect(() => state('Show')).toThrow('No button');

      // The layer it replaced can be picked again
      await search('main');
      expect(options()[0].textContent).toBe('Main overlayMain');
      expect((await save()).layerOverrides).toEqual([
        { templateId: 2, targets: { main: 'off' } },
      ]);
    });

    it('greys a target neither sync visits, unless the season countdown does', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { main: 'off' } },
      ];
      mocks.config.fullSyncTargets = [];
      mocks.config.quickSyncTargets = ['main'];
      mocks.config.enableMaintainerrSeasonOverlays = true;
      await render();
      for (const target of ['Show', 'Season', 'Episode']) {
        await click(`Main overlay, ${target}`);
      }
      expect(state('Episode')).toContain('Episode is off in Sync scope');
      expect((await save()).layerOverrides).toEqual([
        { templateId: 1, targets: { main: 'on', season: 'on' } },
      ]);
    });

    it('says that only countdown layers draw on seasons outside Sync scope', async () => {
      mocks.config.layerOverrides = [
        { templateId: 1, targets: { season: 'on' } },
      ];
      mocks.config.fullSyncTargets = ['main'];
      mocks.config.enableMaintainerrSeasonOverlays = true;
      await render();
      expect(state('Season')).toBe(
        'On for this library. Season is off in Sync scope, so only countdown layers draw'
      );
      expect(button('Main overlay, Season').getAttribute('aria-disabled')).toBe(
        'false'
      );
      await click('Main overlay, Season');
      expect(state('Season')).toBe('Off for this library');
      await click('Main overlay, Season');
      expect(state('Season')).toBe(
        'Template default (off). Season is off in Sync scope, so only countdown layers draw'
      );

      await act(async () => checkboxes('Season posters')[1].click());
      expect(state('Season')).toBe('Template default (off)');

      mocks.config = {
        ...mocks.config,
        enableMaintainerrSeasonOverlays: false,
      };
      await render();
      expect(state('Season')).toBe(
        'On for this library. Season is off in Sync scope'
      );
    });

    it('counts overrides in the missing layer warning and the preview', async () => {
      mocks.config.layerOverrides = [
        { templateId: 2, targets: { main: 'on', season: 'off' } },
      ];
      await render();
      expect(container.textContent).toContain('Season posters (Full sync)');
      expect(container.textContent).not.toContain('Show posters (');

      const previewed = async () => {
        mocks.fetch.mockClear();
        await act(async () => vi.advanceTimersByTime(300));
        return mocks.fetch.mock.calls.map(
          ([, { body }]) => JSON.parse(body).layerOverrides
        );
      };
      expect(await previewed()).toEqual([
        [{ templateId: 2, targets: { main: 'on' } }],
      ]);
      await click('Season badge, Show');
      expect(await previewed()).toEqual([
        [{ templateId: 2, targets: { main: 'off' } }],
      ]);
      // Only show posters are previewed
      await click('Season badge, Season');
      expect(await previewed()).toEqual([]);
    });
  });
});
