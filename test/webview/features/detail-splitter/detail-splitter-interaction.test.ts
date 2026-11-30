import { describe, expect, it, vi } from 'vitest';
import {
  createDetailSplitterInteraction,
  type DetailSplitterInteractionOptions,
  type DetailSplitterInteractionTargets,
  type DetailSplitterPointerEventHost,
} from '../../../../src/webview/features/detail-splitter';

type PointerEventName = 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture';
type PointerListener = (event: Pick<PointerEvent, 'pointerId' | 'clientX'> & { type?: string; target?: unknown }) => void;

class PointerHost implements DetailSplitterPointerEventHost {
  private readonly listeners = new Map<PointerEventName, Set<PointerListener>>();

  addEventListener(type: PointerEventName, listener: PointerListener): void {
    const listeners = this.listeners.get(type) ?? new Set<PointerListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: PointerEventName, listener: PointerListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: PointerEventName, pointerId: number, clientX = 0, target?: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ pointerId, clientX, type, target });
  }

  count(type: PointerEventName): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function fixture(overrides: Partial<DetailSplitterInteractionOptions> = {}) {
  const events: string[] = [];
  const widths: number[] = [];
  const pointerEvents = new PointerHost();
  const classes = new Set<string>();
  const options: DetailSplitterInteractionOptions = {
    readContainerWidth: () => 1200,
    readPointerStartWidth: () => 400,
    readKeyboardStartWidth: () => 400,
    setWidth: (width) => widths.push(width),
    pauseFollowing: () => events.push('pause'),
    ...overrides,
  };
  const targets: DetailSplitterInteractionTargets = {
    pointerEvents,
    bodyClassList: {
      add: (className) => { events.push('class:add'); classes.add(className); },
      remove: (className) => { events.push('class:remove'); classes.delete(className); },
    },
  };
  const interaction = createDetailSplitterInteraction(options, targets);
  return { events, widths, pointerEvents, classes, interaction };
}

function pointerDown(currentTarget: {
  setPointerCapture(pointerId: number): void;
  releasePointerCapture?(pointerId: number): void;
}, overrides: Partial<{ button: number; pointerId: number; clientX: number }> = {}) {
  return { button: 0, pointerId: 7, clientX: 100, currentTarget, ...overrides };
}

