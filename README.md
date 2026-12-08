# iconify-gen

Zero-plugin static Iconify component generator for React, Next.js (Turbopack & Webpack), Vite, and Bun.

Import icons directly from `~icons/<set>/<name>` just like `unplugin-icons`, without bundler virtual modules or runtime network fetches. `iconify-gen` scans your source files, generates clean, typed static `.tsx` or `.jsx` components on disk from `@iconify-json/*`, local SVG directories, or optional one-time Iconify API fetches, auto-prunes unused icons, and verifies everything in CI.

## Why?

- **Works everywhere:** Next.js Turbopack, Webpack, Vite, Bun, Node, Storybook, and test runners—no bundler virtual-module hacks.
- **Zero runtime overhead:** Plain static React components with real JSX SVG elements (no `dangerouslySetInnerHTML` by default, zero hooks for plain icons).
- **Safe SVG ID scoping:** Icons that define `<linearGradient>`, `<clipPath>`, `<mask>`, or other SVG `id="..."` attributes automatically scope IDs and `url(#...)` / `href="#..."` / `xlinkHref="#..."` references with React's `useId()` to prevent DOM collisions—plain icons stay hook-free.
- **Custom local SVGs & optional API fallback:** Map local `.svg` directories via `customCollections`, or enable `fetch: true` (`--fetch`) to fetch missing icon sets once from `api.iconify.design` and stay 100% offline thereafter.
- **Dynamic & CMS-driven icons:** Pin icons that aren't statically imported via `include` and emit an optional typed `barrel` (`icons`, `IconName`, `getIcon`) for runtime lookups.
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

## Dynamic / CMS-driven icons (`include` & `barrel`)

When icon names come from a CMS, database, or configuration array rather than static `import` statements, list them in `include` (`"set:name"` or `"set/name"`) and enable `barrel: true` (or a custom file path) to emit a typed static lookup module:

```json
{
  "include": ["mdi:home", "mdi:bell", "solar/star-linear"],
  "barrel": true
}
```

- Icons in `include` go through the exact same local / `customCollections` / `--fetch` pipeline and are **never pruned** (including in watch mode).
- `barrel: true` emits `<outDir>/index.ts` (for `tsx`) or `<outDir>/index.js` (for `jsx`) with named component re-exports, an `icons` map keyed by `"set:name"`, `export type IconName = keyof typeof icons`, and `getIcon(name)`.
- Pass a custom path string such as `"barrel": "./src/lib/icons.ts"` to emit the barrel anywhere in your project.

```tsx
import { getIcon, icons, type IconName } from './icons';

// Strictly typed dynamic icon
export function NavIcon({ name, className }: { name: IconName; className?: string }) {
  const Icon = getIcon(name);
  return <Icon aria-hidden className={className} />;
}

// Safe runtime lookup for arbitrary CMS strings
export function CmsIcon({ name, className }: { name: string; className?: string }) {
  if (!(name in icons)) return null;
  const Icon = icons[name as IconName];
  return <Icon aria-hidden className={className} />;
}
```

You can also pass them on the CLI:

```bash
npx iconify-gen --include mdi:home --include solar/star-linear --barrel
```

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

# Always include specific icons and emit a typed barrel file
npx iconify-gen --include mdi:home --include mdi:bell --barrel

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

Zero config is required (`src` → `src/icons`, prefix `~icons`, format `tsx`, real JSX SVG elements). You can customize via CLI flags, plugin options, `iconify-gen.config.json`, or `"iconifyGen"` in `package.json`:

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
  },
  "include": ["mdi:home", "solar/star-linear"],
  "barrel": true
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
| `include` | `[]` | Static list of icons (`"set:name"` or `"set/name"`) to always generate and never prune |
| `barrel` | `false` | Emit a typed barrel (`true` for `<outDir>/index.ts\|js`, or a custom file path) |
| `check` | `false` | Check for missing/changed/unused icons without writing |

## License

MIT
