import type { PageWaterfallProps } from './PageWaterfall';
import { normalizeWaterfallRange } from './waterfall-layout';
import { sameWaterfallRef } from './waterfall-presentation';

/** DOM lifetime/current-props lease, not a second interaction store. */
export interface WaterfallViewLease { current: PageWaterfallProps | null }

export function controlledWaterfallActions(props: PageWaterfallProps, lease: WaterfallViewLease, modelKey: string): PageWaterfallProps {
  const current = () => {
    const owner = lease.current;
    return owner?.expanded && owner.canInteract && owner.model?.modelKey === modelKey
      && owner.interaction.modelKey === modelKey ? owner : null;
  };
  return {
    ...props,
    onModeChange: (mode) => {
      const owner = current();
      if (owner?.model?.capabilities[mode].available) owner.onModeChange(mode);
    },
    onBrush: (brush, phase) => {
      const owner = current();
      if (owner === null || (brush !== null && brush.modelKey !== modelKey)) return;
      const range = brush === null ? null : normalizeWaterfallRange(brush.range, owner.model!.domain);
      if (brush !== null && range === null) return;
      owner.onBrush(range === null ? null : { modelKey, range }, phase);
    },
    onCursorChange: (key, id) => {
      const owner = current();
      if (owner !== null && key === modelKey && (id === undefined || owner.model!.spans.some((span) => span.id === id))) owner.onCursorChange(key, id);
    },
    onActivateRecord: (key, ref) => {
      const owner = current();
      if (owner !== null && key === modelKey && owner.model!.nodes.some((node) => sameWaterfallRef(node.ref, ref))) owner.onActivateRecord(key, ref);
    },
  };
}
