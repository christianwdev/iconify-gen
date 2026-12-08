# iconify-gen

Zero-plugin static Iconify component generator for React, Next.js (Turbopack & Webpack), Vite, and Bun.

Import icons directly from `~icons/<set>/<name>` just like `unplugin-icons`, without bundler virtual modules or runtime network fetches. `iconify-gen` scans your source files, generates clean, typed static `.tsx` or `.jsx` components on disk from `@iconify-json/*`, local SVG directories, or optional one-time Iconify API fetches, auto-prunes unused icons, and verifies everything in CI.

## Why?

- **Works everywhere:** Next.js Turbopack, Webpack, Vite, Bun, Node, Storybook, and test runners—no bundler virtual-module hacks.
- **Zero runtime overhead:** Plain static React components with real JSX SVG elements (no `dangerouslySetInnerHTML` by default, zero hooks for plain icons).
- **Safe SVG ID scoping:** Icons that define `<linearGradient>`, `<clipPath>`, `<mask>`, or other SVG `id="..."` attributes automatically scope IDs and `url(#...)` / `href="#..."` / `xlinkHref="#..."` references with React's `useId()` to prevent DOM collisions—plain icons stay hook-free.
- **Custom local SVGs & optional API fallback:** Map local `.svg` directories via `customCollections`, or enable `fetch: true` (`--fetch`) to fetch missing icon sets once from `api.iconify.design` and stay 100% offline thereafter.
- **Auto-pruned & CI-checked:** Removed icon imports are automatically deleted; `--check` fails CI if generated icons drift.
- **Auto-sync in dev:** Drop-in Next.js config wrapper (`iconify-gen/next`), Vite plugin (`iconify-gen/vite`), or `--watch` CLI.

## Install

```bash
bun add -d iconify-gen @iconify-json/mdi
# or
npm i -D iconify-gen @iconify-json/mdi
```

Add the path alias to `tsconfig.json`:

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
# Generate and prune icons once
npx iconify-gen

# Fetch missing sets from api.iconify.design when not installed locally
npx iconify-gen --fetch

# Map local SVG directories
npx iconify-gen --custom brand=./src/assets/svg

# Watch for changes
npx iconify-gen --watch

# Verify generated icons are up to date in CI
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

Zero config is required (`src` → `src/icons`, prefix `~icons`, format `tsx`, real JSX SVG elements). You can customize via CLI flags, plugin options, a config file, or `"iconifyGen"` in `package.json`.

Config files are resolved from `cwd` in this order:

1. `iconify-gen.config.ts` / `iconify-gen.config.mts` (Bun or Node >= 22.6 with native type stripping)
2. `iconify-gen.config.mjs` / `iconify-gen.config.js` / `iconify-gen.config.cjs`
3. `iconify-gen.config.json`
4. `package.json` (`"iconifyGen"` field)

Edits to any `iconify-gen.config.*` file are automatically reloaded with cache-busting during `--watch` and dev-server runs.

### TypeScript / JS config with `defineConfig` & `transformSvg`

Use `defineConfig` in `iconify-gen.config.ts` (or `iconify-gen.config.mjs`) for full autocompletion and programmatic hooks like `transformSvg`:

```ts
import { defineConfig } from 'iconify-gen';

export default defineConfig({
  src: 'src',
  outDir: 'src/icons',
  prefix: '~icons',
  format: 'tsx',
  renderMode: 'jsx',
  fetch: false,
  customCollections: {
    brand: './src/assets/svg',
  },
  transformSvg(svg, { set, name, source }) {
    // Runs on the SVG body before JSX conversion and SVG ID scoping
    // Supports both sync and async functions
    return svg
      .replace(/<title>[\s\S]*?<\/title>/g, '')
      .replaceAll('fill="#000"', 'fill="currentColor"');
  },
});
```

Or use `iconify-gen.config.mjs` on any Node >= 20 version:

```js
import { defineConfig } from 'iconify-gen';

export default defineConfig({
  customCollections: {
    brand: './src/assets/svg',
  },
  async transformSvg(svg, { source }) {
    return source === 'custom' ? svg.replaceAll('fill="#000"', 'fill="currentColor"') : svg;
  },
});
```

JSON configs (`iconify-gen.config.json` or `"iconifyGen"` in `package.json`) continue to work as before:

```json
{
  "src": "src",
  "outDir": "src/icons",
  "prefix": "~icons",
  "format": "tsx",
  "renderMode": "jsx",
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
| `fetch` | `false` | Fetch missing icon sets from `api.iconify.design` when not installed locally |
| `customCollections` | `{}` | Map custom set prefixes to local directories of `.svg` files |
| `transformSvg` | `undefined` | `(svg, { set, name, source }) => string \| Promise<string>` hook run on the SVG body before JSX emit (`source` is `'local' \| 'fetch' \| 'custom'`) |
| `check` | `false` | Check for missing/changed/unused icons without writing |

## License

MIT
