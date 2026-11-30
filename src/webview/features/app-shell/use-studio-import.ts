import React from 'react';
import type { StudioSessionProvider, StudioSessionScope, StudioSessionsReply, StudioSourceGrantRow } from '@shared/contracts/studio-sessions';
import { studioImportTextError } from '@shared/contracts/studio-import-text';
import type { StudioNavigatorAction } from './StudioSessionsDrawer';
import { inspectStudioImport, type StudioImportReview } from './StudioImportPanel';
import { resolveStudioDrop } from './studio-drop';
import { restoreStudioImportDraft } from './studio-import-draft';
import type { StudioWorkspaceRoute } from './studio-workspace-state';

interface ImportOperation {
  readonly id: string;
  readonly phase: 'reading' | 'creating' | 'opening' | 'source' | 'confirming';
  readonly review?: StudioImportReview;
  readonly previewId?: string;
  readonly picker?: boolean;
}

export interface StudioImportRecovery {
  readonly operationId: string;
  readonly kind: 'create' | 'confirm';
  readonly complete: (success: boolean) => void;
}

interface RecoveryRead {
  readonly operation: ImportOperation;
  state: 'pending' | 'ready' | 'failed';
  resume?: () => void;
  cancel?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface Options {
  readonly active: boolean;
  readonly route: StudioWorkspaceRoute | null;
  readonly scope: StudioSessionScope;
  readonly initialDraft: unknown;
  readonly persist: (text: string) => void;
  readonly activate: (route: StudioWorkspaceRoute) => void;
  readonly newId: () => string;
  readonly dispatch: (action: StudioNavigatorAction) => void;
  readonly open: (previewId: string, operationId: string) => void;
  readonly retire: (type: 'preview-open' | 'add-source' | 'source-grant-confirm', operationId: string) => void;
  readonly selectSource: (sourceId: string) => void;
  readonly refreshPreviews: () => void;
  readonly reconcile: (recovery: StudioImportRecovery) => () => void;
}

export function useStudioImport(options: Options) {
  const [expanded, setExpanded] = React.useState(false);
  const [draft, setDraft] = React.useState(() => restoreStudioImportDraft(options.initialDraft));
  const [review, setReview] = React.useState<StudioImportReview>();
  const [grant, setGrant] = React.useState<{ readonly row: StudioSourceGrantRow; readonly id: string; readonly confirmProvider?: StudioSessionProvider }>();
  const [error, setError] = React.useState<string>();
  const [status, setStatus] = React.useState<string>();
  const [pending, setPending] = React.useState<ImportOperation>();
  const busy = pending !== undefined;
  const operation = React.useRef<ImportOperation | undefined>(undefined);
  const retry = React.useRef<ImportOperation | undefined>(undefined);
  const unknown = React.useRef<ImportOperation | undefined>(undefined);
  const recovery = React.useRef<RecoveryRead | undefined>(undefined);
  const previous = React.useRef<StudioWorkspaceRoute>('sessions');
  const current = React.useRef(options);
  current.current = options;
  const scopeKey = JSON.stringify([options.scope.provider, options.scope.sourceId, options.scope.sort]);
  const lastScope = React.useRef(scopeKey);
  const draftRef = React.useRef(draft);
  const dropOpening = React.useRef(false);
  const setOperation = React.useCallback((next: ImportOperation | undefined): void => { operation.current = next; setPending(next); }, []);
  const ownsOperation = (id: string): boolean => operation.current?.id === id;

  const retireRecovery = React.useCallback((): void => {
    const read = recovery.current;
    recovery.current = undefined;
    if (read?.timer !== undefined) clearTimeout(read.timer);
    read?.cancel?.();
  }, []);

  const readAuthority = React.useCallback((pending: ImportOperation, resume?: () => void): void => {
    retireRecovery();
    const read: RecoveryRead = { operation: pending, state: 'pending', ...(resume === undefined ? {} : { resume }) };
    recovery.current = read;
    setStatus('Checking the authoritative list before retrying…');
    read.cancel = current.current.reconcile({ operationId: pending.id, kind: pending.phase === 'confirming' ? 'confirm' : 'create', complete: success => {
      if (recovery.current !== read || read.state !== 'pending') return;
      if (read.timer !== undefined) clearTimeout(read.timer);
      read.cancel?.();
      read.state = success ? 'ready' : 'failed';
      setStatus(undefined);
      if (!success) { delete read.resume; setError('Could not refresh the authoritative list. Retry to check again.'); return; }
      const continuation = read.resume;
      delete read.resume;
      if (current.current.active && current.current.route === 'import') continuation?.();
    } });
    if (read.state === 'pending') read.timer = setTimeout(() => {
      if (recovery.current !== read || read.state !== 'pending') return;
      read.cancel?.();
      read.state = 'failed'; delete read.resume;
      setStatus(undefined);
      setError('The authoritative list did not arrive. Retry to check again.');
    }, 30_000);
  }, [retireRecovery]);

  function recovered(pending: ImportOperation, resume: () => void): boolean {
    if (unknown.current?.id !== pending.id) return true;
    const read = recovery.current;
    if (read?.operation.id === pending.id && read.state === 'ready') {
      retireRecovery(); unknown.current = undefined;
      return true;
    }
    if (read?.operation.id === pending.id && read.state === 'pending') read.resume = resume;
    else readAuthority(unknown.current, resume);
    return false;
  }

  const detach = React.useCallback((): void => {
    const pending = operation.current;
    if (pending?.phase === 'creating' || pending?.phase === 'confirming') unknown.current = pending;
    retireRecovery();
    if (pending?.phase === 'opening') current.current.retire('preview-open', pending.id);
    if (pending?.phase === 'source') current.current.retire('add-source', pending.id);
    setOperation(undefined);
    setStatus(undefined);
  }, [setOperation, retireRecovery]);

  React.useEffect(() => () => { retireRecovery(); operation.current = undefined; }, [retireRecovery]);

  React.useEffect(() => {
    if (!pending || pending.picker) return;
    const timer = setTimeout(() => {
      if (operation.current !== pending) return;
      detach();
      if (pending.phase === 'creating' || pending.phase === 'confirming') readAuthority(pending);
      if (pending.phase === 'confirming') {
        setError('The confirmation did not arrive. Retry confirmation to check the result.');
        return;
      }
      if (pending.previewId) setError('Preview created. Retry opening it or find it in Previews.');
      else if (pending.phase === 'creating') setError('The preview receipt did not arrive. Check Previews or retry this request.');
      else setError('The source could not be checked in time. Drop it again or use Add files.');
      if (pending.review && pending.phase !== 'creating') current.current.refreshPreviews();
    }, 30_000);
    return () => clearTimeout(timer);
  }, [pending, detach, readAuthority]);

  React.useLayoutEffect(() => {
    const scopeChanged = lastScope.current !== scopeKey;
    lastScope.current = scopeKey;
    if (options.route === 'import') dropOpening.current = false;
    if (options.route !== 'import' || !options.active || scopeChanged) {
      if (options.route !== 'import' && options.route !== null) previous.current = options.route;
      setExpanded(false);
      detach();
      if (scopeChanged) { retry.current = undefined; unknown.current = undefined; }
      setGrant(undefined);
      setError(undefined);
    }
  }, [options.route, options.active, scopeKey, detach]);

  function setImportDraft(text: string): void {
    draftRef.current = text;
    setDraft(text);
    current.current.persist(restoreStudioImportDraft(text));
  }

  function openReview(candidate: StudioImportReview): void {
    if (operation.current && operation.current.phase !== 'reading') return;
    const saved = retry.current?.review === candidate ? retry.current : undefined;
    const id = saved?.id ?? current.current.newId();
    setError(undefined);
    if (saved && !recovered(saved, () => openReview(candidate))) return;
    if (saved?.previewId) {
      setOperation({ ...saved, phase: 'opening' });
      setStatus('Opening temporary preview…');
      current.current.open(saved.previewId, id);
      return;
    }
    const creation = { id, phase: 'creating', review: candidate } as const;
    retry.current = creation;
    setOperation(creation);
    setStatus('Creating temporary preview…');
    current.current.dispatch({ type: 'add-source', action: 'create-inline-preview', operationId: id, text: candidate.text });
  }

  function inspect(text: string, fromDraft: boolean, deferred: boolean, name?: string): void {
    const candidate = inspectStudioImport(text, fromDraft, name);
    retireRecovery(); unknown.current = undefined;
    retry.current = undefined;
    setStatus(undefined);
    setError(typeof candidate === 'string' ? candidate : undefined);
    setReview(typeof candidate === 'string' ? undefined : candidate);
    if (typeof candidate === 'string' || deferred) setOperation(undefined);
    else openReview(candidate);
  }

  function choose(action: 'file' | 'folder'): void {
    if (operation.current || grant) return;
    retireRecovery(); unknown.current = undefined; retry.current = undefined;
    const id = current.current.newId();
    setOperation({ id, phase: 'source', picker: true });
    setError(undefined);
    setStatus('Choose a read-only source…');
    current.current.dispatch({ type: 'add-source', action, operationId: id, intent: 'import-source' });
  }

  async function drop(transfer: DataTransfer): Promise<void> {
    if (!current.current.active || operation.current || grant) return;
    retireRecovery(); unknown.current = undefined; retry.current = undefined;
    const alreadyOpen = current.current.route === 'import';
    const deferred = alreadyOpen && expanded;
    const id = current.current.newId();
    setOperation({ id, phase: 'reading' });
    setStatus('Checking dropped file…');
    setError(undefined);
    setReview(undefined);
    if (!alreadyOpen) { dropOpening.current = true; current.current.activate('import'); }
    const name = transfer.files[0]?.name;
    try {
      const input = await resolveStudioDrop(transfer, true);
      if ((!dropOpening.current && current.current.route !== 'import') || !ownsOperation(id)) return;
      if (input.type === 'preview-uris') {
        const uri = input.uris[0];
        if (!uri) throw new Error('The dropped file has no local path.');
        setOperation({ id, phase: 'source' });
        setStatus('Checking local source…');
        current.current.dispatch({ type: 'add-source', action: 'drop-uri', uris: [uri], operationId: id });
      } else if (input.type === 'import-jsonl') inspect(input.text, false, deferred, name);
    } catch (failure) {
      if (!ownsOperation(id)) return;
      setOperation(undefined);
      setStatus(undefined);
      setError(failure instanceof Error ? failure.message : 'Could not read the dropped file.');
    }
  }

  function abandon(): void {
    if (grant && !grant.confirmProvider) current.current.dispatch({ type: 'source-grant-cancel', grantId: grant.row.grantId, operationId: grant.id });
    detach();
    const destination = previous.current;
    current.current.activate(destination);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`#studio-workspace-tab-${destination}`)?.focus({ preventScroll: true }));
  }

  function receive(id: string, reply: StudioSessionsReply): void {
    const activeOperation = operation.current;
    if (reply.type === 'inline-preview-created' && reply.operationId === id) {
      current.current.refreshPreviews();
      const saved = retry.current;
      if (saved?.id !== id || saved.phase !== 'creating') return;
      const next = { ...saved, phase: 'opening' as const, previewId: reply.previewId };
      retry.current = next;
      if (activeOperation?.id !== id || activeOperation.phase !== 'creating' || !current.current.active || current.current.route !== 'import') return;
      setOperation(next);
      setStatus('Opening temporary preview…');
      current.current.open(reply.previewId, id);
      return;
    }
    if (!activeOperation || activeOperation.id !== id || !current.current.active || current.current.route !== 'import') return;
    if (reply.type === 'source-grant' && activeOperation.phase === 'source') {
      setOperation(undefined);
      setStatus(undefined);
      setGrant({ row: reply.grant, id });
    } else if (reply.type === 'done') {
      setOperation(undefined);
      setStatus(undefined);
      if (activeOperation.phase === 'opening' && (reply.outcome === 'accepted' || reply.outcome === 'shown')) {
        if (activeOperation.review?.fromDraft && activeOperation.review.text === draftRef.current) setImportDraft('');
        retry.current = undefined;
        setReview(undefined);
      } else if (reply.outcome === 'accepted' && reply.selectedSourceId) {
        setGrant(undefined);
        current.current.selectSource(reply.selectedSourceId);
      } else if (reply.outcome !== 'cancelled' || activeOperation.phase === 'creating' || activeOperation.phase === 'opening') {
        if (activeOperation.review) retry.current = activeOperation;
        if (activeOperation.phase === 'confirming') setGrant(undefined);
        setError(reply.importError ? studioImportTextError(reply.importError) : activeOperation.phase === 'opening' ? 'Preview created. Retry opening it or find it in Previews.'
          : activeOperation.phase === 'creating' ? 'Could not create the preview. Try again.'
          : 'Could not add the read-only source. Use Add files or Add folder to try again.');
      } else if (activeOperation.phase === 'confirming') setGrant(undefined);
    }
  }

  function confirm(providerId: StudioSessionProvider): void {
    if (!grant || operation.current) return;
    const selectedProvider = grant.confirmProvider ?? providerId;
    if (!recovered({ id: grant.id, phase: 'confirming' }, () => confirm(selectedProvider))) return;
    setGrant({ ...grant, confirmProvider: selectedProvider });
    setOperation({ id: grant.id, phase: 'confirming' });
    setError(undefined);
    setStatus('Authorizing source…');
    current.current.dispatch({ type: 'source-grant-confirm', grantId: grant.row.grantId, operationId: grant.id, providerId: selectedProvider });
  }

  function cancel(): void {
    if (!grant || operation.current) return;
    retireRecovery(); unknown.current = undefined;
    if (grant.confirmProvider) current.current.retire('source-grant-confirm', grant.id);
    current.current.dispatch({ type: 'source-grant-cancel', grantId: grant.row.grantId, operationId: grant.id });
    setGrant(undefined);
    setError(undefined);
    setStatus(grant.confirmProvider ? 'Confirmation dismissed. Check Agent Sessions for any source already added.' : 'Source authorization cancelled.');
  }

  function cancelSource(): void {
    if (operation.current?.phase !== 'source') return;
    detach();
    setStatus('Stopped waiting for the source selection.');
  }

  return { expanded, draft, review, grant: grant?.row, confirmProvider: grant?.confirmProvider, sourcePending: pending?.phase === 'source',
    busy, error, status, setExpanded, choose, drop, confirm, cancel, cancelSource, receive, abandon, openReview,
    edit(text: string) {
      retireRecovery();
      if (operation.current?.review?.fromDraft) detach();
      if (review?.fromDraft) { setReview(undefined); retry.current = undefined; unknown.current = undefined; }
      setError(undefined);
      setImportDraft(text);
    },
    inspectDraft() {
      if (operation.current || grant) return;
      const pendingReview = retry.current?.review;
      if (pendingReview?.fromDraft && pendingReview.text === draftRef.current) {
        if (expanded) {
          setReview(pendingReview);
          setStatus(undefined);
          setError(undefined);
        } else openReview(pendingReview);
        return;
      }
      inspect(draftRef.current, true, expanded);
    },
  };
}
