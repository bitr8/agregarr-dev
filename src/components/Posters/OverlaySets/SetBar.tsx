import Button from '@app/components/Common/Button';
import { useIntl } from 'react-intl';
import type { OverlaySetSummary } from './api';
import messages from './messages';

interface SetBarProps {
  set: OverlaySetSummary;
  onApply: () => void;
  onExport: () => void;
  onExportAsNew: () => void;
  onImportNewer: () => void;
  importDisabled?: boolean;
  onRemove: () => void;
}

const SetBar: React.FC<SetBarProps> = ({
  set,
  onApply,
  onExport,
  onExportAsNew,
  onImportNewer,
  importDisabled = false,
  onRemove,
}) => {
  const intl = useIntl();
  const heading =
    intl.formatMessage(messages.setBarHeading, {
      set: set.name,
      revision: set.revision,
      count: set.memberCount,
    }) +
    (set.editedCount > 0
      ? intl.formatMessage(messages.setBarEdited, { count: set.editedCount })
      : '');

  return (
    <div className="mb-4 rounded-lg bg-stone-800 p-4">
      <div className="mb-3 text-sm font-semibold text-white">{heading}</div>
      <div className="flex flex-wrap gap-2">
        <Button buttonType="primary" buttonSize="sm" onClick={onApply}>
          {intl.formatMessage(messages.applyToLibrary)}
        </Button>
        <Button buttonType="ghost" buttonSize="sm" onClick={onExport}>
          {intl.formatMessage(messages.exportSet)}
        </Button>
        <Button buttonType="ghost" buttonSize="sm" onClick={onExportAsNew}>
          {intl.formatMessage(messages.exportAsNewSet)}
        </Button>
        <Button
          buttonType="ghost"
          buttonSize="sm"
          disabled={importDisabled}
          onClick={onImportNewer}
        >
          {intl.formatMessage(messages.importNewer)}
        </Button>
        <Button buttonType="ghost" buttonSize="sm" onClick={onRemove}>
          {intl.formatMessage(messages.removeSetButton)}
        </Button>
      </div>
    </div>
  );
};

export default SetBar;
