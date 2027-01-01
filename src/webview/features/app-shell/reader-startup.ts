import type { Dispatch } from 'react';
import { JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION } from '@shared/contracts/errors';
import type { ProtocolSession, VsCodeMessageClient } from '@webview/protocol-client';
import { reportAppStartup, type AppRuntime } from '@webview/runtime/app-runtime';
import { startStartupHandshake } from '@webview/startup-handshake';
import type { PersistedWorkspaceState, WorkspaceAction } from '@webview/state';

interface ReaderStartupOptions {
  readonly runtime: AppRuntime;
  readonly client: Pick<VsCodeMessageClient, 'send'>;
  readonly dispatch: Dispatch<WorkspaceAction>;
  readonly restored: PersistedWorkspaceState;
  readonly active: boolean;
  readonly embedded: boolean;
  readonly acceptedSession: () => ProtocolSession | undefined;
}

/** Owns startup attempts and stage receipts for one mounted reader. */
export function createReaderStartup() {
  const readyIds = new Set<string>();
  let readyFailed = false;
  let openedReported = false;
  let pageReported = false;
  let errorReported = false;
  let stopHandshake: (() => void) | undefined;
  let resumedRuntime: AppRuntime | undefined;

  function reportError(runtime: AppRuntime): void {
    if (errorReported) return;
    errorReported = true;
    reportAppStartup(runtime, 'startup-error', runtime.session);
  }

  return {
    start({ runtime, client, dispatch, restored, active, embedded, acceptedSession }: ReaderStartupOptions): (() => void) | undefined {
      if (!active) {
        resumedRuntime = undefined;
        return;
      }
      const sendReady = (trackStartup: boolean): void => {
        const request = client.send('READY', { restoredState: restored });
        if (trackStartup) readyIds.add(request.id);
        dispatch({ type: 'REQUEST_SENT', request });
      };
      // A retained reader resumes Host admission with one READY per activation.
      if (embedded && acceptedSession() !== undefined) {
        if (resumedRuntime === runtime) return;
        resumedRuntime = runtime;
        sendReady(false);
        return;
      }
      const stop = startStartupHandshake(
        () => sendReady(true),
        () => acceptedSession() !== undefined || readyFailed,
        () => {
          dispatch({ type: 'STARTUP_TIMEOUT' });
          reportError(runtime);
          runtime.api.postMessage({ type: 'JSONLVIEW_DIAGNOSTIC', diagnosticProtocolVersion: JSONLVIEW_DIAGNOSTIC_PROTOCOL_VERSION,
            name: 'StartupTimeout', message: 'OPENED was not received after three READY attempts' });
        },
      );
      stopHandshake = stop;
      return () => {
        stop();
        if (stopHandshake === stop) stopHandshake = undefined;
      };
    },

    onReadyError(runtime: AppRuntime, requestId: string): void {
      if (!readyIds.has(requestId)) return;
      readyFailed = true;
      stopHandshake?.();
      reportError(runtime);
    },

    onFirstOpened(runtime: AppRuntime, session: ProtocolSession): void {
      if (openedReported) return;
      stopHandshake?.();
      openedReported = true;
      reportAppStartup(runtime, 'opened-accepted', session);
    },

    onPageCommitted(runtime: AppRuntime, accepted: ProtocolSession | undefined, rendered: ProtocolSession, rows: number): void {
      if (pageReported || accepted?.documentId !== rendered.documentId || accepted.generation !== rendered.generation) return;
      pageReported = true;
      reportAppStartup(runtime, 'page-committed', accepted, rows);
    },
  };
}
