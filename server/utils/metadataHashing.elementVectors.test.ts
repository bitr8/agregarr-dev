import type {
  ApplicationCondition,
  OverlayElement,
  OverlayTemplateData,
} from '@server/entity/OverlayTemplate';
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_HASHED_FIELDS,
  buildElementVectors,
  calculateOverlayInputHash,
} from './metadataHashing';

const daysCondition: ApplicationCondition = {
  sections: [
    {
      rules: [{ field: 'daysSinceAdded', operator: 'lte', value: 7 }],
    },
  ],
} as ApplicationCondition;

const tile = (condition?: ApplicationCondition): OverlayElement => ({
  id: 't1',
  layerOrder: 0,
  type: 'tile',
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  condition,
  properties: { fillColor: '#000', fillOpacity: 100 },
});

const variable = (field: string): OverlayElement => ({
  id: 'v1',
  layerOrder: 1,
  type: 'variable',
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  properties: {
    segments: [{ type: 'variable', field }],
    fontSize: 10,
    fontFamily: 'x',
    fontWeight: 'normal',
    fontStyle: 'normal',
    color: '#fff',
    textAlign: 'left',
  },
});

const template = (elements: OverlayElement[]): OverlayTemplateData => ({
  width: 1000,
  height: 1500,
  elements,
});

const conditionalVariable = (
  field: string,
  condition: ApplicationCondition
): OverlayElement => ({ ...variable(field), id: 'v2', condition });

// Mirrors the call site in OverlayLibraryService.
const hash = (elements: OverlayElement[], context: Record<string, unknown>) => {
  const data = template(elements);
  return calculateOverlayInputHash({
    templateIds: [1],
    templateData: [data],
    usedFields: new Set(ALWAYS_HASHED_FIELDS),
    context,
    elementVectors: buildElementVectors(
      [{ id: 1, templateData: data }],
      context
    ),
  });
};

const flagCondition: ApplicationCondition = {
  sections: [{ rules: [{ field: 'flag', operator: 'eq', value: true }] }],
} as ApplicationCondition;

describe('element vectors in the overlay hash', () => {
  const base = { mediaType: 'movie', isPlaceholder: false };

  it('ignores a condition-only field while the outcome is unchanged', () => {
    const els = [tile(daysCondition)];
    expect(hash(els, { ...base, daysSinceAdded: 30 })).toBe(
      hash(els, { ...base, daysSinceAdded: 31 })
    );
    expect(hash(els, { ...base, daysSinceAdded: 3 })).toBe(
      hash(els, { ...base, daysSinceAdded: 4 })
    );
  });

  it('changes when the condition flips', () => {
    const els = [tile(daysCondition)];
    expect(hash(els, { ...base, daysSinceAdded: 7 })).not.toBe(
      hash(els, { ...base, daysSinceAdded: 8 })
    );
  });

  it('keeps the raw value when the field is also drawn', () => {
    const els = [tile(daysCondition), variable('daysSinceAdded')];
    expect(hash(els, { ...base, daysSinceAdded: 30 })).not.toBe(
      hash(els, { ...base, daysSinceAdded: 31 })
    );
  });

  it('ignores drawn fields of a hidden element, hashes them once visible', () => {
    const els = [conditionalVariable('imdbRating', flagCondition)];
    expect(hash(els, { ...base, flag: false, imdbRating: 7 })).toBe(
      hash(els, { ...base, flag: false, imdbRating: 8 })
    );
    expect(hash(els, { ...base, flag: true, imdbRating: 7 })).not.toBe(
      hash(els, { ...base, flag: true, imdbRating: 8 })
    );
  });

  it('captures a visible variable going null (template skip) but not a hidden one', () => {
    const visible = [variable('imdbRating')];
    expect(hash(visible, { ...base, imdbRating: 7 })).not.toBe(
      hash(visible, { ...base, imdbRating: null })
    );
    const hidden = [conditionalVariable('imdbRating', flagCondition)];
    expect(hash(hidden, { ...base, flag: false, imdbRating: 7 })).toBe(
      hash(hidden, { ...base, flag: false, imdbRating: null })
    );
  });

  it('hashes the whole context for an unknown element type', () => {
    const odd = { ...tile(), type: 'future' } as unknown as OverlayElement;
    expect(hash([odd], { ...base, anything: 1 })).not.toBe(
      hash([odd], { ...base, anything: 2 })
    );
  });

  it('orders vectors by template id', () => {
    const a = template([tile(daysCondition)]);
    const b = template([tile()]);
    const ctx = { ...base, daysSinceAdded: 100 };
    expect(
      buildElementVectors(
        [
          { id: 2, templateData: b },
          { id: 1, templateData: a },
        ],
        ctx
      )
    ).toEqual([[{ visible: false }], []]);
  });
});
