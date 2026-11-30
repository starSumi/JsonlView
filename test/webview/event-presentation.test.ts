import { describe, expect, it } from 'vitest';
import { buildAgentEventPresentation, AgentEventPresentation } from '../../src/webview/event-presentation';
import { parseUnifiedDiff } from '../../src/webview/diff-view';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';

describe('structured agent event presentation', () => {
  it('projects sft-master conversation and keyword result columns into bounded detail sections', () => {
    const conversation = buildAgentEventPresentation({
      conversation_id: 1,
      category: 'dialogue',
      conversation: [{ human: '用户问题', assistant: '模型回答' }],
      dataset: 'psychology',
    }, { profileId: 'generic', eventKind: 'message', summary: 'conversation', evidence: [], confidence: 'inferred' });
    expect(conversation?.kind).toBe('conversation');
    expect(conversation?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Conversation 1 · human', text: '用户问题' }),
      expect.objectContaining({ title: 'Conversation 1 · assistant', text: '模型回答', richText: true }),
      expect.objectContaining({ title: 'Conversation id', text: '1' }),
      expect.objectContaining({ title: 'Dataset', text: 'psychology' }),
    ]));

    const result = buildAgentEventPresentation({ input: '抽取关键词', predict: '预测', target: '目标' }, { profileId: 'generic', eventKind: 'message', summary: 'keyword result', evidence: [], confidence: 'inferred' });
    expect(result?.kind).toBe('keyword-result');
    expect(result?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Input', text: '抽取关键词' }),
      expect.objectContaining({ title: 'Prediction', text: '预测', richText: true }),
      expect.objectContaining({ title: 'Target', text: '目标' }),
    ]));
  });

  it('parses unified diff hunks into numbered additions, removals, and context', () => {
    const result = parseUnifiedDiff('--- a/example.ts\n+++ b/example.ts\n@@ -4,2 +4,3 @@\n-old\n context\n+new\n');
    expect(result.truncated).toBe(false);
    expect(result.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'remove', oldLine: 4, marker: '-', text: 'old' }),
      expect.objectContaining({ kind: 'context', oldLine: 5, newLine: 4, text: 'context' }),
      expect.objectContaining({ kind: 'add', newLine: 5, marker: '+', text: 'new' }),
    ]));
  });

  it('keeps diff parsing bounded and preserves the truncation signal', () => {
    const result = parseUnifiedDiff(Array.from({ length: 5 }, (_, index) => `+line-${index}`).join('\n'), { maxLines: 3 });
    expect(result.lines).toHaveLength(3);
    expect(result.displayedLines).toBe(3);
    expect(result.truncated).toBe(true);
  });

  it('renders Codex FileChange unified diffs with dedicated add/remove rows', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'FileChange',
          changes: {
            'D:/workspace/example.ts': {
              type: 'update',
              unified_diff: '@@ -1,2 +1,2 @@\n-old value\n+new value\n',
              move_path: null,
            },
          },
        },
      },
    };
    const profile = { profileId: 'codex-rollout' as const, eventKind: 'patch' as const, summary: 'FileChange', evidence: [], confidence: 'source' as const };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Changes', language: 'diff', code: expect.stringContaining('+new value') }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('diff-line-add');
    expect(markup).toContain('diff-line-remove');
    expect(markup).toContain('>+</span>');
    expect(markup).toContain('>new value</span>');
    expect(markup).toContain('>-</span>');
    expect(markup).toContain('>old value</span>');
  });

  it('projects add and delete FileChange content into visible diff markers', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'FileChange',
          changes: [
            { path: 'new.txt', kind: 'add', content: 'created' },
            { path: 'old.txt', kind: 'delete', content: 'removed' },
          ],
        },
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'patch', summary: 'FileChange', evidence: [], confidence: 'source',
    });
    expect(model?.sections.find((section) => section.title === 'Changes')?.code).toEqual(expect.stringContaining('+created'));
    expect(model?.sections.find((section) => section.title === 'Changes')?.code).toEqual(expect.stringContaining('-removed'));
  });

  it('formats Codex response messages without losing the raw payload', () => {
    const value = {
      timestamp: '2026-08-19T03:09:01.349Z',
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'first line\nsecond line' }],
        turn_id: 'turn-1',
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout',
      eventKind: 'message',
      summary: 'message',
      turnId: 'turn-1',
      evidence: [],
      confidence: 'source',
    });

    expect(model?.title).toBe('Codex · message');
    expect(model?.metadata).toContainEqual({ label: 'role', value: 'assistant' });
    expect(model?.sections[0]?.text).toContain('first line\nsecond line');
  });

  it('renders one section for a single Codex function_call_output item', () => {
    const value = {
      type: 'response_item',
      payload: {
        type: 'function_call_output',
        output: '{"agents":[{"agent_name":"/root","agent_status":"running"}]}',
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'tool_result', summary: 'output', evidence: [], confidence: 'source',
    });
    expect(model?.sections.filter((section) => section.title === 'Tool result')).toHaveLength(1);
  });

  it('uses Markdown by default only for assistant Responses message content', () => {
    const assistant = buildAgentEventPresentation({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '## Result\n\n- ready' }],
      },
    }, { profileId: 'codex-rollout', eventKind: 'message', summary: 'assistant', evidence: [], confidence: 'source' });
    const user = buildAgentEventPresentation({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '## Keep source' }],
      },
    }, { profileId: 'codex-rollout', eventKind: 'message', summary: 'user', evidence: [], confidence: 'source' });
    expect(assistant?.sections[0]).toMatchObject({ richText: true });
    expect(user?.sections[0]?.richText).not.toBe(true);
  });

  it('recognizes completed Codex AgentMessage Text blocks as rich Markdown content', () => {
    const value = {
      timestamp: '2026-09-02T10:48:17.959Z',
      ordinal: 24,
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'AgentMessage',
          content: [{
            type: 'Text',
            text: '## Python\n\n> Indent blocks.\n\n```python\nprint("hello")\n```',
          }],
        },
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source',
    });
    expect(model?.kind).toBe('AgentMessage');
    expect(model?.sections[0]).toMatchObject({ title: 'Message', richText: true });
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value,
      profile: { profileId: 'codex-rollout', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source' },
    }));
    expect(markup).toContain('<h2>Python</h2>');
    expect(markup).toContain('>Indent blocks.</blockquote>');
    expect(markup).toContain('>python</span>');
    expect(markup).toContain('code-token-function">print</span>(');
    expect(markup).toContain('code-token-string');
    expect(markup).toContain('&quot;hello&quot;');
  });

  it('renders Codex world state instruction fields as labeled Markdown sections', () => {
    const value = {
      type: 'world_state',
      payload: {
        full: true,
        state: {
          agents_md: { directory: 'C:/workspace', text: '# Working agreements\n\n- Preserve evidence' },
          host_skills: { body: '## Skills\n\nUse the bounded route.' },
          permissions: { instructions: 'Ask before external changes.' },
        },
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'checkpoint', summary: 'world state', evidence: [], confidence: 'source',
    });
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'AGENTS.md', richText: true }),
      expect.objectContaining({ title: 'Host skills', richText: true }),
      expect.objectContaining({ title: 'Permission instructions', richText: true }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile: {
      profileId: 'codex-rollout', eventKind: 'checkpoint', summary: 'world state', evidence: [], confidence: 'source',
    } }));
    expect(markup).toContain('<h1>Working agreements</h1>');
    expect(markup).toContain('<h2>Skills</h2>');
  });

  it('renders Codex completed reasoning and command execution fields from the nested item', () => {
    const reasoning = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'Reasoning', id: 'reasoning-1', summary_text: ['Checking the index'], raw_content: ['Details'] },
      },
    };
    const command = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution', id: 'exec-1', command: ['pwsh', '-NoProfile', '-Command', 'Get-Date'],
          status: 'completed', stdout: 'stdout line', stderr: '', aggregated_output: 'stdout line',
          formatted_output: '## Result\n\n- passed', exit_code: 0,
        },
      },
    };
    const reasoningModel = buildAgentEventPresentation(reasoning, {
      profileId: 'codex-rollout', eventKind: 'reasoning', summary: 'Reasoning', evidence: [], confidence: 'source',
    });
    const commandModel = buildAgentEventPresentation(command, {
      profileId: 'codex-rollout', eventKind: 'tool_result', summary: 'CommandExecution', evidence: [], confidence: 'source',
    });
    expect(reasoningModel?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Reasoning summary', text: 'Checking the index' }),
      expect.objectContaining({ title: 'Reasoning content', text: 'Details' }),
    ]));
    expect(commandModel?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Command', language: 'shell', codeWrap: true, code: expect.stringContaining('Get-Date') }),
      expect.objectContaining({ title: 'stdout', text: 'stdout line', richText: true }),
      expect.objectContaining({ title: 'aggregated output', text: 'stdout line', richText: true }),
      expect.objectContaining({ title: 'formatted output', richText: true }),
    ]));
    const commandMarkup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value: { ...command, payload: { ...command.payload, item: { ...command.payload.item, stdout: '# stdout\n\n- ready', aggregated_output: '# aggregate' } } },
      profile: { profileId: 'codex-rollout', eventKind: 'tool_result', summary: 'CommandExecution', evidence: [], confidence: 'source' },
    }));
    expect(commandMarkup).toContain('<h1>stdout</h1>');
    expect(commandMarkup).toContain('<li>ready</li>');
    expect(commandMarkup).toContain('<h1>aggregate</h1>');
    expect(commandMarkup).toContain('content-code jv-scroll-pane is-wrapped');
  });

  it('keeps Codex nested sub-agent activity and settings semantically visible', () => {
    const activity = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'SubAgentActivity', id: 'call-1', kind: 'started', agent_thread_id: 'child-1', agent_path: '/root/child' },
      },
    };
    const settings = {
      type: 'event_msg',
      payload: {
        type: 'thread_settings_applied',
        settings: { developer_instructions: '# Collaboration mode\n\nKeep ownership explicit.' },
      },
    };
    const activityModel = buildAgentEventPresentation(activity, {
      profileId: 'codex-rollout', eventKind: 'subagent', subagentId: 'child-1', summary: 'SubAgentActivity', evidence: [], confidence: 'source',
    });
    const settingsModel = buildAgentEventPresentation(settings, {
      profileId: 'codex-rollout', eventKind: 'action', summary: 'thread settings', evidence: [], confidence: 'source',
    });
    expect(activityModel?.kind).toBe('SubAgentActivity');
    expect(activityModel?.metadata).toContainEqual({ label: 'thread', value: 'child-1' });
    expect(settingsModel?.sections[0]).toMatchObject({ title: 'Developer instructions', richText: true });
  });

  it('finds developer instructions in the official thread_settings collaboration shape', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'thread_settings_applied',
        thread_id: 'thread-settings',
        thread_settings: {
          collaboration_mode: {
            mode: 'default',
            settings: {
              developer_instructions: '# Collaboration Mode: Default\n\nKeep the workflow bounded.',
            },
          },
        },
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'action', summary: 'thread settings', evidence: [], confidence: 'source',
    });
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Developer instructions', richText: true, text: expect.stringContaining('# Collaboration Mode') }),
    ]));
  });

  it('keeps the official Extension wire kind visible in the presentation title', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'Extension', id: 'extension-1', kind: 'web.search', query: 'jsonl', results: [{ title: 'result' }] },
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'tool_result', summary: 'Extension', evidence: [], confidence: 'source',
    });
    expect(model?.title).toBe('Codex · Extension · web.search');
    expect(model?.metadata).toContainEqual({ label: 'extension', value: 'web.search' });
  });

  it('uses the same nested-item renderer for Codex exec JSONL', () => {
    const value = {
      type: 'item.completed',
      item: { id: 'exec-message', type: 'agent_message', text: '## Answer\n\nDone.' },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-exec-jsonl', eventKind: 'message', actor: 'assistant', summary: 'Answer', evidence: [], confidence: 'source',
    });
    expect(model?.title).toBe('Codex · agent message');
    expect(model?.sections[0]).toMatchObject({ title: 'Message', richText: true, text: '## Answer\n\nDone.' });
  });

  it('presents official custom exec calls as JavaScript while retaining wire metadata', () => {
    const input = 'const value = await tools.create_goal({ objective: "inspect" });\ntext(value);';
    const value = {
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        call_id: 'call-exec',
        name: 'exec',
        input,
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'tool_call', actor: 'assistant', summary: 'exec', evidence: [], confidence: 'source',
    });
    expect(model?.title).toBe('Codex · Code Mode · exec');
    expect(model?.metadata).toEqual(expect.arrayContaining([
      { label: 'wire type', value: 'custom_tool_call' },
      { label: 'input format', value: 'freeform/javascript' },
      { label: 'call id', value: 'call-exec' },
    ]));
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'JavaScript · exec', language: 'javascript', code: expect.stringContaining('tools.create_goal'), copyText: input }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile: {
      profileId: 'codex-rollout', eventKind: 'tool_call', actor: 'assistant', summary: 'exec', evidence: [], confidence: 'source',
    } }));
    expect(markup).toContain('JavaScript · exec');
    expect(markup).toContain('code-token-keyword');
  });

  it('normalizes CamelCase custom tool items before selecting the Code Mode renderer', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CustomToolCall',
          call_id: 'call-camel',
          name: 'exec',
          input: 'const answer = await tools.exec_command({ cmd: "Get-Date" });\ntext(answer);',
        },
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'tool_call', actor: 'assistant', summary: 'exec', evidence: [], confidence: 'source',
    });
    expect(model?.title).toBe('Codex · Code Mode · exec');
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'JavaScript · exec', language: 'javascript' }),
    ]));
  });

  it('renders the terminal turn message and timing fields from task_complete', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'task_complete',
        turn_id: 'turn-complete',
        last_agent_message: '## Done\n\n- Tests pass',
        started_at: 1787108940,
        completed_at: 1787108971,
        duration_ms: 30559,
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'result', actor: 'assistant', turnId: 'turn-complete', summary: 'Turn complete', evidence: [], confidence: 'source',
    });
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Last agent message', richText: true, text: '## Done\n\n- Tests pass' }),
      expect.objectContaining({ title: 'Timing', language: 'json' }),
    ]));
  });

  it('keeps non-exec custom inputs selectable as text with embedded JSON detection', () => {
    const value = {
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        call_id: 'call-patch',
        name: 'apply_patch',
        input: '{"patch":"*** Begin Patch\\n*** End Patch"}',
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'tool_call', actor: 'assistant', summary: 'apply_patch', evidence: [], confidence: 'source',
    });
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Freeform input · apply_patch', text: expect.stringContaining('"patch"') }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile: {
      profileId: 'codex-rollout', eventKind: 'tool_call', actor: 'assistant', summary: 'apply_patch', evidence: [], confidence: 'source',
    } }));
    expect(markup).toContain('Content format');
    expect(markup).toContain('JSON');
    expect(markup).not.toContain('JavaScript · apply_patch');
  });

  it('renders custom tool outputs as tool results and preserves the call id', () => {
    const value = {
      type: 'response_item',
      payload: {
        type: 'custom_tool_call_output',
        call_id: 'call-exec',
        output: [{ type: 'input_text', text: 'Script completed' }],
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'tool_result', actor: 'tool', toolCallId: 'call-exec', summary: 'output', evidence: [], confidence: 'source',
    });
    expect(model?.metadata).toContainEqual({ label: 'call id', value: 'call-exec' });
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Tool result', text: 'Script completed' }),
    ]));
  });

  it('keeps an exceptionally large object code section Raw-only', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'CommandExecution', id: 'large', command: Array.from({ length: 40_000 }, (_, index) => `arg-${index}-${'x'.repeat(8)}`) },
      },
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'codex-rollout', eventKind: 'tool_call', summary: 'large command', evidence: [], confidence: 'source',
    });
    const command = model?.sections.find((section) => section.title === 'Command');
    expect(command?.truncated).toBe(true);
    expect(command?.fullText).toBeUndefined();
    expect(command?.previewOnly).toBe(true);
  });

  it('renders tool calls in a bounded container and ignores non-events', () => {
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value: {
        type: 'response_item',
        payload: { type: 'function_call', name: 'shell', arguments: { command: 'pnpm test' } },
      },
      profile: {
        profileId: 'codex-rollout',
        eventKind: 'tool_call',
        summary: 'shell',
        evidence: [],
        confidence: 'source',
      },
    }));

    expect(markup).toContain('Structured event view');
    expect(markup).toContain('Arguments');
    expect(markup).toContain('pnpm test');
    expect(markup).toContain('aria-label="Copy Arguments"');
    expect(buildAgentEventPresentation({ message: 'plain record' })).toBeUndefined();
  });

  it('renders stringified function-call arguments as a foldable JSON container', () => {
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value: {
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'spawn_agent',
          arguments: '{"task_name":"runtime_probe","message":"inspect the current state"}',
        },
      },
      profile: {
        profileId: 'codex-rollout',
        eventKind: 'tool_call',
        summary: 'spawn agent',
        evidence: [],
        confidence: 'source',
      },
    }));

    expect(markup).toContain('json-fold-view');
    expect(markup).toContain('JSON block at line');
    expect(markup).toContain('task_name');
    expect(markup).toContain('runtime_probe');
  });

  it('renders exec_command arguments as shell with structured options', () => {
    const command = `${'patch-line\n'.repeat(1_500)}*** End Patch`;
    const serializedArguments = JSON.stringify({ cmd: command, workdir: 'E:/fixture' });
    const model = buildAgentEventPresentation({
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', arguments: serializedArguments },
    }, {
      profileId: 'codex-rollout', eventKind: 'tool_call', summary: 'exec command', evidence: [], confidence: 'source',
    });

    const section = model?.sections.find((candidate) => candidate.title === 'Arguments');
    expect(section?.language).toBe('shell');
    expect(section?.truncated).toBe(true);
    expect(section?.copyText).toBe(serializedArguments);
    expect(section?.functionCall?.name).toBe('exec_command');
    expect(section?.functionCall?.command.code).toContain('patch-line');
    expect(section?.functionCall?.options?.code).toContain('E:/fixture');
    expect(section?.fullText).toContain('*** End Patch');

    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value: {
        type: 'response_item',
        payload: { type: 'function_call', name: 'exec_command', arguments: serializedArguments },
      },
      profile: {
        profileId: 'codex-rollout', eventKind: 'tool_call', summary: 'exec command', evidence: [], confidence: 'source',
      },
    }));
    expect(markup).toContain('Command');
    expect(markup).toContain('Options');
    expect(markup).toContain('Show full');
  });

  it('keeps oversized serialized command arguments on the bounded generic preview', () => {
    const serializedArguments = JSON.stringify({ cmd: 'x'.repeat(128 * 1024), workdir: 'E:/fixture' });
    const model = buildAgentEventPresentation({
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', arguments: serializedArguments },
    }, {
      profileId: 'codex-rollout', eventKind: 'tool_call', summary: 'large exec command', evidence: [], confidence: 'source',
    });

    const section = model?.sections.find((candidate) => candidate.title === 'Arguments');
    expect(section?.functionCall).toBeUndefined();
    expect(section?.truncated).toBe(true);
    expect(section?.code?.length).toBeLessThan(8_100);
  });

  it('activates nested patch highlighting only for an explicit complete patch command', () => {
    const command = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: src/retry.ts\n@@\n-export const retry = false;\n+export const retry = true;\n*** End Patch";
    const value = {
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: command }) },
    };
    const profile = {
      profileId: 'codex-rollout' as const,
      eventKind: 'tool_call' as const,
      actor: 'assistant' as const,
      summary: 'patch',
      evidence: [],
      confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections.find((section) => section.title === 'Arguments')?.functionCall?.command.mode).toBe('patch');
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('code-token-patch-meta');
    expect(markup).toContain('code-token-patch-add');
    expect(markup).toContain('code-token-keyword');
  });

  it('keeps structured shell function-call output readable with JSON detection and full copy', () => {
    const output = JSON.stringify({
      status: 'completed',
      stdout: '# Build\n\n- passed',
      command: 'pnpm test',
    }, null, 2);
    const value = {
      type: 'response_item',
      payload: { type: 'custom_tool_call_output', call_id: 'call-shell', output },
    };
    const profile = {
      profileId: 'codex-rollout' as const,
      eventKind: 'tool_result' as const,
      actor: 'tool' as const,
      summary: 'shell output',
      evidence: [],
      confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Tool result', text: output }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('Tool result content');
    expect(markup).toContain('Detected: json');
    expect(markup).toContain('json-fold-view');
    expect(markup).toContain('status');
    expect(markup).toContain('call-shell');
    expect(model?.sections.find((section) => section.title === 'Tool result')?.contentMode).toBe('json');
  });

  it('uses shell syntax highlighting for fenced command output', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'exec-shell',
          command: ['sh', '-c', 'echo ready'],
          formatted_output: '```sh\nif [ -f package.json ]; then echo "ready"; fi\n```',
        },
      },
    };
    const profile = {
      profileId: 'codex-rollout' as const,
      eventKind: 'tool_call' as const,
      actor: 'assistant' as const,
      summary: 'shell output',
      evidence: [],
      confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'formatted output', text: expect.stringContaining('```sh') }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('formatted output content');
    expect(markup).toContain('>sh</span>');
    expect(markup).toContain('code-token-keyword');
    expect(markup).toContain('ready');
  });

  it('routes plain command output to a conservative code container when signals are strong', () => {
    const value = {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          type: 'CommandExecution',
          id: 'exec-rust',
          stdout: 'use std::path::Path;\nfn main() { let value = 1; println!("{value}"); }',
        },
      },
    };
    const profile = {
      profileId: 'codex-rollout' as const,
      eventKind: 'tool_result' as const,
      actor: 'tool' as const,
      summary: 'rust output',
      evidence: [],
      confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections.find((section) => section.title === 'stdout')).toMatchObject({
      contentMode: 'code',
      codeLanguage: 'rust',
    });
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('>Code</button>');
    expect(markup).toContain('code-token-keyword');
  });

  it('gives generic dataset text fields a readable content container', () => {
    const value = {
      text: "McKinley Heating Service Experts Heating & Air Conditioning\n\nDon't think you need all the bells and whistles? No problem.",
      label: 'c4 sample',
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'generic', eventKind: 'other', summary: 'c4 sample', evidence: [], confidence: 'source',
    });
    expect(model?.title).toBe('Dataset · text');
    expect(model?.sections[0]).toMatchObject({
      title: 'Text',
      text: expect.stringContaining('McKinley Heating'),
      richText: false,
    });
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value,
      profile: { profileId: 'generic', eventKind: 'other', summary: 'c4 sample', evidence: [], confidence: 'source' },
    }));
    expect(markup).toContain('Text content');
    expect(markup).toContain('McKinley Heating');
  });

  it('presents LLaMA-Factory messages by role while keeping training fields visible', () => {
    const value = {
      messages: [
        { role: 'user', content: [{ type: 'text', value: 'Explain OPFS.' }], loss_weight: 0 },
        { role: 'assistant', content: [{ type: 'text', value: '## OPFS\n\nIt is browser storage.' }], loss_weight: 1 },
      ],
    };
    const model = buildAgentEventPresentation(value, {
      profileId: 'generic', eventKind: 'other', summary: 'messages', evidence: [], confidence: 'source',
    });
    expect(model?.title).toBe('Dataset · messages');
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Message 1 · user', text: 'Explain OPFS.', richText: false }),
      expect.objectContaining({ title: 'Message 2 · assistant', text: '## OPFS\n\nIt is browser storage.', richText: true }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile: {
      profileId: 'generic', eventKind: 'other', summary: 'messages', evidence: [], confidence: 'source',
    } }));
    expect(markup).toContain('Message 1 · user content');
    expect(markup).toContain('<h2>OPFS</h2>');
  });

  it('presents Alpaca and preference columns without treating every field as Markdown', () => {
    const alpaca = buildAgentEventPresentation({
      instruction: 'Write a short answer',
      input: 'About JSONL',
      output: '## Answer\n\nUse one JSON object per line.',
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'alpaca', evidence: [], confidence: 'source',
    });
    expect(alpaca?.kind).toBe('instruction');
    expect(alpaca?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Prompt', richText: false }),
      expect.objectContaining({ title: 'Input', richText: false }),
      expect.objectContaining({ title: 'Response', richText: true }),
    ]));
    const preference = buildAgentEventPresentation({ chosen: 'good', rejected: 'bad' }, {
      profileId: 'generic', eventKind: 'other', summary: 'preference', evidence: [], confidence: 'source',
    });
    expect(preference?.kind).toBe('preference');
    expect(preference?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Chosen', text: 'good' }),
      expect.objectContaining({ title: 'Rejected', text: 'bad' }),
    ]));
  });

  it('presents QA columns without changing source values or rendering questions as Markdown', () => {
    const value = { question: '## Question', context: '## Source context', answer: '## Answer', unknown: { retained: true } };
    const before = JSON.stringify(value);
    const profile = {
      profileId: 'generic' as const, eventKind: 'other' as const, summary: 'QA', evidence: [], confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.kind).toBe('qa');
    expect(model?.sections).toEqual([
      expect.objectContaining({ title: 'Question', text: '## Question', richText: false }),
      expect.objectContaining({ title: 'Context', text: '## Source context', richText: false }),
      expect.objectContaining({ title: 'Answer', text: '## Answer', richText: true }),
    ]);
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('<h2>Answer</h2>');
    expect(markup).not.toContain('<h2>Question</h2>');
    expect(markup).not.toContain('<h2>Source context</h2>');
    expect(JSON.stringify(value)).toBe(before);
  });

  it.each(['question', 'answer'])('presents a partial QA row with only %s', (key) => {
    const model = buildAgentEventPresentation({ [key]: 'Available QA text' }, {
      profileId: 'generic', eventKind: 'other', summary: 'QA', evidence: [], confidence: 'source',
    });
    expect(model?.kind).toBe('qa');
    expect(model?.sections).toEqual([expect.objectContaining({
      title: key === 'question' ? 'Question' : 'Answer', text: 'Available QA text', richText: key === 'answer',
    })]);
  });

  it.each([0, false, '', 'positive', ['sports', 'news'], { score: 0 }, null].map((label) => ({ label })))('keeps classification label $label visible', ({ label }) => {
    const value = { text: 'Classification sample', label };
    const before = JSON.stringify(value);
    const model = buildAgentEventPresentation(value, {
      profileId: 'generic', eventKind: 'other', summary: 'classification', evidence: [], confidence: 'source',
    });
    const section = model?.sections.find((candidate) => candidate.title === 'Label');
    expect(section).toBeDefined();
    if (label === '') expect(section?.code).toBe('""');
    else if (typeof label === 'string') expect(section?.text).toBe(label);
    else expect(JSON.parse(section?.code ?? 'missing')).toEqual(label);
    expect(model?.sections.filter((candidate) => candidate.title === 'Text')).toHaveLength(1);
    expect(JSON.stringify(value)).toBe(before);
  });

  it('keeps unrelated scalar rows on the ordinary tree and bounds long QA text', () => {
    const profile = {
      profileId: 'generic' as const, eventKind: 'other' as const, summary: 'dataset', evidence: [], confidence: 'source' as const,
    };
    expect(buildAgentEventPresentation({ context: 'Unrelated metadata', label: 0 }, profile)).toBeUndefined();
    const model = buildAgentEventPresentation({ question: 'Question', answer: 'a'.repeat(270_000) }, profile);
    const answer = model?.sections.find((section) => section.title === 'Answer');
    expect(answer).toMatchObject({ truncated: true, previewOnly: true });
    expect(answer?.text).toHaveLength(8_000);
    expect(answer?.fullText).toBeUndefined();
  });

  it.each([
    ['messages', 'Message'], ['conversations', 'Conversation'], ['chosen_messages', 'Chosen'], ['rejected_messages', 'Rejected'],
  ])('discloses the bounded %s preview without reading later entries', (key, label) => {
    const messages = Array.from({ length: 33 }, (_, index) => ({
      role: index % 2 === 0 ? 'human' : 'gpt', content: `Message ${index + 1}`,
    }));
    Object.defineProperty(messages, 32, { get: () => { throw new Error('Read outside the message preview'); } });
    const model = buildAgentEventPresentation({ [key]: messages }, {
      profileId: 'generic', eventKind: 'other', summary: 'messages', evidence: [], confidence: 'source',
    });
    expect(model?.sections).toHaveLength(33);
    expect(model?.sections[0]).toMatchObject({ title: `${label} 1 · user`, richText: false });
    expect(model?.sections[31]).toMatchObject({ title: `${label} 32 · assistant`, richText: true });
    expect(model?.sections[32]).toMatchObject({
      title: `${label} preview`, text: 'Preview covers the first 32 of 33 entries. 1 additional entry is available in Raw.',
    });
  });

  it('only adds message preview disclosure when entries remain', () => {
    const profile = {
      profileId: 'generic' as const, eventKind: 'other' as const, summary: 'messages', evidence: [], confidence: 'source' as const,
    };
    const message = { role: 'user', content: 'Source message' };
    const atLimit = buildAgentEventPresentation({ messages: Array.from({ length: 32 }, () => message) }, profile);
    expect(atLimit?.sections).toHaveLength(32);
    expect(atLimit?.sections.some((section) => section.title === 'Message preview')).toBe(false);
    const overLimit = buildAgentEventPresentation({ messages: Array.from({ length: 35 }, () => message) }, profile);
    expect(overLimit?.sections[32]?.text).toBe('Preview covers the first 32 of 35 entries. 3 additional entries are available in Raw.');
  });

  it('does not repeat a generic batch output as both response and tool result', () => {
    const model = buildAgentEventPresentation({
      input: 'Write a bounded answer',
      output: 'Processed answer',
      status: 'success',
      processed_at: 1_719_982_542.91395,
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'output', evidence: [], confidence: 'source',
    });

    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Input', text: 'Write a bounded answer' }),
      expect.objectContaining({ title: 'Response', text: 'Processed answer' }),
    ]));
    expect(model?.sections.filter((section) => section.title === 'Tool result')).toHaveLength(0);
  });

  it('renders prompt/completion and knowledge metadata in generic dataset details', () => {
    const instruction = buildAgentEventPresentation({
      prompt: 'Write a bounded answer',
      completion: 'The answer is bounded.',
      metadata: { type: 'instruction', source_id: 1 },
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'instruction', evidence: [], confidence: 'source',
    });
    expect(instruction?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Prompt', text: 'Write a bounded answer' }),
      expect.objectContaining({ title: 'Completion', text: 'The answer is bounded.' }),
      expect.objectContaining({ title: 'Metadata', language: 'json' }),
    ]));

    const knowledge = buildAgentEventPresentation({
      id: 1, title: 'Knowledge title', content: 'Knowledge body', category: 'docs', tags: ['jsonl', 'dataset'],
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'content', evidence: [], confidence: 'source',
    });
    expect(knowledge?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Title', text: 'Knowledge title' }),
      expect.objectContaining({ title: 'Content', text: 'Knowledge body' }),
      expect.objectContaining({ title: 'Category', text: 'docs' }),
      expect.objectContaining({ title: 'Tags', language: 'json' }),
    ]));
    expect(knowledge?.sections.filter((section) => section.title === 'Content')).toHaveLength(1);
  });

  it('keeps pretraining text, token ids and declared token count visible', () => {
    const model = buildAgentEventPresentation({
      id: 1, text: 'Training text', tokens: [12, 34, 56], token_count: 3,
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'text', evidence: [], confidence: 'source',
    });
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Text', text: 'Training text' }),
      expect.objectContaining({ title: 'Tokens', language: 'json' }),
      expect.objectContaining({ title: 'Token count', text: '3' }),
    ]));
    expect(model?.sections.filter((section) => section.title === 'Text')).toHaveLength(1);
    expect(model?.sections.some((section) => section.title === 'Prompt')).toBe(false);
  });

  it.each([undefined, 'training_record'])('keeps Generic dataset fields at the row root with type %s', (type) => {
    const model = buildAgentEventPresentation({
      ...(type === undefined ? {} : { type }),
      prompt: 'Row prompt', output: 'Row output', title: 'Row title', tags: ['row'],
      payload: { prompt: 'Nested prompt', output: 'Nested output', title: 'Nested title', tags: ['nested'] },
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'dataset', evidence: [], confidence: 'source',
    });

    expect(model?.sections).toEqual([
      expect.objectContaining({ title: 'Prompt', text: 'Row prompt' }),
      expect.objectContaining({ title: 'Response', text: 'Row output' }),
      expect.objectContaining({ title: 'Title', text: 'Row title' }),
      expect.objectContaining({ title: 'Tags', code: '[\n  "row"\n]' }),
    ]);
  });

  it('renders ShareGPT and VirtualHome dataset fields without hiding the physical row', () => {
    const sharegpt = buildAgentEventPresentation({
      conversations: [
        { from: 'human', value: 'Find the dictionary.' },
        { from: 'gpt', value: 'I will search.' },
      ],
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'conversations', evidence: [], confidence: 'source',
    });
    expect(sharegpt?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Conversation 1 · user', text: 'Find the dictionary.' }),
      expect.objectContaining({ title: 'Conversation 2 · assistant', text: 'I will search.' }),
    ]));

    const virtualhome = buildAgentEventPresentation({
      task: 'Find dictionary', description: 'Move towards the bookshelf.',
      action_list: ['Walk to bookshelf'], FailReasons: ['Not found'], SuccessOrFail: [false],
      revised_graph: { nodes: [] },
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'virtualhome', evidence: [], confidence: 'source',
    });
    expect(virtualhome?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Task', text: 'Find dictionary' }),
      expect.objectContaining({ title: 'Description', text: 'Move towards the bookshelf.' }),
      expect.objectContaining({ title: 'Action list', language: 'json' }),
      expect.objectContaining({ title: 'Failure reasons', language: 'json' }),
      expect.objectContaining({ title: 'Revised graph', language: 'json' }),
    ]));
  });

  it.each([undefined, null, [], [{ prompt: 'Nested prompt' }]])('keeps Generic row fields with a non-object payload %j', (payload) => {
    const model = buildAgentEventPresentation({
      prompt: 'Row prompt', output: 'Row output',
      ...(payload === undefined ? {} : { payload }),
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'dataset', evidence: [], confidence: 'source',
    });

    expect(model?.sections.map(({ title, text }) => ({ title, text }))).toEqual([
      { title: 'Prompt', text: 'Row prompt' }, { title: 'Response', text: 'Row output' },
    ]);
  });

  it('keeps explicitly typed Generic event envelopes bound to their payload', () => {
    const model = buildAgentEventPresentation({
      type: 'thread_item', prompt: 'Envelope metadata',
      payload: { type: 'message', prompt: 'Event prompt', output: 'Event output' },
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'event', evidence: [], confidence: 'source',
    });

    expect(model?.sections).toEqual([
      expect.objectContaining({ title: 'Prompt', text: 'Event prompt' }),
      expect.objectContaining({ title: 'Response', text: 'Event output' }),
    ]);
  });

  it.each(['tool_result', 'function_call', 'command_execution'])('keeps Generic %s envelopes bound to tool payloads', (type) => {
    const model = buildAgentEventPresentation({
      type, output: 'Envelope metadata',
      payload: { type, output: 'Tool output' },
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'tool', evidence: [], confidence: 'source',
    });

    expect(model?.sections).toEqual([expect.objectContaining({ title: 'Tool result', text: 'Tool output' })]);
  });

  it('preserves non-Generic payload selection without a top-level discriminator', () => {
    const model = buildAgentEventPresentation({
      prompt: 'Envelope metadata',
      payload: { type: 'message', role: 'assistant', content: 'Event message' },
    }, {
      profileId: 'codex-rollout', eventKind: 'message', summary: 'event', evidence: [], confidence: 'source',
    });

    expect(model?.sections).toEqual([expect.objectContaining({ title: 'Message', text: 'Event message' })]);
  });

  it('keeps prompt in preference data and distinct instruction/prompt columns', () => {
    const profile = {
      profileId: 'generic' as const, eventKind: 'other' as const, summary: 'dataset', evidence: [], confidence: 'source' as const,
    };
    const preference = buildAgentEventPresentation({
      prompt: 'Compare answers', chosen: 'good', rejected: 'bad', metadata: { type: 'preference' },
    }, profile);
    expect(preference?.kind).toBe('preference');
    expect(preference?.sections.map((section) => section.title)).toEqual(['Prompt', 'Chosen', 'Rejected', 'Metadata']);

    const combined = buildAgentEventPresentation({ instruction: 'Instruction column', prompt: 'Prompt column' }, profile);
    expect(combined?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Instruction', text: 'Instruction column' }),
      expect.objectContaining({ title: 'Prompt', text: 'Prompt column' }),
    ]));
    const nullPrompt = buildAgentEventPresentation({ instruction: 'Instruction column', prompt: null }, profile);
    expect(nullPrompt?.sections.map((section) => section.title)).toEqual(['Prompt']);
  });

  it('preserves explicit tool result fallback under a Generic profile', () => {
    const model = buildAgentEventPresentation({ type: 'tool_result', result: 'Tool result body' }, {
      profileId: 'generic', eventKind: 'other', summary: 'tool result', evidence: [], confidence: 'source',
    });
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Tool result', text: 'Tool result body' }),
    ]));
  });

  it('keeps explicitly typed Generic tool output distinct from dataset output', () => {
    const model = buildAgentEventPresentation({ type: 'tool_result', output: 'Tool result body' }, {
      profileId: 'generic', eventKind: 'other', summary: 'tool result', evidence: [], confidence: 'source',
    });
    expect(model?.kind).toBe('tool_result');
    expect(model?.sections).toEqual([expect.objectContaining({ title: 'Tool result', text: 'Tool result body' })]);
    const call = buildAgentEventPresentation({ type: 'tool_call', input: { path: 'synthetic.txt' } }, {
      profileId: 'generic', eventKind: 'tool_call', summary: 'tool call', evidence: [], confidence: 'source',
    });
    expect(call?.sections.map((section) => section.title)).toEqual(['Tool call']);
  });

  it.each(['command_execution', 'function_call'])('preserves output on generic %s events', (type) => {
    const model = buildAgentEventPresentation({ type, input: 'arguments', output: 'result' }, {
      profileId: 'generic', eventKind: 'other', summary: 'tool event', evidence: [], confidence: 'source',
    });
    expect(model?.sections.filter((section) => section.title === 'Tool call')).toEqual([
      expect.objectContaining({ code: 'arguments' }),
    ]);
    expect(model?.sections.filter((section) => section.title === 'Tool result')).toEqual([
      expect.objectContaining({ text: 'result' }),
    ]);
    expect(model?.sections.some((section) => section.title === 'Response')).toBe(false);
  });

  it('treats thread and turn items as structured containers', () => {
    const thread = buildAgentEventPresentation({
      type: 'thread_item',
      payload: { type: 'message', role: 'user', text: 'line one\nline two' },
    });
    const turn = buildAgentEventPresentation({
      type: 'turn_item',
      payload: { turn_id: 't-9', status: 'completed' },
    });

    expect(thread?.sections[0]?.text).toBe('line one\nline two');
    expect(turn?.metadata).toContainEqual({ label: 'turn', value: 't-9' });
  });

  it('keeps long event text available behind an explicit full-view control', () => {
    const longText = 'line\n'.repeat(2_500);
    const model = buildAgentEventPresentation({ type: 'message', role: 'developer', content: longText }, {
      profileId: 'codex-rollout', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source',
    });
    expect(model?.sections[0]?.truncated).toBe(true);
    expect(model?.sections[0]?.fullText).toBe(longText);
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value: { type: 'message', role: 'developer', content: longText },
      profile: { profileId: 'codex-rollout', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source' },
    }));
    expect(markup).toContain('Show full');
    expect(markup).toContain('Preview limited');
    expect(markup).not.toContain('[preview truncated]');
  });

  it('can auto-expand the first complete long section for a selected detail row', () => {
    const longText = 'line\n'.repeat(2_500);
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value: { type: 'message', role: 'developer', content: longText },
      profile: { profileId: 'codex-rollout', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source' },
      autoExpandFirstFullSection: true,
    }));

    expect(markup).toContain('Show preview');
    expect(markup).not.toContain('Show full');
    expect(markup).toContain('class="event-section-header"');
  });

  it('bounds nested text extraction before materializing a very large array', () => {
    const content = Array.from({ length: 20_000 }, (_, index) => ({ text: `entry-${index}` }));
    const model = buildAgentEventPresentation({ type: 'message', role: 'assistant', content }, {
      profileId: 'codex-rollout', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source',
    });

    const section = model?.sections[0];
    expect(section?.truncated).toBe(true);
    expect(section?.previewOnly).toBe(true);
    expect(section?.fullText).toBeUndefined();
    expect(section?.text?.length).toBeLessThan(8_100);
    expect(section?.text).not.toContain('[preview truncated]');
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, {
      value: { type: 'message', role: 'assistant', content },
      profile: { profileId: 'codex-rollout', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source' },
    }));
    expect(markup).toContain('Preview only');
    expect(markup).not.toContain('[preview truncated]');
  });

  it('presents current Claude control records with their semantic prompt content', () => {
    const value = {
      type: 'last-prompt',
      lastPrompt: 'Explain OPFS',
      sessionId: 'session-redacted',
    };
    const profile = {
      profileId: 'claude-code-session', eventKind: 'message' as const, actor: 'user' as const,
      sessionId: 'session-redacted', summary: 'Last prompt: Explain OPFS', evidence: [], confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);

    expect(model).toMatchObject({ title: 'Claude · last-prompt', kind: 'last-prompt' });
    expect(model?.metadata).toContainEqual({ label: 'role', value: 'user' });
    expect(model?.sections[0]).toMatchObject({ title: 'Prompt', text: 'Explain OPFS' });
  });

  it('renders Claude job timeline text as Markdown without promoting arbitrary text fields', () => {
    const value = {
      at: '2026-08-06T10:47:38.133Z',
      state: 'blocked',
      detail: 'Choose a plan',
      text: '## Delivery\n\n- **Index** sessions\n- Search traces',
    };
    const profile = {
      profileId: 'claude-code-session', eventKind: 'message' as const, status: 'blocked',
      summary: 'Claude job blocked', evidence: [], confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);

    expect(model?.metadata).toContainEqual({ label: 'status', value: 'blocked' });
    expect(model?.sections[0]).toMatchObject({ title: 'Message', richText: true });
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('<h2>Delivery</h2>');
    expect(markup).toContain('<strong>Index</strong>');
    expect(markup).toContain('<li>Search traces</li>');

    const arbitrary = buildAgentEventPresentation(
      { type: 'message', text: '## A log heading' },
      { profileId: 'structured-application-log', eventKind: 'log', summary: 'log', evidence: [], confidence: 'source' },
    );
    expect(arbitrary?.sections[0]?.richText).not.toBe(true);
  });

  it('renders Claude assistant text blocks as Markdown while keeping user prompts selectable as text', () => {
    const assistant = {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: '## Result\n\n**Done**' }] },
    };
    const model = buildAgentEventPresentation(assistant, {
      profileId: 'claude-code-session', eventKind: 'message', actor: 'assistant', summary: 'Result', evidence: [], confidence: 'source',
    });
    expect(model?.sections[0]).toMatchObject({ richText: true });
  });

  it('renders Claude message content blocks instead of falling back to a generic payload', () => {
    const value = {
      type: 'user',
      sessionId: 'session-redacted',
      message: {
        role: 'user',
        content: [{
          tool_use_id: 'tool-redacted',
          type: 'tool_result',
          content: '{"path":"F:/fixture","files":2}',
          is_error: false,
        }],
      },
    };
    const profile = {
      profileId: 'claude-code-session', eventKind: 'tool_result' as const, actor: 'tool' as const,
      sessionId: 'session-redacted', toolCallId: 'tool-redacted', summary: 'Tool result',
      evidence: [], confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);

    expect(model?.sections[0]).toMatchObject({ title: 'Tool result', text: '{"path":"F:/fixture","files":2}' });
    expect(model?.sections.some((section) => section.title === 'Payload')).toBe(false);
    expect(model?.metadata).toContainEqual({ label: 'tool use id', value: 'tool-redacted' });
    expect(model?.metadata).toContainEqual({ label: 'error', value: 'false' });

    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup).toContain('F:/fixture');
    expect(markup).toContain('Tool result');
  });

  it('projects bounded top-level Claude toolUseResult fields into typed sections', () => {
    const cases = [
      {
        result: {
          type: 'text',
          file: { filePath: 'F:/fixture/read.txt', content: 'line one\nline two', startLine: 1, numLines: 2, totalLines: 2 },
        },
        expected: ['Read · F:/fixture/read.txt · from line 1 · 2 lines', 'Read metadata'],
      },
      {
        result: {
          filePath: 'F:/fixture/edit.txt',
          oldString: 'before',
          newString: 'after',
          structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+after'] }],
          originalFile: 'do not render this complete source',
        },
        expected: ['Changes'],
      },
      { result: { stdout: 'out', stderr: 'err', interrupted: false }, expected: ['stdout', 'stderr', 'Tool source metadata'] },
      { result: { filenames: ['F:/fixture/a.txt'], content: 'a.txt:1:match' }, expected: ['Files', 'Matches'] },
      { result: { old_source: 'print(1)', new_source: 'print(2)', notebook_path: 'F:/fixture/demo.ipynb' }, expected: ['Cell changes'] },
      { result: { taskId: 'task-redacted', backgroundTaskId: 'bg-redacted', interrupted: true }, expected: ['Tool source metadata'] },
    ];
    for (const { result, expected } of cases) {
      const value = {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-redacted', content: 'ok' }] },
        toolUseResult: result,
      };
      const model = buildAgentEventPresentation(value, {
        profileId: 'claude-code-session', eventKind: 'tool_result', actor: 'tool',
        summary: 'tool result', evidence: [], confidence: 'source',
      });
      for (const title of expected) expect(model?.sections.some((section) => section.title === title)).toBe(true);
      expect(model?.sections.some((section) => section.title === 'Tool metadata' && section.code?.includes('original source'))).toBe(false);
    }
    const diffModel = buildAgentEventPresentation({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-redacted', content: 'ok' }] },
      toolUseResult: { filePath: 'F:/fixture/edit.txt', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+after'] }] },
    }, { profileId: 'claude-code-session', eventKind: 'tool_result', actor: 'tool', summary: 'edit', evidence: [], confidence: 'source' });
    expect(renderToStaticMarkup(React.createElement(AgentEventPresentation, { value: {
      type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] },
      toolUseResult: { filePath: 'F:/fixture/edit.txt', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-before', '+after'] }] },
    }, profile: { profileId: 'claude-code-session', eventKind: 'tool_result', actor: 'tool', summary: 'edit', evidence: [], confidence: 'source' } }))).toContain('diff-line-add');
    expect(diffModel?.sections.find((section) => section.title === 'Changes')).toMatchObject({ language: 'diff' });
  });

  it('renders Claude attachment text, rendered content, and MCP added blocks', () => {
    const value = {
      type: 'attachment',
      attachment: {
        type: 'mcp_instructions_delta',
        text: 'Model attachment text',
        addedBlocks: ['# MCP Server Instructions', 'Use the tool safely'],
      },
      rendered: [{ content: 'Rendered attachment text' }],
    };
    const profile = {
      profileId: 'claude-code-session', eventKind: 'checkpoint' as const, actor: 'system' as const,
      summary: 'Attachment', evidence: [], confidence: 'source' as const,
    };

    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Attachment text', text: 'Model attachment text' }),
      expect.objectContaining({ title: 'Added blocks', text: '# MCP Server Instructions\nUse the tool safely' }),
      expect.objectContaining({ title: 'Rendered content', text: 'Rendered attachment text' }),
    ]));
    expect(model?.sections.some((section) => section.title === 'Payload')).toBe(false);
  });

  it('renders Claude prompt snapshots with system prompt, tool descriptions, and nested rendered text', () => {
    const model = buildAgentEventPresentation({
      type: 'attachment',
      attachment: {
        type: 'prompt_snapshot',
        systemPrompt: ['System instruction one', 'System instruction two'],
        tools: [
          { name: 'Agent', description: 'Launch a bounded child agent.' },
          { name: 'Read', description: 'Read a file from the workspace.' },
        ],
      },
      rendered: [{ attachment: { type: 'model', text: 'Rendered model attachment text' } }],
    }, {
      profileId: 'claude-code-session', eventKind: 'checkpoint' as const, actor: 'system' as const,
      summary: 'Prompt snapshot', evidence: [], confidence: 'source' as const,
    });

    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'System prompt', text: 'System instruction one\nSystem instruction two', richText: true }),
      expect.objectContaining({ title: 'Tool description · Agent', text: 'Launch a bounded child agent.' }),
      expect.objectContaining({ title: 'Tool description · Read', text: 'Read a file from the workspace.' }),
      expect.objectContaining({ title: 'Rendered content', text: 'Rendered model attachment text' }),
    ]));
  });

  it('keeps an empty Claude timeline text field useful through its detail value', () => {
    const model = buildAgentEventPresentation(
      { at: '2026-08-06T10:33:35.710Z', state: 'working', detail: 'Indexing source', text: '' },
      { profileId: 'claude-code-session', eventKind: 'observation', status: 'working', summary: 'Indexing source', evidence: [], confidence: 'source' },
    );
    expect(model?.sections[0]).toMatchObject({ title: 'Detail', text: 'Indexing source', richText: false });
  });

  it('presents Claude history display as a bounded message section', () => {
    const model = buildAgentEventPresentation({
      display: 'Inspect the failing parser',
      pastedContents: {},
      timestamp: 1788055860000,
      project: 'C:/redacted/project',
      sessionId: 'session-history-redacted',
    }, {
      profileId: 'claude-code-session', eventKind: 'message', actor: 'user', summary: 'Claude command', evidence: [], confidence: 'source',
    });
    expect(model?.sections[0]).toMatchObject({ title: 'Message', text: 'Inspect the failing parser', richText: false });
    expect(model?.metadata).toContainEqual({ label: 'project', value: 'C:/redacted/project' });
  });

  it('renders Pi thinking, tool calls, tool results, and system tool declarations', () => {
    const profile = {
      profileId: 'pi-coding-agent', eventKind: 'message' as const, actor: 'assistant' as const,
      toolCallId: 'tool-call-redacted', summary: 'Pi assistant', evidence: [], confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation({
      type: 'message',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Inspect the source' },
          { type: 'toolCall', id: 'tool-call-redacted', name: 'read', arguments: { path: 'README.md' } },
          { type: 'text', text: 'Done' },
        ],
      },
    }, profile);
    expect(model?.title).toBe('Pi · message');
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'thinking 1', text: 'Inspect the source' }),
      expect.objectContaining({ title: 'Tool call · read', code: expect.stringContaining('README.md') }),
      expect.objectContaining({ title: 'text 3', text: 'Done' }),
    ]));

    const system = buildAgentEventPresentation({
      type: 'message',
      message: {
        role: 'system',
        content: '',
        sections: { preamble: 'System preamble' },
        toolsAdded: [{ name: 'read', description: 'Read files', parameters: { type: 'object' } }],
      },
    }, { ...profile, eventKind: 'checkpoint', actor: 'system' });
    expect(system?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'System section · preamble', text: 'System preamble' }),
      expect.objectContaining({ title: 'Tool declaration · read', text: 'Read files' }),
      expect.objectContaining({ title: 'Tool schema · read', code: expect.stringContaining('object') }),
    ]));

    const result = buildAgentEventPresentation({
      type: 'message',
      message: {
        role: 'toolResult',
        toolCallId: 'tool-call-redacted',
        content: [{ type: 'text', text: 'file contents' }, { type: 'image', data: 'redacted', mimeType: 'image/png' }],
        details: { truncated: false },
        nestedCalls: { complete: true, calls: [] },
        isError: false,
      },
    }, { ...profile, eventKind: 'tool_result', actor: 'tool' });
    expect(result?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'text 1', text: 'file contents' }),
      expect.objectContaining({ title: 'image 2', code: expect.stringContaining('image/png') }),
      expect.objectContaining({ title: 'Tool details', code: expect.stringContaining('truncated') }),
      expect.objectContaining({ title: 'Nested tool calls', code: expect.stringContaining('complete') }),
    ]));
  });

  it('renders Pi tool-result detail diffs and patches through the shared DiffView without changing source values', () => {
    const diff = ' 1 CRUD demo file\n-3 Counter: 0\n+3 Updated at step 2\n+4 Counter: 1\n';
    const patch = '--- redacted/demo.txt\n+++ redacted/demo.txt\n@@ -1,2 +1,3 @@\n CRUD demo file\n-Counter: 0\n+Updated at step 2\n+Counter: 1\n';
    const value = {
      type: 'message',
      message: {
        role: 'toolResult',
        toolCallId: 'tool-call-redacted',
        toolName: 'edit',
        content: [{ type: 'text', text: 'Successfully replaced 1 block.' }],
        details: { diff, patch, firstChangedLine: 3, providerExtension: { complete: true } },
        isError: false,
      },
    };
    const original = JSON.stringify(value);
    const profile = {
      profileId: 'pi-coding-agent', eventKind: 'tool_result' as const, actor: 'tool' as const,
      toolCallId: 'tool-call-redacted', toolName: 'edit', summary: 'Pi edit result', evidence: [], confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Details diff', language: 'diff', code: diff, fullText: diff, truncated: false }),
      expect.objectContaining({ title: 'Details patch', language: 'diff', code: patch, fullText: patch, truncated: false }),
      expect.objectContaining({ title: 'Tool details', language: 'json', code: expect.stringContaining('providerExtension') }),
    ]));
    const markup = renderToStaticMarkup(React.createElement(AgentEventPresentation, { value, profile }));
    expect(markup.match(/class="diff-toolbar"/g)).toHaveLength(2);
    expect(markup).toContain('diff-line-add');
    expect(markup).toContain('diff-line-remove');
    expect(markup).toContain('Details patch unified diff');
    expect(markup).toContain('>Updated at step 2</span>');
    expect(JSON.stringify(value)).toBe(original);
  });

  it('bounds Pi detail diff previews and preserves complete source only within the expanded budget', () => {
    const withinBudget = '+' + 'a'.repeat(9_000);
    const overBudget = '-' + 'b'.repeat(256 * 1024);
    const model = buildAgentEventPresentation({
      type: 'message',
      message: {
        role: 'toolResult',
        details: { diff: withinBudget, patch: overBudget },
      },
    }, {
      profileId: 'pi-coding-agent', eventKind: 'tool_result', actor: 'tool', summary: 'bounded result', evidence: [], confidence: 'source',
    });
    const diff = model?.sections.find((section) => section.title === 'Details diff');
    const patch = model?.sections.find((section) => section.title === 'Details patch');
    expect(diff).toMatchObject({ language: 'diff', fullText: withinBudget, truncated: true, previewOnly: false });
    expect(diff?.code).toBe(withinBudget.slice(0, 8_000));
    expect(patch).toMatchObject({ language: 'diff', truncated: true, previewOnly: true });
    expect(patch?.fullText).toBeUndefined();
    expect(patch?.code).toBe(overBudget.slice(0, 8_000));
  });

  it('keeps unknown Pi detail values in JSON and limits diff promotion to Pi tool results', () => {
    const value = {
      type: 'message',
      message: { role: 'toolResult', details: { diff: { unknown: true }, patch: 42, firstChangedLine: 3 } },
    };
    const profile = {
      profileId: 'pi-coding-agent', eventKind: 'tool_result' as const, actor: 'tool' as const,
      summary: 'unknown result', evidence: [], confidence: 'source' as const,
    };
    const model = buildAgentEventPresentation(value, profile);
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Details diff', language: 'json', code: expect.stringContaining('unknown') }),
      expect.objectContaining({ title: 'Details patch', language: 'json', code: '42' }),
      expect.objectContaining({ title: 'Tool details', language: 'json', code: expect.stringContaining('firstChangedLine') }),
    ]));
    const assistant = buildAgentEventPresentation({
      ...value, message: { role: 'assistant', details: { diff: '+text' } },
    }, { ...profile, eventKind: 'message', actor: 'assistant' });
    const generic = buildAgentEventPresentation({
      ...value, message: { role: 'toolResult', details: { diff: '+text' } },
    }, { ...profile, profileId: 'generic-jsonl' });
    expect(assistant?.sections.some((section) => section.language === 'diff')).toBe(false);
    expect(generic?.sections.some((section) => section.language === 'diff') ?? false).toBe(false);
  });

  it('renders Pi custom message text, images, type, display flag, and details', () => {
    const model = buildAgentEventPresentation({
      type: 'custom_message',
      id: 'custom-message-redacted',
      customType: 'extension_notice',
      display: true,
      content: [
        { type: 'text', text: 'Extension context is ready.' },
        { type: 'image', data: 'redacted-image-data', mimeType: 'image/png' },
      ],
      details: { source: 'extension-redacted', revision: 2 },
    }, {
      profileId: 'pi-coding-agent', eventKind: 'message', actor: 'agent', summary: 'custom message', evidence: [], confidence: 'source',
    });
    expect(model?.title).toBe('Pi · custom message');
    expect(model?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Custom type', text: 'extension_notice' }),
      expect.objectContaining({ title: 'Display', code: 'true' }),
      expect.objectContaining({ title: 'Custom text 1', text: 'Extension context is ready.' }),
      expect.objectContaining({ title: 'Custom image 2', code: expect.stringContaining('image/png') }),
      expect.objectContaining({ title: 'Custom details', code: expect.stringContaining('extension-redacted') }),
    ]));
  });

  it('does not inspect high-cardinality event fields beyond their display budgets', () => {
    let outOfBudgetReads = 0;
    const guarded = <T,>(length: number, value: T, boundary: number): T[] => {
      const items = Array.from({ length }, () => value);
      Object.defineProperty(items, boundary, {
        configurable: true,
        get() {
          outOfBudgetReads += 1;
          throw new Error('display budget was crossed');
        },
      });
      return items;
    };

    const toolOutput = guarded(514, { type: 'text', text: 'bounded' }, 512);
    expect(() => buildAgentEventPresentation({
      type: 'response_item',
      payload: { type: 'function_call_output', output: toolOutput },
    }, {
      profileId: 'codex-rollout', eventKind: 'tool_result', summary: 'output', evidence: [], confidence: 'source',
    })).not.toThrow();

    const command = guarded(10_002, 'argument', 10_000);
    command[0] = 'pwsh';
    expect(() => buildAgentEventPresentation({
      type: 'event_msg',
      payload: { type: 'item_completed', item: { type: 'CommandExecution', command } },
    }, {
      profileId: 'codex-rollout', eventKind: 'tool_result', summary: 'command', evidence: [], confidence: 'source',
    })).not.toThrow();

    const messageBlocks = guarded(10_002, { type: 'image', content: 'bounded' }, 10_000);
    expect(() => buildAgentEventPresentation({
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: messageBlocks },
    }, {
      profileId: 'codex-rollout', eventKind: 'message', actor: 'assistant', summary: 'message', evidence: [], confidence: 'source',
    })).not.toThrow();

    const changes = guarded(130, { path: 'bounded.txt', type: 'add', content: 'ok' }, 128);
    expect(() => buildAgentEventPresentation({
      type: 'event_msg',
      payload: { type: 'item_completed', item: { type: 'FileChange', changes } },
    }, {
      profileId: 'codex-rollout', eventKind: 'patch', summary: 'changes', evidence: [], confidence: 'source',
    })).not.toThrow();

    const content = guarded(34, { type: 'text', text: 'bounded' }, 32);
    const claude = buildAgentEventPresentation({
      type: 'assistant',
      message: { role: 'assistant', content },
    }, {
      profileId: 'claude-code-session', eventKind: 'message', summary: 'message', evidence: [], confidence: 'source',
    });
    expect(claude?.sections).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Additional content blocks', previewOnly: true }),
    ]));
    const dataset = buildAgentEventPresentation({
      text: 'Bounded dataset record',
      tags: guarded(514, 'tag', 512),
      tokens: guarded(514, 'token', 512),
      metadata: { values: guarded(514, 'value', 512) },
    }, {
      profileId: 'generic', eventKind: 'other', summary: 'dataset', evidence: [], confidence: 'source',
    });
    for (const title of ['Tags', 'Tokens', 'Metadata']) {
      expect(dataset?.sections.find((section) => section.title === title)).toEqual(
        expect.objectContaining({ language: 'json', previewOnly: true }),
      );
    }
    expect(outOfBudgetReads).toBe(0);
  });
});
