import { resolve, sep } from 'node:path';
import { createIncrementalSyncer, formatSummary } from './generator.js';
import type { IconifyGenOptions } from './types.js';

export type ViteIconifyGenOptions = IconifyGenOptions & {
  log?: boolean;
};

type MinimalViteServer = {
  watcher: {
    on: (event: string, listener: (file: string) => void) => unknown;
    add?: (paths: string | string[]) => unknown;
  };
};

export type ViteIconifyGenPlugin = {
  name: string;
  enforce?: 'pre' | 'post';
  buildStart: () => Promise<void>;
  configureServer: (server: MinimalViteServer) => void;
};

export function iconifyGen(options: ViteIconifyGenOptions = {}): ViteIconifyGenPlugin {
  const { log = true, ...genOptions } = options;
  const syncer = createIncrementalSyncer(genOptions);
  const pendingPaths = new Set<string>();
  let inFlight: Promise<void> | null = null;
  let forceFull = false;

  const flush = async (): Promise<void> => {
    if (inFlight) return inFlight;

    const run = async () => {
      while (forceFull || pendingPaths.size > 0) {
        const result = forceFull
          ? ((forceFull = false), pendingPaths.clear(), await syncer.fullSync())
          : await syncer.syncPaths(Array.from(pendingPaths, p => (pendingPaths.delete(p), p)));

        if (log && result.outOfDate) {
          console.log(`[iconify-gen] ${formatSummary(result)}`);
        }
      }
    };

    inFlight = run().finally(() => {
      inFlight = null;
    });

    return inFlight;
  };

  return {
    name: 'iconify-gen',
    enforce: 'pre',
    async buildStart() {
      forceFull = true;
      await flush();
    },
    configureServer(server) {
      const resolved = syncer.getResolvedOptions();
      const customDirs = Object.values(resolved.customCollections);

      if (customDirs.length > 0) {
        server.watcher.add?.(customDirs);
      }

      const onFileEvent = (changedFile: string) => {
        const abs = resolve(changedFile);
        const currentResolved = syncer.getResolvedOptions();

        if (
          abs === currentResolved.outDir ||
          abs.startsWith(`${currentResolved.outDir}${sep}`) ||
          abs === currentResolved.barrel
        ) {
          return;
        }

        pendingPaths.add(abs);

        void flush().catch(error => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[iconify-gen] ${message}`);
        });
      };

      server.watcher.on('add', onFileEvent);
      server.watcher.on('change', onFileEvent);
      server.watcher.on('unlink', onFileEvent);
    },
  };
}

export default iconifyGen;
