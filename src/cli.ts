#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  formatInspectList,
  formatInspectStats,
  formatSummary,
  generateIcons,
  inspectIcons,
  watchIcons,
} from './generator.js';
import { formatInitSummary, initProject } from './init.js';
import type { IconFormat, IconifyGenOptions, RenderMode } from './types.js';

const HELP = `iconify-gen — Zero-plugin static Iconify component generator

Usage:
  iconify-gen [options]
  iconify-gen init [options]
  iconify-gen list [options]

Commands:
  (default)           Scan source files, generate missing/changed icons, and prune unused ones
  init                Detect project setup, configure tsconfig.json paths, and write iconify-gen.config.json
  list                List used icons grouped by set with status, import counts, and disk sizes

Options:
  --src <dir>         Source directory to scan (repeatable, default: src)
  --out <dir>         Output directory for generated icons (default: src/icons)
  --prefix <prefix>   Import prefix to match (default: ~icons)
  --format <tsx|jsx>  Output component format (default: tsx)
  --raw               Use dangerouslySetInnerHTML instead of JSX SVG elements
  --fetch             Fetch missing icon sets from api.iconify.design when not installed locally
  --custom <set=dir>  Map a custom icon set prefix to a local SVG directory (repeatable)
  --dts [path]        Generate ambient TypeScript declarations (default: <outDir>/iconify-gen.d.ts)
  --check             Verify generated icons and declarations are up to date without writing (CI mode)
  --watch             Watch source directories and regenerate on changes
  --stats             Show summary stats (per-set breakdown, footprint, largest icons, sync status)
  --files             Show importing source file paths for each icon (with "list")
  --json              Output machine-readable JSON (with "list" or "--stats")
  --quiet             Suppress summary output
  -h, --help          Show this help message
`;

const INIT_HELP = `iconify-gen init — Configure iconify-gen in the current project

Usage:
  iconify-gen init [options]

Options:
  --src <dir>         Source directory to scan (repeatable, default: auto-detected or src)
  --out <dir>         Output directory for generated icons (default: <src>/icons)
  --prefix <prefix>   Import prefix to match (default: ~icons)
  --format <tsx|jsx>  Output component format (default: tsx)
  --dts [path]        Enable ambient TypeScript declarations in config
  -y, --yes           Accept defaults without prompting (non-interactive)
  --quiet             Suppress summary output
  -h, --help          Show this help message
`;

const COMMON_FLAG_CONFIG = {
  src: { type: 'string', multiple: true },
  out: { type: 'string' },
  prefix: { type: 'string' },
  format: { type: 'string' },
  quiet: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

const parseDtsValue = (v: string): boolean | string => (v === '' || v === 'true' ? true : v === 'false' ? false : v);

function extractDtsArg(args: string[]): { remainingArgs: string[]; dts?: boolean | string } {
  const remainingArgs: string[] = [];
  let dts: boolean | string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;

    if (arg === '--') {
      remainingArgs.push(...args.slice(i));
      break;
    }

    if (arg === '--no-dts') {
      dts = false;
    } else if (arg === '--dts') {
      const next = args[i + 1];
      dts = next !== undefined && !next.startsWith('-') ? ((i += 1), parseDtsValue(next)) : true;
    } else if (arg.startsWith('--dts=')) {
      dts = parseDtsValue(arg.slice('--dts='.length));
    } else {
      remainingArgs.push(arg);
    }
  }

  return { remainingArgs, dts };
}

