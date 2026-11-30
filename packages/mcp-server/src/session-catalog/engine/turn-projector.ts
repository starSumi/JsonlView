import type { SessionRecord, SessionTurn } from '../application/ports.js';
import { object, truncateSessionText, validSessionId } from '../../contracts/session-guards.js';
import type { PhysicalSessionLine } from './reverse-line-reader.js';

export interface ProjectedSessionLine {
  readonly record: SessionRecord;
  readonly boundary: 'start' | 'fallback-start' | 'complete' | 'failed' | 'none';
  readonly turnId: string | null;
}
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Public v1 projection: never traverse reasoning, instructions, tool arguments or arbitrary envelope fields. */
export function projectCodexSessionLine(line: PhysicalSessionLine, maxChars: number, includeToolOutput: boolean): ProjectedSessionLine {
  const base = { toolOutputOmitted: false, textTruncated: false, locator: line.locator };
  const unknown: ProjectedSessionLine = { record: { kind: 'unknown', ...base }, boundary: 'none', turnId: null };
  let raw: unknown;
  try { raw = JSON.parse(decoder.decode(line.bytes)); } catch { return unknown; }
  if (!object(raw) || !boundedJson(raw) || !object(raw.payload)) return unknown;
  const p = raw.payload;
  const publicRecord = (kind: SessionRecord['kind'], role?: SessionRecord['role'], text?: string, extra: Partial<SessionRecord> = {}): ProjectedSessionLine => {
    const projected = text === undefined ? undefined : truncateSessionText(text, maxChars);
    return { record: { kind, ...base, ...(role ? { role } : {}), ...(projected ? { text: projected.text, textTruncated: projected.truncated } : {}), ...extra }, boundary: 'none', turnId: null };
  };
  if (raw.type === 'event_msg') {
    const turnId = validSessionId(p.turn_id) ? p.turn_id : null;
    if (p.type === 'task_started' || p.type === 'turn_started') return { ...publicRecord('public-event'), boundary: 'start', turnId };
    if (p.type === 'task_complete' || p.type === 'turn_complete') return { ...publicRecord('public-event'), boundary: 'complete', turnId };
    if (p.type === 'turn_aborted') return { ...publicRecord('public-event'), boundary: 'failed', turnId };
    if (p.type === 'user_message' && typeof p.message === 'string') return { ...publicRecord('user-message', 'user', p.message), boundary: 'fallback-start', turnId };
    // Agent message events are public only when no hidden/nonpublic channel is declared.
    if (p.type === 'agent_message' && typeof p.message === 'string' && (p.phase === undefined || p.phase === 'final_answer' || p.phase === 'commentary')
      && (p.channel === undefined || p.channel === 'final' || p.channel === 'commentary')) return publicRecord('assistant-message', 'assistant', p.message);
    return unknown;
  }
  if (raw.type !== 'response_item') return unknown;
  if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')
    && (p.channel === undefined || p.channel === 'final' || p.channel === 'commentary')
    && (p.phase === undefined || p.phase === 'final_answer' || p.phase === 'commentary') && Array.isArray(p.content)) {
    const text = p.content.filter((item): item is { type: string; text: string } => object(item)
      && (item.type === 'input_text' || item.type === 'output_text') && typeof item.text === 'string').map((item) => item.text).join('\n');
    return publicRecord(p.role === 'user' ? 'user-message' : 'assistant-message', p.role, text);
  }
  if (p.type === 'function_call' || p.type === 'custom_tool_call') return publicRecord('tool-call', 'assistant', undefined,
    typeof p.name === 'string' && validSessionId(p.name) ? { toolName: p.name } : {});
  if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
    return publicRecord('tool-result', 'tool', includeToolOutput && typeof p.output === 'string' ? p.output : undefined,
      { toolOutputOmitted: !includeToolOutput || typeof p.output !== 'string' });
  }
  return unknown;
}
function boundedJson(root: Record<string, unknown>): boolean {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }]; let properties = 0;
  while (stack.length) {
    const entry = stack.pop(); if (!entry) break;
    if (entry.depth > 64) return false;
    if (entry.value !== null && typeof entry.value === 'object') {
      const values = Object.values(entry.value); properties += values.length;
      if (properties > 10_000) return false;
      for (const value of values) stack.push({ value, depth: entry.depth + 1 });
    }
  }
  return true;
}
export function makeSessionTurn(linesNewestFirst: readonly ProjectedSessionLine[], confidence: SessionTurn['boundaryConfidence']): SessionTurn {
  const lines = [...linesNewestFirst].reverse();
  const terminal = [...lines].reverse().find((line) => line.boundary === 'complete' || line.boundary === 'failed');
  const start = lines.find((line) => line.boundary === 'start' || line.boundary === 'fallback-start');
  const contradictory = !!(start?.turnId && terminal?.turnId && start.turnId !== terminal.turnId);
  return { turnId: start?.turnId ?? terminal?.turnId ?? null, ordinal: null, boundaryConfidence: confidence,
    state: !start || contradictory ? 'unknown' : terminal?.boundary === 'complete' ? 'complete' : terminal?.boundary === 'failed' ? 'failed' : 'incomplete',
    records: lines.map((line) => line.record) };
}
