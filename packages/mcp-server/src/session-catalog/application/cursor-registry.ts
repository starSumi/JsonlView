import { randomBytes } from 'node:crypto';
import type { CursorBinding, CursorRegistry, CursorToken } from './ports.js';

export const SESSION_CURSOR_TTL_MS = 300_000;
export class BoundedSessionCursorRegistry implements CursorRegistry {
  readonly #entries = new Map<string, CursorBinding>();
  public issue(binding: CursorBinding): CursorToken {
    for (const [key, entry] of this.#entries) if (entry.expiresAtMonoMs <= binding.expiresAtMonoMs - SESSION_CURSOR_TTL_MS) this.#entries.delete(key);
    while (this.#entries.size >= 256) { const first = this.#entries.keys().next().value; if (first) this.#entries.delete(first); }
    const token = randomBytes(32).toString('base64url');
    this.#entries.set(token, structuredClone(binding)); return { token };
  }
  public lookup(token: CursorToken, expected: Omit<CursorBinding, 'nextPosition' | 'expiresAtMonoMs'>, nowMonoMs: number): CursorBinding | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token.token)) return undefined;
    const entry = this.#entries.get(token.token);
    if (!entry || entry.expiresAtMonoMs <= nowMonoMs) { this.#entries.delete(token.token); return undefined; }
    for (const key of ['profileRevision', 'principalKey', 'operation', 'sourceId', 'scopeRevision', 'generation', 'snapshotId', 'queryDigest'] as const) if (entry[key] !== expected[key]) return undefined;
    if (entry.session?.providerId !== expected.session?.providerId || entry.session?.sourceId !== expected.session?.sourceId || entry.session?.nativeId !== expected.session?.nativeId) return undefined;
    return structuredClone(entry);
  }
  /** Service can inspect bindings only after authorizing, then must fully bind lookup to a fresh snapshot. */
  public peek(token: string, nowMonoMs: number): CursorBinding | undefined {
    const entry = this.#entries.get(token); return entry && entry.expiresAtMonoMs > nowMonoMs ? structuredClone(entry) : undefined;
  }
  public deleteForScopeRevision(scopeRevision: string): void { for (const [key, entry] of this.#entries) if (entry.scopeRevision === scopeRevision) this.#entries.delete(key); }
  public close(): void { this.#entries.clear(); }
}
