import { isValidElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { CollectionsSection, type StudioCollectionsState } from '../../src/webview/features/app-shell/StudioSessionsDrawer';

// These callback tests inspect the alias domain guard; menu hooks are covered
// by the mounted light-dismiss tests instead of this element walker.
vi.mock('../../src/webview/features/app-shell/StudioActionMenu', async original => ({
  ...await original<typeof import('../../src/webview/features/app-shell/StudioActionMenu')>(),
  StudioActionMenu: ({ children }: { children: ReactNode }) => children,
}));

vi.mock('react', async original => {
  const react = await original<typeof import('react')>();
  const useState = <T,>(initial?: T) => [initial, vi.fn()] as const;
  const useMemo = <T,>(factory: () => T) => factory();
  return { ...react, useState, useMemo, default: { ...react, useState, useMemo } };
});

function saveAlias(node: ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(saveAlias).find(Boolean);
  if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) return undefined;
  if (typeof node.type === 'function') {
    const props = node.props;
    return saveAlias((node.type as (input: typeof props) => ReactNode)(props));
  }
  return node.type === 'button' && node.props.children === 'Save alias' ? node.props.onClick : saveAlias(node.props.children);
}

it('saves an unchanged visible alias without clearing it', () => {
  const state: StudioCollectionsState = { collections: [{ collectionId: 'collection', displayName: 'Work', entryCount: 1 }],
    selectedCollectionId: 'collection', metadataRevision: '2', cursors: [undefined], busy: false,
    entries: [{ available: true, collectionId: 'collection', entryId: 'entry', referenceKind: 'session',
      providerId: 'codex', sourceId: 'source', nativeId: 'session', label: 'Synthetic session', displayAlias: 'User alias', generation: 'g1' }] };
  const onMutation = vi.fn(); const view = CollectionsSection({ state, onMutation });
  const save = saveAlias(view); expect(save).toBeTypeOf('function'); save?.();
  expect(onMutation).toHaveBeenCalledWith({ action: 'setAlias', collectionId: 'collection', entryId: 'entry', displayAlias: 'User alias', expectedGeneration: 'g1' });
});

it('does not submit an alias for an unavailable reference even through an obsolete callback', () => {
  const state: StudioCollectionsState = { collections: [{ collectionId: 'collection', displayName: 'Work', entryCount: 1 }],
    selectedCollectionId: 'collection', metadataRevision: '3', cursors: [undefined], busy: false,
    entries: [{ available: false, collectionId: 'collection', entryId: 'entry', referenceKind: 'session' }] };
  const onMutation = vi.fn(); const save = saveAlias(CollectionsSection({ state, onMutation }));
  expect(save).toBeTypeOf('function'); save?.();
  expect(onMutation).not.toHaveBeenCalled();
});
