import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { SessionDomainError } from '../application/errors.js';

export interface MetadataPathLease { readonly path: string; close(): void }
export type AcquireMetadataPathLease = (path: string) => MetadataPathLease;
interface NativeLease { path(): string; close(): void }
interface NativeLeaseModule { abiVersion(): number; capabilities(): number; MetadataPathLease: new (path: string) => NativeLease }

/** The caller supplies its own shipped artifact location, never a tool argument. */
export function createMetadataPathLeaseFactory(addonPath: string): AcquireMetadataPathLease {
  let loaded: NativeLeaseModule | undefined;
  return path => {
    if (process.platform !== 'win32' || !isAbsolute(addonPath)) throw new SessionDomainError('SOURCE_UNAVAILABLE');
    try {
      if (!loaded) {
        const candidate: unknown = createRequire(addonPath)(addonPath);
        if (typeof candidate !== 'object' || candidate === null) throw new Error('Unsupported native contract');
        const module = candidate as NativeLeaseModule;
        if (typeof module.abiVersion !== 'function' || module.abiVersion() !== 2 || typeof module.capabilities !== 'function'
          || (module.capabilities() & 8) !== 8 || typeof module.MetadataPathLease !== 'function') throw new Error('Unsupported native contract');
        loaded = module;
      }
      const lease = new loaded.MetadataPathLease(path);
      try { return { path: lease.path(), close: () => lease.close() }; }
      catch (error) { lease.close(); throw error; }
    } catch { throw new SessionDomainError('SOURCE_UNAVAILABLE'); }
  };
}

export const unavailableMetadataPathLease: AcquireMetadataPathLease = () => { throw new SessionDomainError('SOURCE_UNAVAILABLE'); };
