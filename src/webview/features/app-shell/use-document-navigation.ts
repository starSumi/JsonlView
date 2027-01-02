import { useCallback } from 'react';
import { PROBLEM_PAGE_MAX_LIMIT } from '@shared/problem-page-limits';
import type { RecordRef, SortDirection } from '@shared/types';
import type { VsCodeMessageClient } from '@webview/protocol-client';
import type { RowQueryController } from '@webview/features/record-query/row-query-controller';
import type { WorkspaceAction, WorkspaceState } from '@webview/state';
import type { RequestKind } from '@webview/state';

interface DocumentNavigationOptions {
  readonly client: VsCodeMessageClient;
  readonly pageSize: number;
  readonly query: RowQueryController;
  readonly state: { current: WorkspaceState };
  readonly dispatch: (action: WorkspaceAction) => void;
  readonly invalidation: { current: WorkspaceState['invalidationReason'] };
  readonly followMode: { current: boolean };
  readonly finishCancelled: (kind: RequestKind, ids: string[]) => void;
  readonly invalidateReveal: () => void;
  readonly setFilterValue: (value: string) => void;
  readonly requestDetail: (ref: RecordRef) => void;
}

export function useDocumentNavigation(options: DocumentNavigationOptions) {
  const { client, pageSize, query, state, dispatch, invalidation, followMode, finishCancelled,
    invalidateReveal, setFilterValue, requestDetail } = options;
  const requestProblems = useCallback((requestOptions?: {
    anchorOrdinal?: string;
    direction?: 'forward' | 'backward';
  }): void => {
    if (invalidation.current !== undefined) return;
    const request = client.send('GET_PROBLEMS', {
      limit: Math.min(pageSize, PROBLEM_PAGE_MAX_LIMIT),
      ...(requestOptions?.anchorOrdinal === undefined ? {} : { anchorOrdinal: requestOptions.anchorOrdinal }),
      ...(requestOptions?.direction === undefined ? {} : { direction: requestOptions.direction }),
    });
    dispatch({ type: 'REQUEST_SENT', request });
  }, [client, dispatch, invalidation, pageSize]);

  const setProfile = useCallback((profileId: string): void => {
    if (invalidation.current !== undefined) return;
    invalidateReveal();
    query.abandonRestore();
    finishCancelled('insights', client.cancel('insights'));
    finishCancelled('profile', client.cancel('profile'));
    const request = client.send('SET_PROFILE', { profileId });
    dispatch({ type: 'REQUEST_SENT', request });
  }, [client, dispatch, finishCancelled, invalidation, invalidateReveal, query]);

  const setFollow = useCallback((enabled: boolean): void => {
    if (invalidation.current !== undefined) return;
    query.abandonRestore();
    followMode.current = enabled;
    dispatch({ type: 'SET_FOLLOW_MODE', enabled });
    finishCancelled('follow', client.cancel('follow'));
    const request = client.send('SET_FOLLOW_MODE', { enabled });
    dispatch({ type: 'REQUEST_SENT', request });
    if (enabled) query.returnToLatest();
  }, [client, dispatch, finishCancelled, followMode, invalidation, query]);

  const returnToLatest = useCallback((): void => {
    query.returnToLatest();
    dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' });
    setFilterValue('');
  }, [dispatch, query, setFilterValue]);

  const reportTailVisible = useCallback((ref: RecordRef): void => {
    dispatch({ type: 'TAIL_VISIBLE', generation: ref.generation, ordinal: ref.ordinal, indexedRecords: state.current.latestSeq });
  }, [dispatch, state]);

  const pauseFollowing = useCallback((ref?: RecordRef): void => { query.pauseFollowing(ref); }, [query]);
  const reportViewport = useCallback((ref: RecordRef): void => { query.reportViewport(ref); }, [query]);
  const resumeFollowingAtTail = useCallback((ref: RecordRef): boolean => query.resumeFollowingAtTail(ref), [query]);

  const selectProblem = useCallback((ordinal: string): void => {
    const snapshot = state.current;
    const problem = snapshot.problems?.items.find(candidate => candidate.ref?.ordinal === ordinal);
    const row = snapshot.rows.find(candidate => candidate.ref.ordinal === ordinal);
    const ref = problem?.ref ?? row?.ref;
    if (ref) {
      dispatch({ type: 'SET_ACTIVE_TAB', tab: 'table' });
      requestDetail(ref);
    }
  }, [dispatch, requestDetail, state]);

  const continueProblems = useCallback((): void => {
    const snapshot = state.current;
    const page = snapshot.problems;
    if (page === undefined || !page.hasAfter || snapshot.pending.problems) return;
    requestProblems({ anchorOrdinal: page.scan.cursorOrdinal ?? page.anchorOrdinal, direction: 'forward' });
  }, [requestProblems, state]);

  const nextPage = useCallback((): void => query.nextPage(), [query]);
  const previousPage = useCallback((): void => query.previousPage(), [query]);
  const jumpToPage = useCallback((): void => query.submitPageInput(), [query]);
  const setSortDirection = useCallback((direction: SortDirection): void => query.requestRowOrder(direction), [query]);
  const rebuild = useCallback((): void => query.rebuild(), [query]);

  return { requestProblems, setProfile, setFollow, returnToLatest, reportTailVisible, pauseFollowing,
    reportViewport, resumeFollowingAtTail, selectProblem, continueProblems, nextPage, previousPage,
    jumpToPage, setSortDirection, rebuild };
}
