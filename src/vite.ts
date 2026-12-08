import { resolve, sep } from 'node:path';
import { formatSummary, generateIcons, resolveOptions } from './generator.js';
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
  let inFlight: Promise<void> | null = null;
  let rerun = false;

  const sync = async (): Promise<void> => {
    if (inFlight) {
      rerun = true;
      return inFlight;
    }

    const run = async () => {
      const result = await generateIcons({ ...genOptions, check: false });

      if (log && (result.written > 0 || result.pruned > 0)) {
        console.log(`[iconify-gen] ${formatSummary(result)}`);
      }
    };

    inFlight = run().finally(() => {
      inFlight = null;

      if (rerun) {
        rerun = false;
        void sync().catch(error => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[iconify-gen] ${message}`);
        });
      }
    });

    return inFlight;
  };

  return {
    name: 'iconify-gen',
    enforce: 'pre',
    async buildStart() {
      await sync();
    },
    configureServer(server) {
      const resolved = resolveOptions(genOptions);
      const outDirPrefix = `${resolved.outDir}${sep}`;
      const customDirs = Object.values(resolved.customCollections);

      if (customDirs.length > 0) {
        server.watcher.add?.(customDirs);
      }

      const onFileEvent = (changedFile: string) => {
        const abs = resolve(changedFile);

        if (abs === resolved.outDir || abs.startsWith(outDirPrefix)) return;

        void sync().catch(error => {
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
