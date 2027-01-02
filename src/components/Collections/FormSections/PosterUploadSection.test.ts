import PosterUploadSection from '@app/components/Collections/FormSections/PosterUploadSection';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-intl', () => ({
  defineMessages: (m: unknown) => m,
  useIntl: () => ({ formatMessage: (m: string) => m }),
}));
vi.mock('swr', () => ({ default: () => ({ data: undefined }) }));
vi.mock(
  '@app/components/Collections/FormSections/PosterSelectionPopover',
  () => ({ default: () => null })
);

const render = (kind: Record<string, string | undefined>) =>
  renderToStaticMarkup(
    createElement(PosterUploadSection, {
      values: {
        ...kind,
        autoPoster: false,
        customPoster: { 'lib-1': 'saved.jpg' },
      } as never,
      setFieldValue: () => undefined,
      addToast: () => undefined,
      libraries: [{ key: 'lib-1', name: 'Movies', type: 'movie' }],
      selectedLibraryIds: ['lib-1'],
    })
  );

describe('PosterUploadSection manual upload slots', () => {
  it.each([{ collectionType: 'pre_existing' }, { configType: 'preExisting' }])(
    'hides them for an imported collection (%o)',
    (kind) => {
      const html = render(kind);

      expect(html).not.toContain('Movies');
      expect(html).not.toContain('saved.jpg');
      expect(html).not.toContain('Upload custom poster images');
      expect(html).not.toContain('Uncheck to manually upload');
      expect(html).toContain('id="autoPoster"');
      expect(html).toContain('id="applyOverlaysDuringSync"');
    }
  );

  it('keeps them for a regular collection', () => {
    const html = render({ collectionType: 'agregarr_created' });

    expect(html).toContain('Movies');
    expect(html).toContain('/api/v1/collections/poster/saved.jpg');
    expect(html).toContain('Uncheck to manually upload');
  });
});
