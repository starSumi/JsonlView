import { describe, expect, it, vi } from 'vitest';
import { SOURCE_INTAKE_MAX_BYTES } from '../../src/shared/contracts/intake';
import { isStudioSourceDrag, resolveStudioDrop, studioLocalFileUri, type StudioDropTransfer } from '../../src/webview/features/app-shell/studio-drop';

function transfer(files: File[] = [], uris = ''): StudioDropTransfer {
  return { files: files as unknown as FileList, types: ['Files'], getData: (type) => type === 'text/uri-list' ? uris : '' };
}

describe('bounded Studio source drop', () => {
  it('ignores ordinary text drags so reader editing stays native', () => {
    expect(isStudioSourceDrag({ types: ['text/plain'] })).toBe(false);
    expect(isStudioSourceDrag({ types: ['Files'] })).toBe(true);
    expect(isStudioSourceDrag({ types: ['text/uri-list'] })).toBe(true);
    expect(isStudioSourceDrag(null)).toBe(false);
  });

  it('keeps file URIs as source references without reading large files', async () => {
    const slice = vi.fn(() => { throw new Error('Must not read source reference'); });
    const file = { name: 'large.jsonl', size: 8_000_000_000, slice } as unknown as File;
    expect(await resolveStudioDrop(transfer([file], '# comment\r\nfile:///F:/large.jsonl'))).toMatchObject({
      type: 'preview-uris', uris: ['file:///F:/large.jsonl'],
    });
    expect(slice).not.toHaveBeenCalled();
  });

  it('prefers an exposed Electron local file path and escapes special characters', async () => {
    const slice = vi.fn();
    const file = { name: 'a #?.jsonl', path: 'F:\\资料\\a #?.jsonl', size: 4_000_000, slice } as unknown as File;
    const result = await resolveStudioDrop(transfer([file]));
    expect(result).toMatchObject({ type: 'preview-uris', uris: ['file:///F:/%E8%B5%84%E6%96%99/a%20%23%3F.jsonl'] });
    expect(slice).not.toHaveBeenCalled();
    expect(studioLocalFileUri('/tmp/source.ndjson')).toBe('file:///tmp/source.ndjson');
    expect(() => studioLocalFileUri('relative.jsonl')).toThrow('not local');
  });

  it('rejects large pathless files before invoking any read', async () => {
    const slice = vi.fn();
    await expect(resolveStudioDrop(transfer([{ name: 'source.jsonl', size: SOURCE_INTAKE_MAX_BYTES + 1, slice } as unknown as File])))
      .rejects.toThrow('Choose files');
    expect(slice).not.toHaveBeenCalled();
  });

  it('uses only a bounded inline copy when a pathless small source is dropped', async () => {
    const arrayBuffer = vi.fn(async () => new TextEncoder().encode('{"kind":"synthetic"}\n').buffer);
    const slice = vi.fn(() => ({ arrayBuffer }));
    const result = await resolveStudioDrop(transfer([{ name: 'source.ndjson', size: 21, slice } as unknown as File]));
    expect(slice).toHaveBeenCalledWith(0, SOURCE_INTAKE_MAX_BYTES + 1);
    expect(result).toEqual({ intakeProtocolVersion: 1, type: 'import-jsonl', text: '{"kind":"synthetic"}\n' });
  });

  it('preserves BOM, CRLF and multibyte UTF-8 bytes exactly in bounded inline copy', async () => {
    const original = new TextEncoder().encode('\uFEFF{"kind":"资料"}\r\n{"value":"é😀"}\r\n');
    const file = new File([original], 'source.jsonl');
    const result = await resolveStudioDrop(transfer([file]));
    expect(result.type).toBe('import-jsonl');
    if (result.type !== 'import-jsonl') throw new Error('Expected inline source');
    expect(new TextEncoder().encode(result.text)).toEqual(original);
  });

  it('rejects invalid UTF-8 without replacement or submitting changed bytes', async () => {
    const file = new File([new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x7d])], 'invalid.jsonl');
    await expect(resolveStudioDrop(transfer([file]))).rejects.toThrow('not valid UTF-8');
  });

  it.each([1_048_576, 1_048_577])('bounds the actual pathless drop at exactly %i UTF-8 bytes', async bytes => {
    const text = JSON.stringify('界'.repeat(349_524)) + ' '.repeat(bytes - 1_048_574);
    const original = new TextEncoder().encode(text);
    expect(original).toHaveLength(bytes);
    expect(() => JSON.parse(text)).not.toThrow();
    const read = vi.fn(async () => original.buffer);
    const slice = vi.fn(() => ({ arrayBuffer: read }));
    const file = { name: 'boundary.jsonl', size: original.byteLength, slice } as unknown as File;
    if (bytes > SOURCE_INTAKE_MAX_BYTES) {
      await expect(resolveStudioDrop(transfer([file]))).rejects.toThrow('Choose files');
      expect(slice).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    } else {
      const result = await resolveStudioDrop(transfer([file]));
      if (result.type !== 'import-jsonl') throw new Error('Expected inline transport');
      expect(result.intakeProtocolVersion).toBe(1);
      expect(result.text).toBe(text);
      expect(Buffer.from(result.text, 'utf8').equals(Buffer.from(original))).toBe(true);
      expect(slice).toHaveBeenCalledExactlyOnceWith(0, SOURCE_INTAKE_MAX_BYTES + 1);
    }
  });

  it.each(['https://example.com/source.jsonl', 'file://remote/source.jsonl', 'file:///F:/source.txt', 'file:///F:/source.jsonl?x=1',
    'file:///F:/%00source.jsonl', 'file:///F:/%zz.jsonl'])(
    'rejects unsupported or malformed URI %s without silently falling back', async (uri) => {
      await expect(resolveStudioDrop(transfer([], uri))).rejects.toThrow();
    },
  );

  it('rejects multiple sources and validates UTF-8 size of bounded fallback', async () => {
    await expect(resolveStudioDrop(transfer([], 'file:///F:/one.jsonl\nfile:///F:/two.jsonl'))).rejects.toThrow('one');
    const file = { name: 'source.jsonl', size: 20, slice: () => ({ arrayBuffer: async () =>
      new TextEncoder().encode('资'.repeat(SOURCE_INTAKE_MAX_BYTES / 2)).buffer }) } as unknown as File;
    await expect(resolveStudioDrop(transfer([file]))).rejects.toThrow('1 MiB');
  });
});
