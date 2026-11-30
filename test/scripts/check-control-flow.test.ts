import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkControlFlow, findControlFlowViolations } from '../../scripts/check-control-flow.mjs';

describe('control-flow contract', () => {
  it('locates each of the four scoped source patterns', () => {
    const file = 'src/sample.tsx';
    const source = [
      'if (outer) { if (middle) { if (inner) act(); } }',
      'const value = first ? alpha : (second ? beta : gamma);',
      'try { perform(); } catch (error) { if (error.message.includes("busy")) retry(); }',
      'try { cleanup(); } catch { /* best effort */ }',
    ].join('\n');

    expect(findControlFlowViolations(file, source)).toEqual([
      { file, line: 1, rule: 'MAX_IF_DEPTH' },
      { file, line: 2, rule: 'NO_NESTED_TERNARY' },
      { file, line: 3, rule: 'NO_DIRECT_MESSAGE_MATCH' },
      { file, line: 4, rule: 'NO_EMPTY_CATCH' },
    ]);
  });

  it('reports direct message comparisons and test calls at their source lines', () => {
    const file = 'sample.ts';
    const source = [
      'if (error.message === "busy") retry();',
      'if ("busy" != error?.["message"]) stop();',
      'if (/busy/i.test(error.message)) retry();',
      'if (pattern?.["test"](error?.message)) retry();',
      'if (error.message >= minimum) stop();',
    ].join('\n');

    expect(findControlFlowViolations(file, source)).toEqual([
      { file, line: 1, rule: 'NO_DIRECT_MESSAGE_MATCH' },
      { file, line: 2, rule: 'NO_DIRECT_MESSAGE_MATCH' },
      { file, line: 3, rule: 'NO_DIRECT_MESSAGE_MATCH' },
      { file, line: 4, rule: 'NO_DIRECT_MESSAGE_MATCH' },
      { file, line: 5, rule: 'NO_DIRECT_MESSAGE_MATCH' },
    ]);
  });

  it('allows else-if chains, independent callbacks, normalization and cleanup', () => {
    expect(findControlFlowViolations('sample.ts', [
      'if (first) act(); else if (second) act(); else if (third) act();',
      'if (outer) { if (inner) queue(() => { if (ready) act(); }); }',
      'const callback = present ? () => ready ? act() : skip() : undefined;',
      'try { perform(); } catch (error) { normalize(error.code); } finally { cleanup(); }',
      'log(error.message);',
      'logger.error(error.message);',
      'if (error.code === "BUSY" || /busy/i.test(error.code)) retry();',
      'const diagnostic = "failure: " + error.message;',
    ].join('\n'))).toEqual([]);
  });

  it('checks only the supplied files and rule pairs', async () => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    const file = 'test/scripts/fixtures/control-flow.ts.txt';
    await expect(checkControlFlow(root, {})).resolves.toEqual([]);
    await expect(checkControlFlow(root, { [file]: ['NO_EMPTY_CATCH'] })).resolves.toEqual([
      { file, line: 2, rule: 'NO_EMPTY_CATCH' },
    ]);
    await expect(checkControlFlow(root, { 'src/__absent_control_flow_target__.ts': ['NO_EMPTY_CATCH'] }))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });
});
