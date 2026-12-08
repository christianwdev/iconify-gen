#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { formatSummary, generateIcons, watchIcons } from './generator.js';
import type { IconFormat, IconifyGenOptions, RenderMode } from './types.js';

const HELP = `iconify-gen — Zero-plugin static Iconify component generator

Usage:
  iconify-gen [options]

Options:
  --src <dir>           Source directory to scan (repeatable, default: src)
  --out <dir>           Output directory for generated icons (default: src/icons)
  --prefix <prefix>     Import prefix to match (default: ~icons)
  --format <tsx|jsx>    Output component format (default: tsx)
  --raw                 Use dangerouslySetInnerHTML instead of JSX SVG elements
  --fetch               Fetch missing icon sets from api.iconify.design when not installed locally
  --custom <set=dir>    Map a custom icon set prefix to a local SVG directory (repeatable)
  --include <set:name>  Always generate an icon even without a static import (repeatable)
  --barrel [path]       Emit a typed barrel file with icons map & IconName (default: <outDir>/index.ts|js)
  --check               Verify generated icons are up to date without writing (CI mode)
  --watch               Watch source directories and regenerate on changes
  --quiet               Suppress summary output
  -h, --help            Show this help message
`;

function preprocessBarrelArg(args: string[]): { normalizedArgs: string[]; barrel?: boolean | string } {
  const normalizedArgs: string[] = [];
  let barrel: boolean | string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;

    if (arg === '--') {
      normalizedArgs.push(...args.slice(i));
      break;
    }

    if (arg === '--barrel') {
      const next = args[i + 1];

      if (next !== undefined && !next.startsWith('-')) {
        barrel = next === 'true' ? true : next === 'false' ? false : next;
        i += 1;
      } else {
        barrel = true;
      }

      continue;
    }

    if (arg.startsWith('--barrel=')) {
      const val = arg.slice('--barrel='.length);
      barrel = val === '' || val === 'true' ? true : val === 'false' ? false : val;
      continue;
    }

    normalizedArgs.push(arg);
  }

  return { normalizedArgs, barrel };
}

async function main(): Promise<void> {
  const { normalizedArgs, barrel } = preprocessBarrelArg(process.argv.slice(2));
  const { values } = parseArgs({
    args: normalizedArgs,
    options: {
      src: { type: 'string', multiple: true },
      out: { type: 'string' },
      prefix: { type: 'string' },
      format: { type: 'string' },
      raw: { type: 'boolean', default: false },
      fetch: { type: 'boolean', default: false },
      custom: { type: 'string', multiple: true },
      include: { type: 'string', multiple: true },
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

  if (values.include && values.include.length > 0) {
    options.include = values.include;
  }

  if (barrel !== undefined) {
    options.barrel = barrel;
  }

  if (values.watch) {
    try {
      const handle = watchIcons({
        ...options,
        onSync: result => {
          if (!values.quiet && result.outOfDate) {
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
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[iconify-gen] ${message}`);
      process.exit(1);
    }

    return;
  }

  try {
    const result = await generateIcons({ ...options, check: values.check });

    if (values.check && result.outOfDate) {
      const details: string[] = [];

      if (result.written > 0 || result.pruned > 0) {
        details.push(`${result.written} missing/changed, ${result.pruned} unused`);
      }

      if (result.barrel === 'written') {
        details.push('barrel missing/changed');
      } else if (result.barrel === 'removed') {
        details.push('barrel unused');
      }

      console.error(`Icons are out of date: ${details.join(', ')}. Run "iconify-gen" to sync.`);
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
