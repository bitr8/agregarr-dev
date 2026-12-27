import type {
  CollectionFormConfig,
  FranchiseOverrides,
} from '@app/types/collections';
import { saveIndividualConfigs } from '@app/utils/collections/apiHandlers';
import axios from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('axios', () => ({ default: { put: vi.fn(async () => ({})) } }));

const config = (extra: { franchiseOverrides?: FranchiseOverrides | null }) =>
  ({
    id: 'cfg-1',
    name: '{franchiseName}',
    type: 'tmdb',
    subtype: 'auto_franchise',
    libraryId: '4',
    libraryName: 'Movies',
    visibilityConfig: {},
    ...extra,
  } as CollectionFormConfig);

const sentBody = () => vi.mocked(axios.put).mock.calls[0][1] as object;

describe('saving franchise movie changes', () => {
  beforeEach(() => vi.mocked(axios.put).mockClear());

  it('sends the per-franchise changes with the settings', async () => {
    await saveIndividualConfigs([
      config({
        franchiseOverrides: { '9888': { include: [1196012], exclude: [9497] } },
      }),
    ]);

    expect(axios.put).toHaveBeenCalledWith(
      '/api/v1/collections/cfg-1/settings',
      expect.anything()
    );
    expect(sentBody()).toMatchObject({
      franchiseOverrides: { '9888': { include: [1196012], exclude: [9497] } },
    });
  });

  it('sends null so the last change can be cleared', async () => {
    await saveIndividualConfigs([config({ franchiseOverrides: null })]);

    expect(sentBody()).toMatchObject({ franchiseOverrides: null });
  });

  it('leaves the field out when the form has no changes to send', async () => {
    await saveIndividualConfigs([config({})]);

    expect('franchiseOverrides' in sentBody()).toBe(false);
  });
});
