import type { MaterialResult } from '@application/materials';

/** Admission is volatile until this single-owner executor reaches durable intent. */
export class MaterialMutationQueue {
  private readonly waiting: (() => void)[] = [];
  private active = false;

  public async run<T>(effect: () => Promise<MaterialResult<T>>, signal: AbortSignal): Promise<MaterialResult<T>> {
    if (signal.aborted) return { ok: false, code: 'cancelled' };
    if (this.active && this.waiting.length >= 4) return { ok: false, code: 'busy' };
    if (this.active) {
      const acquired = await new Promise<boolean>((resolve) => {
        let settled = false;
        const wake = () => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', cancel);
          resolve(true);
        };
        const cancel = () => {
          if (settled) return;
          settled = true;
          const index = this.waiting.indexOf(wake);
          if (index >= 0) this.waiting.splice(index, 1);
          resolve(false);
        };
        this.waiting.push(wake);
        signal.addEventListener('abort', cancel, { once: true });
      });
      if (!acquired) return { ok: false, code: 'cancelled' };
    }
    this.active = true;
    try {
      if (signal.aborted) return { ok: false, code: 'cancelled' };
      return await effect();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active = false;
    }
  }
}
