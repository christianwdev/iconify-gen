import { resolve, sep } from 'node:path';
import { formatSummary, generateIcons, resolveOptions } from './generator.js';
import type { IconifyGenOptions } from './types.js';

export type ViteIconifyGenOptions = IconifyGenOptions & {
  log?: boolean;
};

type MinimalViteServer = {
  watcher: {
    on: (event: string, listener: (file: string) => void) => unknown;
  };
};

export type ViteIconifyGenPlugin = {
  name: string;
  enforce?: 'pre' | 'post';
  buildStart: () => void;
  configureServer: (server: MinimalViteServer) => void;
};

export function iconifyGen(options: ViteIconifyGenOptions = {}): ViteIconifyGenPlugin {
  const { log = true, ...genOptions } = options;

  const sync = () => {
    const result = generateIcons({ ...genOptions, check: false });

    if (log && (result.written > 0 || result.pruned > 0)) {
      console.log(`[iconify-gen] ${formatSummary(result)}`);
    }
  };

  return {
    name: 'iconify-gen',
    enforce: 'pre',
    buildStart() {
      sync();
    },
    configureServer(server) {
      const resolved = resolveOptions(genOptions);
      const outDirPrefix = `${resolved.outDir}${sep}`;

      const onFileEvent = (changedFile: string) => {
        const abs = resolve(changedFile);

        if (abs === resolved.outDir || abs.startsWith(outDirPrefix)) return;

        try {
          sync();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[iconify-gen] ${message}`);
        }
      };

      server.watcher.on('add', onFileEvent);
      server.watcher.on('change', onFileEvent);
      server.watcher.on('unlink', onFileEvent);
    },
  };
}

export default iconifyGen;
