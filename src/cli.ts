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
import { ICON_FRAMEWORKS, isIconFramework } from './render.js';
import type { IconFormat, IconifyGenOptions, RenderMode, SizeMode } from './types.js';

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
  --src <dir>                Source directory to scan (repeatable, default: src)
  --out <dir>                Output directory for generated icons (default: src/icons)
  --prefix <prefix>          Import prefix to match (default: ~icons)
  --framework <name>         Target framework: react, preact, solid, vue, svelte (default: react)
  --format <tsx|jsx>         Output component format (default: tsx)
  --raw                      Use raw innerHTML/v-html/@html injection instead of SVG elements
  --scale <number>           Scale factor for icon dimensions in em (default: 1)
  --size-mode <square|aspect> Dimension mode: square (1em x 1em) or aspect (preserve viewBox ratio)
  --current-color            Normalize hardcoded fill/stroke colors in custom SVGs to currentColor
  --forward-ref              Wrap generated components in React.forwardRef (for React 18)
  --fetch                    Fetch missing icon sets from api.iconify.design when not installed locally
  --custom <set=dir>         Map a custom icon set prefix to a local SVG directory (repeatable)
  --include <set:name>       Always generate an icon even without a static import (repeatable)
  --barrel [path]            Emit a typed barrel file with icons map & IconName (default: <outDir>/index.ts|js)
  --dts [path]               Generate ambient TypeScript declarations (default: <outDir>/iconify-gen.d.ts)
  --check                    Verify generated icons and declarations are up to date without writing (CI mode)
  --watch                    Watch source directories and regenerate on changes
  --stats                    Show summary stats (per-set breakdown, footprint, largest icons, sync status)
  --files                    Show importing source file paths for each icon (with "list")
  --json                     Output machine-readable JSON (with "list" or "--stats")
  --quiet                    Suppress summary output
  -h, --help                 Show this help message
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
  const { remainingArgs: afterDts, dts } = extractDtsArg(isInit ? rawArgs.slice(1) : rawArgs);

  if (isInit) {
    try {
      const { values } = parseArgs({
        args: afterDts,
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

  const normalizedArgs: string[] = [];
  let barrel: boolean | string | undefined;

  for (let i = 0; i < afterDts.length; i += 1) {
    const arg = afterDts[i]!;

    if (arg === '--') {
      normalizedArgs.push(...afterDts.slice(i));
      break;
    }

    if (arg === '--barrel' || arg.startsWith('--barrel=')) {
      const next = afterDts[i + 1];
      const raw = arg.startsWith('--barrel=')
        ? arg.slice('--barrel='.length)
        : next && !next.startsWith('-') && next !== 'list'
          ? afterDts[++i]!
          : 'true';
      barrel = raw === '' || raw === 'true' ? true : raw === 'false' ? false : raw;
      continue;
    }

    normalizedArgs.push(arg);
  }

  let parsed;

  try {
    parsed = parseArgs({
      args: normalizedArgs,
      options: {
        ...COMMON_FLAG_CONFIG,
        framework: { type: 'string' },
        raw: { type: 'boolean', default: false },
        scale: { type: 'string' },
        'size-mode': { type: 'string' },
        'current-color': { type: 'boolean', default: false },
        'forward-ref': { type: 'boolean', default: false },
        fetch: { type: 'boolean', default: false },
        custom: { type: 'string', multiple: true },
        include: { type: 'string', multiple: true },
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

  if (values.framework !== undefined) {
    if (!isIconFramework(values.framework)) {
      console.error(`Invalid --framework "${values.framework}". Expected one of: ${ICON_FRAMEWORKS.join(', ')}.`);
      process.exit(1);
    }

    options.framework = values.framework;
  }

  if (values.raw) options.renderMode = 'raw' as RenderMode;

  if (values.scale !== undefined) {
    const parsedScale = Number(values.scale);
    if (!Number.isFinite(parsedScale) || parsedScale <= 0) {
      console.error(`Invalid --scale "${values.scale}". Expected a positive finite number.`);
      process.exit(1);
    }
    options.scale = parsedScale;
  }

  if (values['size-mode'] !== undefined) {
    if (values['size-mode'] !== 'square' && values['size-mode'] !== 'aspect') {
      console.error(`Invalid --size-mode "${values['size-mode']}". Expected "square" or "aspect".`);
      process.exit(1);
    }
    options.sizeMode = values['size-mode'] as SizeMode;
  }

  if (values['current-color']) options.currentColor = true;
  if (values['forward-ref']) options.forwardRef = true;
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

  if (values.include?.length) options.include = values.include;
  if (barrel !== undefined) options.barrel = barrel;

  try {
    if (isInspectMode) {
      const result = await inspectIcons(options);

      if (!values.quiet) {
        if (values.json) console.log(JSON.stringify(result, null, 2));
        else if (values.stats) console.log(formatInspectStats(result));
        else console.log(formatInspectList(result, { showFiles: values.files }));
      }

      if (values.check && result.outOfSync) process.exit(1);

      return;
    }

    if (values.watch) {
      const handle = watchIcons({
        ...options,
        onSync: result => {
          if (!values.quiet && result.outOfDate) console.log(`[iconify-gen] ${formatSummary(result)}`);
        },
        onError: error => {
          console.error(`[iconify-gen] ${error instanceof Error ? error.message : String(error)}`);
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

    const result = await generateIcons({ ...options, check: values.check });

    if (values.json) {
      if (!values.quiet) console.log(JSON.stringify(result, null, 2));

      if (values.check && result.outOfDate) {
        process.exit(1);
      }

      return;
    }

    if (values.check && result.outOfDate) {
      const details = [
        result.written + result.pruned > 0 && `${result.written} missing/changed, ${result.pruned} unused`,
        result.barrel === 'written' && 'barrel missing/changed',
        result.barrel === 'removed' && 'barrel unused',
        result.dtsWritten && 'declarations (.d.ts) missing/stale',
      ].filter(Boolean);

      console.error(`Icons are out of date: ${details.join(', ')}. Run "iconify-gen" to sync.`);
      process.exit(1);
    }

    if (!values.quiet) console.log(formatSummary(result));
  } catch (error) {
    console.error(`[iconify-gen] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

void main();
