import { expect, it } from 'vitest';
import { clearNulledFields } from './clearNulledFields';

it('drops a clearable field the client sent as null', () => {
  const merged = { name: 'A', minimumYear: null, maxItems: 30 };
  const result = clearNulledFields(merged, { minimumYear: null });
  expect('minimumYear' in result).toBe(false);
  expect(result.maxItems).toBe(30);
});

it('leaves fields alone when the body did not send null', () => {
  const merged = { minimumYear: 2000 };
  expect(clearNulledFields(merged, {})).toEqual({ minimumYear: 2000 });
});

it('ignores null on fields outside the clearable list', () => {
  const merged = { customPoster: null };
  expect(clearNulledFields(merged, { customPoster: null })).toEqual(merged);
});
