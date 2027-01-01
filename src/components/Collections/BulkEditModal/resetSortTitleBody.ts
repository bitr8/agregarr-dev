import type {
  CollectionFormConfig,
  PreExistingCollectionConfig,
} from '@app/types/collections';
import { withoutLibrarySelection } from '@app/utils/collections/linkingHandlers';

export const collectionSortTitleResetBody = (config: CollectionFormConfig) => ({
  ...withoutLibrarySelection(config),
  isActive: undefined,
  missing: undefined,
  sortTitleOverride: '',
  groupSortTitleOptIn: false,
});

export const preExistingSortTitleResetBody = (
  row: PreExistingCollectionConfig
) => {
  if (!row.collectionRatingKey || row.excludeFromOrdering) return undefined;
  return {
    ...row,
    isActive: undefined,
    collectionType: undefined,
    missing: undefined,
    excludeFromOrdering: undefined,
    resetSortTitle: true,
  };
};
