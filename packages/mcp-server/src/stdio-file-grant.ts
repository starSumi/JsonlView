import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export function pinStdioFileGrant(inputPath: string): { path: string; root: string; current: () => string | undefined } | undefined {
  try {
    const input = resolve(inputPath);
    const root = realpathSync.native(dirname(input));
    const path = realpathSync.native(input);
    if (path !== join(root, basename(path)) || !statSync(path).isFile()) return undefined;
    return { path: input, root, current: () => {
      try {
        return realpathSync.native(input) === path && statSync(input).isFile() ? input : undefined;
      } catch {
        return undefined;
      }
    } };
  } catch {
    return undefined;
  }
}
