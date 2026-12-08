#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { formatSummary, generateIcons, watchIcons } from './generator.js';
import type { IconFormat, IconifyGenOptions, RenderMode } from './types.js';

const HELP = `iconify-gen — Zero-plugin static Iconify component generator

Usage:
  iconify-gen [options]

Options:
  --src <dir>         Source directory to scan (repeatable, default: src)
  --out <dir>         Output directory for generated icons (default: src/icons)
  --prefix <prefix>   Import prefix to match (default: ~icons)
  --format <tsx|jsx>  Output component format (default: tsx)
  --raw               Use dangerouslySetInnerHTML instead of JSX SVG elements
  --check             Verify generated icons are up to date without writing (CI mode)
  --watch             Watch source directories and regenerate on changes
  --quiet             Suppress summary output
  -h, --help          Show this help message
`;

function main(): void {
  const { values } = parseArgs({
    options: {
      src: { type: 'string', multiple: true },
      out: { type: 'string' },
      prefix: { type: 'string' },
      format: { type: 'string' },
      raw: { type: 'boolean', default: false },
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

  if (values.watch) {
    const handle = watchIcons({
      ...options,
      onSync: result => {
        if (!values.quiet && (result.written > 0 || result.pruned > 0)) {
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
    const result = generateIcons({ ...options, check: values.check });

    if (values.check && result.outOfDate) {
      console.error(
        `Icons are out of date: ${result.written} missing/changed, ${result.pruned} unused. Run "iconify-gen" to sync.`,
      );
      process.exit(1);
    }

    if (!values.quiet) console.log(formatSummary(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[iconify-gen] ${message}`);
    process.exit(1);
  }
}

main();
