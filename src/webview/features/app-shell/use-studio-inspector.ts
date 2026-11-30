import React from 'react';
import { sameStudioReaderAddress, type StudioReaderAttached } from '@shared/contracts/studio-reader';
import type { StudioInspectorActions, StudioInspectorPresentation } from '@features/studio-reader/presentation';
import { DEFAULT_DETAIL_WIDTH } from '@features/detail-splitter';

export function useStudioInspector(reader: StudioReaderAttached | undefined,
  current: React.RefObject<StudioReaderAttached | undefined>, open: boolean, setOpen: (open: boolean) => void,
  visible: boolean, initialSession = true, initialWidth = DEFAULT_DETAIL_WIDTH, onSelectSession?: () => void) {
  const [sessionSelected, setSessionSelected] = React.useState(initialSession);
  const [width, setPreferredWidth] = React.useState(Number.isFinite(initialWidth) && initialWidth > 0 ? initialWidth : DEFAULT_DETAIL_WIDTH);
  const setWidth = React.useCallback((value: number) => { if (Number.isFinite(value) && value > 0) setPreferredWidth(Math.min(16_384, value)); }, []);
  const [recordHost, setRecordHost] = React.useState<HTMLElement | null>(null);
  const [tabsHost, setTabsHost] = React.useState<HTMLElement | null>(null);
  const [intent, setIntent] = React.useState(0);
  const registered = React.useRef<{ reader: StudioReaderAttached; actions: StudioInspectorActions } | undefined>(undefined);
  const close = React.useCallback(() => {
    setOpen(false);
    const owner = registered.current;
    if (owner && current.current && sameStudioReaderAddress(owner.reader, current.current)) owner.actions.close();
  }, [current, setOpen]);
  const show = React.useCallback(() => { setOpen(true); setIntent(value => value + 1); }, [setOpen]);
  const selectSession = React.useCallback(() => { setSessionSelected(true); onSelectSession?.(); }, [onSelectSession]);
  const showSession = React.useCallback(() => { setSessionSelected(true); show(); }, [show]);
  const selectRecord = React.useCallback(() => {
    setSessionSelected(false);
    const owner = registered.current;
    if (owner && current.current && sameStudioReaderAddress(owner.reader, current.current)) owner.actions.open();
  }, [current]);
  const register = React.useCallback((actions: StudioInspectorActions) => {
    if (!reader || !current.current || !sameStudioReaderAddress(reader, current.current)) return () => {};
    const owner = { reader, actions }; registered.current = owner;
    return () => { if (registered.current === owner) registered.current = undefined; };
  }, [reader, current]);
  const openRecord = React.useCallback(() => {
    if (!reader || !current.current || !sameStudioReaderAddress(reader, current.current)) return;
    setSessionSelected(false); show();
  }, [reader, current, show]);
  const toggle = (): void => {
    if (open) { close(); return; }
    show();
    const owner = registered.current;
    if (!sessionSelected && owner && current.current && sameStudioReaderAddress(owner.reader, current.current)) owner.actions.open();
  };
  const scoped = (action: () => void) => () => {
    if (reader && current.current && sameStudioReaderAddress(reader, current.current)) action();
  };
  const presentation: StudioInspectorPresentation = { recordHost, tabsHost, recordVisible: open && visible && !sessionSelected,
    sessionSelected, register, openRecord, close: scoped(close), selectRecord: scoped(selectRecord), selectSession: scoped(selectSession) };
  return { presentation, sessionSelected, width, setWidth, intent, close, toggle, selectSession, showSession, setRecordHost, setTabsHost };
}
