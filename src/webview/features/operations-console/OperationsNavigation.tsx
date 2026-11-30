import React, { useRef } from 'react';
import { nextOperationsTab, OPERATIONS_SECTIONS, type OperationsNavigationProps, type OperationsTab } from './operations-console-model';

/** Controlled navigation for the shell's left command surface; no Host effects. */
export function OperationsNavigation({ section, onSectionChange, idPrefix = 'operations' }: OperationsNavigationProps): React.JSX.Element {
  const tabs = useRef<Partial<Record<OperationsTab, HTMLButtonElement | null>>>({});
  const selectWithKeyboard = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = nextOperationsTab(section, event.key);
    if (next === undefined) return;
    event.preventDefault();
    onSectionChange(next);
    tabs.current[next]?.focus({ preventScroll: true });
  };
  return <div className="operations-console__navigation jv-scroll-pane" role="tablist"
    aria-label="Operations sections" aria-orientation="vertical">
    {OPERATIONS_SECTIONS.map(item => <button key={item.id} type="button" role="tab"
      id={`${idPrefix}-tab-${item.id}`} aria-controls={`${idPrefix}-panel-${item.id}`}
      aria-selected={section === item.id} tabIndex={section === item.id ? 0 : -1}
      ref={element => { tabs.current[item.id] = element; }}
      onClick={() => onSectionChange(item.id)} onKeyDown={selectWithKeyboard}>{item.label}</button>)}
  </div>;
}
