import type { StudioSessionsFailureReason } from '@shared/contracts/studio-sessions';

export type SessionBrowseFailurePhase = 'connect' | 'authorization' | 'attention' | 'enable' | 'refresh';

/** Both shells report the failed owned step, independently of cached source data. */
export function sessionBrowseFailureMessage(phase: SessionBrowseFailurePhase, reason?: StudioSessionsFailureReason, sourceAuthorized = false): string {
  if (phase === 'authorization' || reason === 'grant-invalid' || reason === 'grant-expired') {
    return reason === 'grant-expired'
      ? 'Source authorization expired. Connect again to review and confirm the current source.'
      : 'Could not confirm source authorization. Review and confirm the current source again.';
  }
  if (phase === 'attention') {
    return sourceAuthorized
      ? 'Source access was granted, but Sessions could not be activated for this source. Reopen Sessions to continue.'
      : 'Could not confirm the active Sessions scope. Source authorization was not started. Reopen Sessions to continue.';
  }
  if (phase === 'enable') return 'Source access is authorized. Sessions remain disabled; no sessions were read. Check whether Sessions can be enabled in this window, then retry.';
  if (phase === 'refresh') return 'The source is authorized, but refresh failed. Retry this source to browse its sessions.';
  return reason === 'source-unavailable'
    ? 'No supported source was found at the configured provider location. Check the provider home and supported format, then retry Connect.'
    : 'Could not discover or verify the provider source. Check its configured location and supported format, then retry Connect.';
}
