import { describe, expect, it } from 'vitest';

import { checkMarkdown } from '../../scripts/check-docs-mermaid.mjs';

describe('Markdown Mermaid guard', () => {
  it('rejects an unescaped sequence message semicolon at its fence location', async () => {
    const source = '# Design\r\n\r\n```mermaid\r\nsequenceDiagram\r\nA->>B: Reads; then writes\r\n```\r\n';
    const failures = await checkMarkdown(source);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ line: 3, message: expect.any(String) });
  }, 30_000);

  it('checks nested fences of either kind and ignores Mermaid examples inside code fences', async () => {
    const source = [
      '````markdown', '```mermaid', 'not a diagram', '```', '````', '',
      '> ~~~mermaid', '> sequenceDiagram', '> A->>B: Reads#59; then writes', '> ~~~', '',
      '- Example', '  ```mermaid', '  not a diagram', '  ```',
    ].join('\n');
    const failures = await checkMarkdown(source);
    expect(failures.map(({ line }) => line)).toEqual([13]);
  });

  it('ignores fences inside HTML comments and preformatted HTML', async () => {
    const source = ['<!--', '```mermaid', 'not a diagram', '```', '-->', '',
      '<pre>', '```mermaid', 'not a diagram', '```', '</pre>'].join('\n');
    expect(await checkMarkdown(source)).toEqual([]);
  });
});
