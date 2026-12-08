import { formatSummary, generateIcons, watchIcons } from './generator.js';
import type { IconifyGenOptions, WatchIconsHandle } from './types.js';

export type NextIconifyGenOptions = IconifyGenOptions & {
  watchInDev?: boolean;
  log?: boolean;
};

type NextConfigObject = Record<string, unknown>;
type NextConfigFn<T extends NextConfigObject> = (phase: string, defaultConfig: unknown) => T | Promise<T>;
type NextConfigInput<T extends NextConfigObject> = T | NextConfigFn<T>;

const NEXT_DEV_PHASE = 'phase-development-server';
const WATCHER_KEY = Symbol.for('iconify-gen.next.watcher');

type GlobalWithWatcher = typeof globalThis & {
  [WATCHER_KEY]?: WatchIconsHandle;
};

async function startNextSync(phase: string, options: NextIconifyGenOptions): Promise<void> {
  const { watchInDev = true, log = true, ...genOptions } = options;
  const isDev = phase === NEXT_DEV_PHASE || process.env.NODE_ENV === 'development';

  const result = await generateIcons({ ...genOptions, check: false });

  if (log && (result.written > 0 || result.pruned > 0)) {
    console.log(`[iconify-gen] ${formatSummary(result)}`);
  }

  if (!isDev || !watchInDev) return;

  const globalRef = globalThis as GlobalWithWatcher;

  if (globalRef[WATCHER_KEY]) return;

  globalRef[WATCHER_KEY] = watchIcons({
    ...genOptions,
    onSync: nextResult => {
      if (log && (nextResult.written > 0 || nextResult.pruned > 0)) {
        console.log(`[iconify-gen] ${formatSummary(nextResult)}`);
      }
    },
    onError: error => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[iconify-gen] ${message}`);
    },
  });
}

export function withIconifyGen<T extends NextConfigObject>(
  nextConfig: NextConfigInput<T> = {} as T,
  options: NextIconifyGenOptions = {},
): NextConfigFn<T> {
  return async (phase, defaultConfig) => {
    await startNextSync(phase, options);

    if (typeof nextConfig === 'function') {
      return nextConfig(phase, defaultConfig);
    }

    return nextConfig;
  };
}

export default withIconifyGen;
