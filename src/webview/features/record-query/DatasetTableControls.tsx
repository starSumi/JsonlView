import type React from 'react';
import type { DatasetTableLens } from './use-dataset-table';

export interface DatasetTableControlsProps extends Pick<DatasetTableLens, 'eligible' | 'enabled' | 'disabled'> {
  onEnabledChange: (enabled: boolean) => void;
  displayMode: 'table' | 'conversation';
  onDisplayModeChange: (mode: 'table' | 'conversation') => void;
}

export function DatasetTableControls({ eligible, enabled, disabled, onEnabledChange, displayMode, onDisplayModeChange }:
  DatasetTableControlsProps): React.JSX.Element | null {
  if (!eligible) return null;
  return <fieldset className="dataset-table-controls" aria-label="Dataset table presentation">
    <button type="button" aria-label="Dataset Table" aria-pressed={enabled} disabled={disabled}
      title="Inspect bounded dataset observations for the current result page"
      onClick={() => onEnabledChange(!enabled)}>Dataset Table</button>
    {enabled ? <fieldset className="display-mode-switch" aria-label="Dataset record display">
      <button type="button" aria-pressed={displayMode === 'table'} disabled={disabled}
        onClick={() => onDisplayModeChange('table')}>Table</button>
      <button type="button" aria-pressed={displayMode === 'conversation'} disabled={disabled}
        onClick={() => onDisplayModeChange('conversation')}>Conversation</button>
    </fieldset> : null}
  </fieldset>;
}