describe('detail splitter interactions', () => {
  it('reuses the interaction owner for left panes with current container bounds and normal arrow direction', () => {
    let container = 900;
    const test = fixture({ direction: 1, bodyClassName: 'is-resizing-left-pane', readContainerWidth: () => container,
      clampWidth: (desired, width) => Math.max(100, Math.min(width - 100, desired)) });
    test.interaction.onPointerDown(pointerDown({ setPointerCapture: vi.fn() }));
    test.pointerEvents.emit('pointermove', 7, 150);
    expect(test.widths.at(-1)).toBe(450);
    container = 400;
    test.pointerEvents.emit('pointermove', 7, 160);
    expect(test.widths.at(-1)).toBe(300);
    test.interaction.onKeyDown({ key: 'ArrowLeft', shiftKey: false, preventDefault: vi.fn() });
    expect(test.widths.at(-1)).toBe(300);
    expect(test.classes.has('is-resizing-left-pane')).toBe(true);
    test.interaction.dispose();
    expect(test.classes.size).toBe(0);
  });

  it('retires an exact lost capture and consumes resize Escape without publishing another width', () => {
    const test = fixture({ captureEscape: true });
    const splitter = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
    test.interaction.onPointerDown(pointerDown(splitter));
    test.pointerEvents.emit('lostpointercapture', 8, 0, splitter);
    expect(test.classes.size).toBe(1);
    test.pointerEvents.emit('lostpointercapture', 7, 0, { setPointerCapture: vi.fn() });
    expect(test.classes.size).toBe(1);
    test.pointerEvents.emit('lostpointercapture', 7, 0, splitter);
    expect(test.classes.size).toBe(0);
    expect(test.pointerEvents.count('lostpointercapture')).toBe(0);
    test.interaction.onPointerDown(pointerDown(splitter));
    const preventDefault = vi.fn(); const stopPropagation = vi.fn();
    test.interaction.onKeyDown({ key: 'Escape', shiftKey: false, preventDefault, stopPropagation });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(test.classes.size).toBe(0);
    expect(splitter.releasePointerCapture).toHaveBeenCalledWith(7);
    test.pointerEvents.emit('pointermove', 7, 80);
    expect(test.widths).toEqual([]);
  });
  it('resizes by pointer delta and cleans up listeners on pointerup', () => {
    const test = fixture();
    const splitter = { setPointerCapture: vi.fn() };
    test.interaction.onPointerDown(pointerDown(splitter));
    expect(splitter.setPointerCapture).toHaveBeenCalledWith(7);
    expect(test.classes.has('is-resizing-detail')).toBe(true);
    expect(test.events[0]).toBe('pause');

    test.pointerEvents.emit('pointermove', 7, 80);
    expect(test.widths).toEqual([420]);
    test.pointerEvents.emit('pointerup', 7);
    expect(test.classes.has('is-resizing-detail')).toBe(false);
    expect(test.pointerEvents.count('pointermove')).toBe(0);
    expect(test.pointerEvents.count('pointerup')).toBe(0);
    expect(test.pointerEvents.count('pointercancel')).toBe(0);
    test.pointerEvents.emit('pointermove', 7, 60);
    expect(test.widths).toEqual([420]);
  });

  it('continues through window listeners when pointer capture fails', () => {
    const test = fixture();
    const splitter = { setPointerCapture: vi.fn(() => { throw new Error('capture unavailable'); }) };
    expect(() => test.interaction.onPointerDown(pointerDown(splitter))).not.toThrow();
    test.pointerEvents.emit('pointermove', 7, 90);
    expect(test.widths).toEqual([410]);
    test.pointerEvents.emit('pointerup', 7);
    expect(test.pointerEvents.count('pointermove')).toBe(0);
    expect(test.classes.has('is-resizing-detail')).toBe(false);
  });

  it('cleans up listeners and the resize class on pointercancel', () => {
    const test = fixture();
    test.interaction.onPointerDown(pointerDown({ setPointerCapture: vi.fn() }));
    test.pointerEvents.emit('pointercancel', 7);
    expect(test.classes.has('is-resizing-detail')).toBe(false);
    expect(test.pointerEvents.count('pointermove')).toBe(0);
    expect(test.pointerEvents.count('pointerup')).toBe(0);
    expect(test.pointerEvents.count('pointercancel')).toBe(0);
  });

  it('ignores move, up and cancel events from a different pointer', () => {
    const test = fixture();
    test.interaction.onPointerDown(pointerDown({ setPointerCapture: vi.fn() }));
    test.pointerEvents.emit('pointermove', 8, 80);
    test.pointerEvents.emit('pointerup', 8);
    test.pointerEvents.emit('pointercancel', 8);
    expect(test.widths).toEqual([]);
    expect(test.classes.has('is-resizing-detail')).toBe(true);
    expect(test.pointerEvents.count('pointermove')).toBe(1);
    expect(test.pointerEvents.count('pointerup')).toBe(1);
    expect(test.pointerEvents.count('pointercancel')).toBe(1);

    test.pointerEvents.emit('pointermove', 7, 80);
    expect(test.widths).toEqual([420]);
    test.pointerEvents.emit('pointercancel', 7);
    expect(test.classes.has('is-resizing-detail')).toBe(false);
    expect(test.pointerEvents.count('pointermove')).toBe(0);
    expect(test.pointerEvents.count('pointerup')).toBe(0);
    expect(test.pointerEvents.count('pointercancel')).toBe(0);
  });

  it('releases capture and removes listeners when the owning hook unmounts', () => {
    const test = fixture();
    const splitter = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
    test.interaction.onPointerDown(pointerDown(splitter));
    test.interaction.dispose();
    expect(splitter.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(test.classes.has('is-resizing-detail')).toBe(false);
    expect(test.pointerEvents.count('pointermove')).toBe(0);
    expect(test.pointerEvents.count('pointerup')).toBe(0);
    expect(test.pointerEvents.count('pointercancel')).toBe(0);
  });

  it('keeps arrow, shifted arrow, Home and End keyboard behavior', () => {
    const test = fixture();
    const key = (value: string, shiftKey = false) => {
      const preventDefault = vi.fn();
      test.interaction.onKeyDown({ key: value, shiftKey, preventDefault });
      return preventDefault;
    };

    expect(key('ArrowLeft')).toHaveBeenCalledOnce();
    expect(test.widths.at(-1)).toBe(416);
    expect(key('ArrowRight', true)).toHaveBeenCalledOnce();
    expect(test.widths.at(-1)).toBe(336);
    expect(key('Home')).toHaveBeenCalledOnce();
    expect(test.widths.at(-1)).toBe(320);
    expect(key('End')).toHaveBeenCalledOnce();
    expect(test.widths.at(-1)).toBe(735);
    expect(test.events.filter((event) => event === 'pause')).toHaveLength(4);
    expect(key('Escape')).not.toHaveBeenCalled();
    expect(test.events.filter((event) => event === 'pause')).toHaveLength(4);
  });

  it('uses the same available-space maximum for pointer and keyboard resizing', () => {
    let containerWidth = 1098.4;
    const test = fixture({ readContainerWidth: () => containerWidth,
      readPointerStartWidth: () => 439, readKeyboardStartWidth: () => test.widths.at(-1) ?? 439 });
    test.interaction.onPointerDown(pointerDown({ setPointerCapture: vi.fn() }));
    test.pointerEvents.emit('pointermove', 7, 0);
    expect(test.widths.at(-1)).toBe(539);
    test.pointerEvents.emit('pointermove', 7, -1000);
    expect(test.widths.at(-1)).toBe(633);
    containerWidth = 850;
    test.pointerEvents.emit('pointermove', 7, -1000);
    expect(test.widths.at(-1)).toBe(385);
    containerWidth = 1098.4;
    test.pointerEvents.emit('pointerup', 7);
    test.interaction.onKeyDown({ key: 'End', shiftKey: false, preventDefault: vi.fn() });
    expect(test.widths.at(-1)).toBe(633);
    test.interaction.onKeyDown({ key: 'ArrowRight', shiftKey: false, preventDefault: vi.fn() });
    expect(test.widths.at(-1)).toBe(617);
    test.interaction.onKeyDown({ key: 'ArrowLeft', shiftKey: true, preventDefault: vi.fn() });
    expect(test.widths.at(-1)).toBe(633);
    test.interaction.onKeyDown({ key: 'Home', shiftKey: false, preventDefault: vi.fn() });
    expect(test.widths.at(-1)).toBe(320);
  });
});
