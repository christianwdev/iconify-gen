# iconify-gen

Zero-plugin static Iconify component generator for React, Next.js (Turbopack & Webpack), Vite, and Bun.

Import icons directly from `~icons/<set>/<name>` just like `unplugin-icons`, without bundler virtual modules or runtime network fetches. `iconify-gen` scans your source files, generates clean, typed static `.tsx` or `.jsx` components on disk from `@iconify-json/*`, local SVG directories, or optional one-time Iconify API fetches, auto-prunes unused icons, and verifies everything in CI.

## Why?

- **Works everywhere:** Next.js Turbopack, Webpack, Vite, Bun, Node, Storybook, and test runners—no bundler virtual-module hacks.
- **Zero runtime overhead:** Plain static React components with real JSX SVG elements (no `dangerouslySetInnerHTML` by default, zero hooks for plain icons).
- **Safe SVG ID scoping:** Icons that define `<linearGradient>`, `<clipPath>`, `<mask>`, or other SVG `id="..."` attributes automatically scope IDs and `url(#...)` / `href="#..."` / `xlinkHref="#..."` references with React's `useId()` to prevent DOM collisions—plain icons stay hook-free.
- **Custom local SVGs & optional API fallback:** Map local `.svg` directories via `customCollections`, or enable `fetch: true` (`--fetch`) to fetch missing icon sets once from `api.iconify.design` and stay 100% offline thereafter.
- **Auto-pruned & CI-checked:** Removed icon imports are automatically deleted; `--check` fails CI if generated icons or `.d.ts` declarations drift.
- **TypeScript autocomplete & zero red squiggles:** Enable `dts: true` (`--dts`) to emit ambient module declarations for used icons, custom SVGs, and a `~icons/*` wildcard fallback.
- **Auto-sync in dev & one-command setup:** Run `iconify-gen init` to configure `tsconfig.json` and `iconify-gen.config.json`, then pair with Next.js (`iconify-gen/next`), Vite (`iconify-gen/vite`), or `--watch`.

## Install

```bash
bun add -d iconify-gen @iconify-json/mdi
# or
npm i -D iconify-gen @iconify-json/mdi
```

Run `iconify-gen init` to detect your framework (Next.js / Vite), add the path alias to `tsconfig.json` (preserving comments and existing paths), and create `iconify-gen.config.json`:

```bash
npx iconify-gen init --dts
```

`init` is non-interactive and idempotent (safe to re-run or pass `--yes` in scripts). Supported flags: `--src`, `--out`, `--prefix`, `--format tsx|jsx`, `--dts [path]`, and `--yes`.

Or add the path alias to `tsconfig.json` manually:

```json
{
  "compilerOptions": {
    "paths": {
      "~icons/*": ["./src/icons/*"]
    }
  }
}
```

Import any icon in your components:

```tsx
import HomeIcon from '~icons/mdi/home';

export function Nav() {
  return <HomeIcon aria-hidden className="icon" />;
}
```

## Optional Iconify API fallback (`--fetch`)

Don't want to install `@iconify-json/*` packages upfront? Enable `fetch: true` (or pass `--fetch`):

```bash
npx iconify-gen --fetch
```

- Local `@iconify-json/*` packages **always take priority** when installed.
- When a referenced set is not installed locally, `iconify-gen` batches the missing icons per set from `https://api.iconify.design/<set>.json?icons=<names>` and writes the static components to disk.
- Once generated on disk, subsequent runs (including CI `--check`) stay **100% offline** with zero network requests for already-generated icons.

## Custom local SVG collections (`customCollections`)

Map any prefix to a local directory of `.svg` files so your own brand marks and illustrations go through the exact same scan, JSX emit, `useId()` scoping, and prune pipeline:

```json
{
  "customCollections": {
    "brand": "./src/assets/svg"
  }
}
```

```tsx
import BrandLogo from '~icons/brand/logo';

export function Header() {
  return <BrandLogo className="h-8 w-8" />;
}
```

You can also pass custom collections on the CLI with `--custom brand=./src/assets/svg`.

## Ambient TypeScript declarations (`dts` / `--dts`)

