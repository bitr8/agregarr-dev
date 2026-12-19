import type { CollectionFormConfig } from '@app/types/collections';
import { withoutLibrarySelection } from '@app/utils/collections/linkingHandlers';

export const collectionSortTitleResetBody = (config: CollectionFormConfig) => ({
  ...withoutLibrarySelection(config),
  isActive: undefined,
  missing: undefined,
  sortTitleOverride: '',
  groupSortTitleOptIn: false,
});