function buildBaseOptions({
  values,
  dts,
}: {
  values: { src?: string[]; out?: string; prefix?: string; format?: string };
  dts?: boolean | string;
}): IconifyGenOptions {
  const options: IconifyGenOptions = {};

  if (values.src?.length) options.src = values.src.length === 1 ? values.src[0] : values.src;
  if (values.out) options.outDir = values.out;
  if (values.prefix) options.prefix = values.prefix;
  if (dts !== undefined) options.dts = dts;

  if (values.format !== undefined) {
    if (values.format !== 'tsx' && values.format !== 'jsx') {
      console.error(`Invalid --format "${values.format}". Expected "tsx" or "jsx".`);
      process.exit(1);
    }

    options.format = values.format as IconFormat;
  }

  return options;
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const isInit = rawArgs[0] === 'init';
  const { remainingArgs, dts } = extractDtsArg(isInit ? rawArgs.slice(1) : rawArgs);

  if (isInit) {
    try {
      const { values } = parseArgs({
        args: remainingArgs,
        options: { ...COMMON_FLAG_CONFIG, yes: { type: 'boolean', short: 'y', default: false } },
        strict: true,
      });

      if (values.help) {
        console.log(INIT_HELP);
        return;
      }

      const result = initProject({ ...buildBaseOptions({ values, dts }), yes: values.yes });

      if (!values.quiet) console.log(formatInitSummary(result));
    } catch (error) {
      console.error(`[iconify-gen] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }

    return;
  }

  let parsed;

  try {
    parsed = parseArgs({
      args: remainingArgs,
      options: {
        ...COMMON_FLAG_CONFIG,
        raw: { type: 'boolean', default: false },
        fetch: { type: 'boolean', default: false },
        custom: { type: 'string', multiple: true },
        check: { type: 'boolean', default: false },
        watch: { type: 'boolean', default: false },
        stats: { type: 'boolean', default: false },
        files: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    console.error(`[iconify-gen] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  const { values, positionals } = parsed;

  if (values.help) {
    console.log(HELP);
    return;
  }

  let command: 'list' | undefined;

  if (positionals.length === 1 && positionals[0] === 'list') {
    command = 'list';
  } else if (positionals.length > 0) {
    console.error(`[iconify-gen] Unknown command "${positionals.join(' ')}". Run "iconify-gen --help" for usage.`);
    process.exit(1);
  }

  const isInspectMode = command === 'list' || values.stats;

  if (values.files && command !== 'list') {
    console.error('[iconify-gen] "--files" can only be used with the "list" command.');
    process.exit(1);
  }

  if (isInspectMode && values.watch) {
    console.error('[iconify-gen] Cannot combine "list" or "--stats" with "--watch".');
    process.exit(1);
  }

  const options = buildBaseOptions({ values, dts });

  if (values.raw) options.renderMode = 'raw' as RenderMode;
  if (values.fetch) options.fetch = true;

  if (values.custom?.length) {
    const customCollections: Record<string, string> = {};

    for (const entry of values.custom) {
      const eq = entry.indexOf('=');
      const set = eq === -1 ? '' : entry.slice(0, eq).trim();
      const dir = eq === -1 ? '' : entry.slice(eq + 1).trim();

      if (!set || !dir) {
        console.error(`Invalid --custom "${entry}". Expected "<set>=<dir>" (e.g. brand=./src/assets/svg).`);
        process.exit(1);
      }

      customCollections[set] = dir;
    }

    options.customCollections = customCollections;
  }

  if (isInspectMode) {
    try {
      const result = await inspectIcons(options);

      if (!values.quiet) {
        if (values.json) {
          console.log(JSON.stringify(result, null, 2));
        } else if (values.stats) {
          console.log(formatInspectStats(result));
        } else {
          console.log(formatInspectList(result, { showFiles: values.files }));
        }
      }

      if (values.check && result.outOfSync) {
        process.exit(1);
      }
    } catch (error) {
      console.error(`[iconify-gen] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }

    return;
  }

  if (values.watch) {
    const handle = watchIcons({
      ...options,
      onSync: result => {
        if (!values.quiet && (result.written > 0 || result.pruned > 0 || result.dtsWritten)) {
          console.log(`[iconify-gen] ${formatSummary(result)}`);
        }
      },
      onError: error => console.error(`[iconify-gen] ${error instanceof Error ? error.message : String(error)}`),
    });

    if (!values.quiet) console.log('[iconify-gen] Watching for icon import changes...');

    const stop = () => {
      handle.close();
      process.exit(0);
    };

    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);

    return;
  }

  try {
    const result = await generateIcons({ ...options, check: values.check });

    if (values.json) {
      if (!values.quiet) console.log(JSON.stringify(result, null, 2));

      if (values.check && result.outOfDate) {
        process.exit(1);
      }

      return;
    }

    if (values.check && result.outOfDate) {
      const reasons = [
        ...(result.written > 0 || result.pruned > 0 || !result.dtsWritten
          ? [`${result.written} missing/changed`, `${result.pruned} unused`]
          : []),
        ...(result.dtsWritten ? ['declarations (.d.ts) missing/stale'] : []),
      ];

      console.error(`Icons are out of date: ${reasons.join(', ')}. Run "iconify-gen" to sync.`);
      process.exit(1);
    }

    if (!values.quiet) console.log(formatSummary(result));
  } catch (error) {
    console.error(`[iconify-gen] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

void main();
