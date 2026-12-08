#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { formatSummary, generateIcons, watchIcons } from './generator.js';
import { formatInitSummary, initProject, type InitProjectOptions } from './init.js';
import type { IconFormat, IconifyGenOptions, RenderMode } from './types.js';

const HELP = `iconify-gen — Zero-plugin static Iconify component generator

Usage:
  iconify-gen [options]
  iconify-gen init [options]

Commands:
  init                Detect project setup, configure tsconfig.json paths, and write iconify-gen.config.json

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
      continue;
    }

    if (arg === '--dts') {
      const next = args[i + 1];

      if (next !== undefined && !next.startsWith('-')) {
        if (next === 'true') {
          dts = true;
        } else if (next === 'false') {
          dts = false;
        } else {
          dts = next;
        }

        i += 1;
      } else {
        dts = true;
      }

      continue;
    }

    if (arg.startsWith('--dts=')) {
      const value = arg.slice('--dts='.length);

      if (value === '' || value === 'true') {
        dts = true;
      } else if (value === 'false') {
        dts = false;
      } else {
        dts = value;
      }

      continue;
    }

    remainingArgs.push(arg);
  }

  return { remainingArgs, dts };
}

function runInit(rawArgs: string[]): void {
  const { remainingArgs, dts } = extractDtsArg(rawArgs);
  const { values } = parseArgs({
    args: remainingArgs,
    options: {
      src: { type: 'string', multiple: true },
      out: { type: 'string' },
      prefix: { type: 'string' },
      format: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      quiet: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });

  if (values.help) {
    console.log(INIT_HELP);

    return;
  }

  const options: InitProjectOptions = {
    yes: values.yes,
  };

  if (values.src && values.src.length > 0) {
    options.src = values.src.length === 1 ? values.src[0] : values.src;
  }

  if (values.out) options.outDir = values.out;

  if (values.prefix) options.prefix = values.prefix;

  if (values.format !== undefined) {
    if (values.format !== 'tsx' && values.format !== 'jsx') {
      console.error(`Invalid --format "${values.format}". Expected "tsx" or "jsx".`);
      process.exit(1);
    }

    options.format = values.format as IconFormat;
  }

  if (dts !== undefined) options.dts = dts;

  const result = initProject(options);

  if (!values.quiet) {
    console.log(formatInitSummary(result));
  }
}

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);

  if (rawArgs[0] === 'init') {
    try {
      runInit(rawArgs.slice(1));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[iconify-gen] ${message}`);
      process.exit(1);
    }

    return;
  }

  const { remainingArgs, dts } = extractDtsArg(rawArgs);
  const { values } = parseArgs({
    args: remainingArgs,
    options: {
      src: { type: 'string', multiple: true },
      out: { type: 'string' },
      prefix: { type: 'string' },
      format: { type: 'string' },
      raw: { type: 'boolean', default: false },
      fetch: { type: 'boolean', default: false },
      custom: { type: 'string', multiple: true },
      check: { type: 'boolean', default: false },
      watch: { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });

  if (values.help) {
    console.log(HELP);

    return;
  }

  const options: IconifyGenOptions = {};

  if (values.src && values.src.length > 0) {
    options.src = values.src.length === 1 ? values.src[0] : values.src;
  }

  if (values.out) options.outDir = values.out;

  if (values.prefix) options.prefix = values.prefix;

  if (values.format !== undefined) {
    if (values.format !== 'tsx' && values.format !== 'jsx') {
      console.error(`Invalid --format "${values.format}". Expected "tsx" or "jsx".`);
      process.exit(1);
    }

    options.format = values.format as IconFormat;
  }

  if (values.raw) options.renderMode = 'raw' as RenderMode;

  if (values.fetch) options.fetch = true;

  if (dts !== undefined) options.dts = dts;

  if (values.custom && values.custom.length > 0) {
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

  if (values.watch) {
    const handle = watchIcons({
      ...options,
      onSync: result => {
        if (!values.quiet && (result.written > 0 || result.pruned > 0 || result.dtsWritten)) {
          console.log(`[iconify-gen] ${formatSummary(result)}`);
        }
      },
      onError: error => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[iconify-gen] ${message}`);
      },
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

    if (values.check && result.outOfDate) {
      const reasons: string[] = [];

      if (result.written > 0 || result.pruned > 0 || !result.dtsWritten) {
        reasons.push(`${result.written} missing/changed`, `${result.pruned} unused`);
      }

      if (result.dtsWritten) {
        reasons.push('declarations (.d.ts) missing/stale');
      }

      console.error(`Icons are out of date: ${reasons.join(', ')}. Run "iconify-gen" to sync.`);
      process.exit(1);
    }

    if (!values.quiet) console.log(formatSummary(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[iconify-gen] ${message}`);
    process.exit(1);
  }
}

void main();