Enable `dts: true` in config (or pass `--dts` / `--dts path/to/iconify-gen.d.ts` on the CLI) to emit an ambient `.d.ts` file (default: `<outDir>/iconify-gen.d.ts`):

```bash
npx iconify-gen --dts
# or write to a custom path
npx iconify-gen --dts ./src/types/iconify-gen.d.ts
```

The generated file declares:
- Exact `declare module '~icons/<set>/<name>'` entries for every used icon and every `.svg` file in configured `customCollections`.
- A wildcard `declare module '~icons/*'` fallback returning `ComponentType<SVGProps<SVGSVGElement>>`, preventing red squiggles while typing a new icon import before the watcher writes it.

The declaration file is verified by `--check` (failing CI if missing or stale) and is never pruned as an unused icon component.

## Framework auto-sync

### Next.js (Turbopack & Webpack)

```ts
import { withIconifyGen } from 'iconify-gen/next';

export default withIconifyGen(
  {
    // your Next.js config
  },
  {
    fetch: false,
    customCollections: {
      brand: './src/assets/svg',
    },
  },
);
```

Runs automatically on `next dev` and `next build`, and watches for new or removed icon imports (and custom SVG changes) during dev without touching bundler loaders.

### Vite

```ts
import react from '@vitejs/plugin-react';
import iconifyGen from 'iconify-gen/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    react(),
    iconifyGen({
      customCollections: {
        brand: './src/assets/svg',
      },
    }),
  ],
});
```

### CLI & CI

```bash
# Detect project setup, configure tsconfig.json paths, and write iconify-gen.config.json
npx iconify-gen init --dts

# Generate and prune icons once
npx iconify-gen

# Generate icons and ambient TypeScript declarations
npx iconify-gen --dts

# Fetch missing sets from api.iconify.design when not installed locally
npx iconify-gen --fetch

# Map local SVG directories
npx iconify-gen --custom brand=./src/assets/svg

# Watch for changes
npx iconify-gen --watch

# Verify generated icons (and .d.ts when enabled) are up to date in CI
npx iconify-gen --check

# List used icons grouped by set (status, import count, disk size, unused files)
npx iconify-gen list

# Include importing source file paths for each icon
npx iconify-gen list --files

# Show summary stats (per-set breakdown, footprint, largest icons, sync status)
npx iconify-gen list --stats
# or shorthand:
npx iconify-gen --stats

# Machine-readable JSON output for tooling and CI
npx iconify-gen list --json
```

You can also inspect icon usage programmatically via `inspectIcons(options?)`:

```ts
import { inspectIcons } from 'iconify-gen';

const report = await inspectIcons();
console.log(report.totals, report.sets, report.largest, report.unused);
```

## Configuration

Zero config is required (`src` → `src/icons`, prefix `~icons`, format `tsx`, real JSX SVG elements). You can customize via CLI flags, plugin options, `iconify-gen.config.json`, or `"iconifyGen"` in `package.json`:

```json
{
  "src": "src",
  "outDir": "src/icons",
  "prefix": "~icons",
  "format": "tsx",
  "renderMode": "jsx",
  "dts": true,
  "fetch": false,
  "customCollections": {
    "brand": "./src/assets/svg"
  }
}
```

| Option | Default | Description |
| --- | --- | --- |
| `src` | `"src"` | Source directory (or array of directories) to scan |
| `outDir` | `"src/icons"` | Output directory for generated icon components |
| `prefix` | `"~icons"` | Import path prefix to scan |
| `format` | `"tsx"` | Output format (`"tsx"` with `SVGProps<SVGSVGElement>` or `"jsx"`) |
| `renderMode` | `"jsx"` | `"jsx"` for real JSX SVG elements, or `"raw"` for `dangerouslySetInnerHTML` |
| `dts` | `false` | Emit ambient `.d.ts` declarations (`true` → `<outDir>/iconify-gen.d.ts`, or a custom file path) |
| `fetch` | `false` | Fetch missing icon sets from `api.iconify.design` when not installed locally |
| `customCollections` | `{}` | Map custom set prefixes to local directories of `.svg` files |
| `check` | `false` | Check for missing/changed/unused icons and stale `.d.ts` without writing |

## License

MIT
