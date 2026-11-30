import type { TemporaryPreviewStatus } from '@shared/types';
import type { StudioUiPort } from './StudioDrawers';
import { StudioMaterialContext } from './StudioMaterialHistory';
import { StudioSourceContext } from './StudioSourceContext';

export function StudioReaderSourceContext({ studio, temporary, onSaveTemporary, onOpenHistory }: {
  studio: StudioUiPort; temporary: TemporaryPreviewStatus | undefined;
  onSaveTemporary(): void; onOpenHistory(): void;
}): React.JSX.Element | null {
  const material = studio.materialContext;
  if (material) return <StudioMaterialContext material={material} busy={studio.materialSaving ?? false}
    onSaveAs={() => studio.onSaveMaterialCopy?.(material)} onOpenHistory={onOpenHistory} />;
  if (studio.sourceContext !== undefined) return <>{studio.sourceContext}</>;
  return temporary ? <StudioSourceContext status={temporary} onSaveAs={onSaveTemporary} onOpenHistory={onOpenHistory} /> : null;
}
