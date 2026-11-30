import { describe, expect, it, vi } from 'vitest';
import { NativeDocumentNavigation } from '../../../src/extension/views/native-document-navigation';

const viewA = 'ad640cbd-7fd7-4d68-83d7-c434572eb771';
const viewB = 'bd640cbd-7fd7-4d68-83d7-c434572eb772';

describe('native editor activation edges', () => {
  it('seeds a fresh view once and ignores focus, visibility, READY and absent-selection observations', () => {
    const navigation = new NativeDocumentNavigation();
    const publish = vi.fn();
    let active = false;
    const editor = navigation.register(viewA, 'file:///a.jsonl', () => active, publish);
    const tab = {};
    expect(editor.activation()).toEqual({ version: 1, viewId: viewA, revision: 1 });
    navigation.observe(tab, 'file:///a.jsonl');
    expect(publish).not.toHaveBeenCalled();
    active = true;
    navigation.observe(tab, 'file:///a.jsonl');
    expect(publish).toHaveBeenCalledTimes(1);
    navigation.observe(undefined);
    navigation.observe(tab, 'file:///a.jsonl');
    active = false;
    navigation.observe(tab, 'file:///a.jsonl');
    active = true;
    navigation.observe(tab, 'file:///a.jsonl');
    expect(publish).toHaveBeenCalledTimes(1);
    expect(editor.activation().revision).toBe(1);
  });

  it('activates on a real switch through another native or non-native tab, scoped to the active editor', () => {
    const navigation = new NativeDocumentNavigation();
    const publishA = vi.fn(); const publishB = vi.fn();
    let selected = 'a';
    const a = navigation.register(viewA, 'file:///a.jsonl', () => selected === 'a', publishA);
    const b = navigation.register(viewB, 'file:///b.jsonl', () => selected === 'b', publishB);
    const tabA = {}; const tabB = {}; const textTab = {};
    navigation.observe(tabA, 'file:///a.jsonl');
    selected = 'b'; navigation.observe(tabB, 'file:///b.jsonl');
    selected = 'a'; navigation.observe(tabA, 'file:///a.jsonl');
    expect(publishA.mock.calls.map(([stamp]) => stamp.revision)).toEqual([1, 2]);
    expect(publishB.mock.calls.map(([stamp]) => stamp.revision)).toEqual([1]);
    navigation.observe(textTab);
    navigation.observe(tabA, 'file:///a.jsonl');
    expect(a.activation().revision).toBe(3);
    expect(b.activation().revision).toBe(1);
    expect(publishB).toHaveBeenCalledTimes(1);
  });

  it('handles a preview tab replacing its URI and never publishes a disposed or inactive split editor', () => {
    const navigation = new NativeDocumentNavigation();
    const stale = vi.fn(); const publish = vi.fn();
    navigation.register(viewB, 'file:///a.jsonl', () => false, stale);
    const a = navigation.register(viewA, 'file:///a.jsonl', () => true, publish);
    const tab = {};
    navigation.observe(tab, 'file:///a.jsonl');
    navigation.observe(tab, 'file:///b.jsonl');
    const b = navigation.register(viewB, 'file:///b.jsonl', () => true, publish);
    navigation.observe(tab, 'file:///b.jsonl');
    expect(b.activation().revision).toBe(1);
    expect(stale).not.toHaveBeenCalled();
    a.dispose(); b.dispose();
    navigation.observe({}, 'file:///a.jsonl');
    navigation.observe({}, 'file:///b.jsonl');
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it('recognizes a preview URI replacement even when the intermediate custom editor has not resolved', () => {
    const navigation = new NativeDocumentNavigation();
    const publish = vi.fn(); const tab = {};
    navigation.register(viewA, 'file:///a.jsonl', () => true, publish);
    navigation.observe(tab, 'file:///a.jsonl');
    navigation.observe(tab, 'file:///unresolved.jsonl');
    navigation.observe(tab, 'file:///a.jsonl');
    expect(publish.mock.calls.map(([stamp]) => stamp.revision)).toEqual([1, 2]);
    navigation.observe(tab); // a non-native input can also replace the same preview tab
    navigation.observe(tab, 'file:///a.jsonl');
    expect(publish.mock.calls.map(([stamp]) => stamp.revision)).toEqual([1, 2, 3]);
  });
});
