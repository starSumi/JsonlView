import { boundedText, projectConversation } from './conversation-projection.js';
import { isObject } from './utils.js';

export const MCP_READ_PROFILE_IDS = ['claude-code-session', 'codex-rollout', 'pi-coding-agent', 'kimi-code-session'] as const;
export type McpReadProfileId = typeof MCP_READ_PROFILE_IDS[number];
type Role = 'user' | 'assistant';
type VisibleText = { role: Role; text: string; truncated: boolean };

export function isMcpReadProfileId(value: unknown): value is McpReadProfileId {
  return MCP_READ_PROFILE_IDS.some((profileId) => profileId === value);
}

const generatedText = /(?:^[^\S\r\n\u2028\u2029]*# AGENTS\.md instructions|<(?:environment_context|permissions instructions|subagent_notification|local-command-(?:caveat|stdout|stderr)|command-(?:name|message|args)|system-reminder|task-notification|bash-(?:input|stdout|stderr))(?:\s|>))/mu;

function isVisible(value: Record<string, unknown>): boolean {
  return value.hidden !== true && value.encrypted === undefined && value.isMeta !== true
    && value.isSidechain !== true && value.isCompactSummary !== true && value.isVisible !== false
    && value.isVisibleInTranscriptOnly !== true && value.isSynthetic !== true;
}

function projectClaudeVisibleText(value: unknown, maxChars: number): VisibleText | undefined {
  if (!isObject(value) || !isVisible(value) || (value.type !== 'user' && value.type !== 'assistant')) return;
  const role = value.type;
  const message = value.message;
  if (!isObject(message) || message.role !== role || !isVisible(message)) return;
  const content = message.content;
  const text = typeof content === 'string' ? [content] : textBlocks(content, 'text', role);
  return projectText(role, text, maxChars);
}

function projectCodexVisibleText(value: unknown, maxChars: number): VisibleText | undefined {
  if (!isObject(value) || value.type !== 'response_item' || !isVisible(value)) return;
  const message = value.payload;
  if (!isObject(message) || message.type !== 'message' || !isVisible(message)) return;
  const role = message.role;
  if (role !== 'user' && role !== 'assistant') return;
  return projectText(role, textBlocks(message.content, role === 'user' ? 'input_text' : 'output_text', role), maxChars);
}

function projectPiVisibleText(value: unknown, maxChars: number): VisibleText | undefined {
  if (!isObject(value) || value.type !== 'message' || !isVisible(value)) return;
  const message = value.message;
  if (!isObject(message) || !isVisible(message)) return;
  const role = message.role;
  if (role !== 'user' && role !== 'assistant') return;
  const content = message.content;
  return projectText(role, role === 'user' && typeof content === 'string' ? [content] : textBlocks(content, 'text', role), maxChars);
}

function projectKimiVisibleText(value: unknown, maxChars: number): VisibleText | undefined {
  if (!isObject(value) || !isVisible(value) || !isObject(value.message) || !isVisible(value.message)) return;
  const envelope = value.message;
  const isContextMessage = value.type === 'context.append_message' && Array.isArray(envelope.toolCalls);
  const isAppendedEvent = value.type === 'agent.message.appended' && value.kind === 'event';
  if (!isContextMessage && !isAppendedEvent) return;
  const message = isContextMessage ? envelope : envelope.message;
  if (!isObject(message) || !isVisible(message)) return;
  const role = message.role;
  if (role !== 'user' && role !== 'assistant') return;
  if (role === 'user' && (isContextMessage || message.origin !== undefined)
    && (!isObject(message.origin) || message.origin.kind !== 'user')) return;
  if (role === 'user' && isAppendedEvent && envelope.origin !== undefined
    && (!isObject(envelope.origin) || envelope.origin.kind !== 'user')) return;
  return projectText(role, textBlocks(message.content, 'text', role), maxChars);
}

function textBlocks(content: unknown, type: string, role: Role): string[] {
  return Array.isArray(content) ? content.flatMap((block) => isObject(block) && block.type === type && typeof block.text === 'string'
    && isVisible(block) && (block.role === undefined || block.role === role) ? [block.text] : []) : [];
}

function projectText(role: Role, text: string[], maxChars: number): VisibleText | undefined {
  if (text.some((part) => generatedText.test(part)) || generatedText.test(text.join(''))) return;
  const projection = projectConversation(text);
  const combined = projection.parts.map((part) => part.text).join('');
  const clipped = boundedText(combined, maxChars);
  if (!combined) return;
  return { role, text: clipped, truncated: projection.truncated || clipped.length < combined.length };
}

export function projectMcpVisibleText(profileId: McpReadProfileId, value: unknown, maxChars: number): VisibleText | undefined {
  switch (profileId) {
    case 'claude-code-session': return projectClaudeVisibleText(value, maxChars);
    case 'codex-rollout': return projectCodexVisibleText(value, maxChars);
    case 'pi-coding-agent': return projectPiVisibleText(value, maxChars);
    case 'kimi-code-session': return projectKimiVisibleText(value, maxChars);
  }
}
