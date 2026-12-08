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
import type { IconFormat, IconifyGenOptions, RenderMode, SizeMode } from './types.js';

const HELP = `iconify-gen — Zero-plugin static Iconify component generator

Usage:
  iconify-gen [options]
  iconify-gen list [options]

Commands:
  (default)           Scan source files, generate missing/changed icons, and prune unused ones
  list                List used icons grouped by set with status, import counts, and disk sizes

Options:
  --src <dir>                Source directory to scan (repeatable, default: src)
  --out <dir>                Output directory for generated icons (default: src/icons)
  --prefix <prefix>          Import prefix to match (default: ~icons)
  --format <tsx|jsx>         Output component format (default: tsx)
  --raw                      Use dangerouslySetInnerHTML instead of JSX SVG elements
  --scale <number>           Scale factor for icon dimensions in em (default: 1)
  --size-mode <square|aspect> Dimension mode: square (1em x 1em) or aspect (preserve viewBox ratio)
  --current-color            Normalize hardcoded fill/stroke colors in custom SVGs to currentColor
  --forward-ref              Wrap generated components in React.forwardRef (for React 18)
  --fetch                    Fetch missing icon sets from api.iconify.design when not installed locally
  --custom <set=dir>         Map a custom icon set prefix to a local SVG directory (repeatable)
  --include <set:name>       Always generate an icon even without a static import (repeatable)
  --barrel [path]            Emit a typed barrel file with icons map & IconName (default: <outDir>/index.ts|js)
  --check                    Verify generated icons are up to date without writing (CI mode)
  --watch                    Watch source directories and regenerate on changes
  --stats                    Show summary stats (per-set breakdown, footprint, largest icons, sync status)
  --files                    Show importing source file paths for each icon (with "list")
  --json                     Output machine-readable JSON (with "list" or "--stats")
  --quiet                    Suppress summary output
  -h, --help                 Show this help message
`;

async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  const normalizedArgs: string[] = [];
  let barrel: boolean | string | undefined;

  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i]!;

    if (arg === '--') {
      normalizedArgs.push(...rawArgs.slice(i));
      break;
    }

    if (arg === '--barrel' || arg.startsWith('--barrel=')) {
      const next = rawArgs[i + 1];
      const raw = arg.startsWith('--barrel=')
        ? arg.slice('--barrel='.length)
        : next && !next.startsWith('-') && next !== 'list'
          ? rawArgs[++i]!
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
        src: { type: 'string', multiple: true },
        out: { type: 'string' },
        prefix: { type: 'string' },
        format: { type: 'string' },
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
        quiet: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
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
    console.error(
      `[iconify-gen] Unknown command "${positionals.join(' ')}". Run "iconify-gen --help" for usage.`,
    );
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
