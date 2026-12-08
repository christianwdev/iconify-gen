# iconify-gen

Zero-plugin static Iconify component generator for React, Preact, Solid, Vue, Svelte, Next.js (Turbopack & Webpack), Vite, and Bun.

Import icons directly from `~icons/<set>/<name>` just like `unplugin-icons`, without bundler virtual modules or runtime network fetches. `iconify-gen` scans your source files (`.ts`, `.tsx`, `.js`, `.jsx`, `.vue`, `.svelte`), generates clean, typed static components on disk from `@iconify-json/*`, local SVG directories, or optional one-time Iconify API fetches, auto-prunes unused icons, and verifies everything in CI.

## Why?

- **Works everywhere:** Next.js Turbopack, Webpack, Vite, Bun, Node, Storybook, and test runners—no bundler virtual-module hacks.
- **Multi-framework targets:** Emit idiomatic static components for **React** (default), **Preact**, **Solid**, **Vue 3** (`.vue` SFC), and **Svelte 5** (`.svelte`) with zero runtime overhead and zero hooks for plain icons.
- **Safe SVG ID scoping:** Icons that define `<linearGradient>`, `<clipPath>`, `<mask>`, or other SVG `id="..."` attributes automatically scope IDs and `url(#...)` / `href="#..."` / `xlink:href="#..."` references using each framework's native unique ID primitive (`useId`, `createUniqueId`, `$props.id()`)—plain icons stay hook-free.
- **Custom local SVGs & optional API fallback:** Map local `.svg` directories via `customCollections`, or enable `fetch: true` (`--fetch`) to fetch missing icon sets once from `api.iconify.design` and stay 100% offline thereafter.
- **Dynamic & CMS-driven icons:** Pin icons that aren't statically imported via `include` and emit an optional typed `barrel` (`icons`, `IconName`, `getIcon`) for runtime lookups.
- **Actionable diagnostics:** Errors for typos, missing custom SVGs, or missing icon sets report the exact importing `file:line` with `"Did you mean?"` fuzzy suggestions.
- **TypeScript autocomplete & zero red squiggles:** Enable `dts: true` (`--dts`) to emit ambient module declarations for used icons, custom SVGs, and a `~icons/*` wildcard fallback.
- **Auto-pruned & CI-checked:** Removed icon imports are automatically deleted; `--check` fails CI if generated icons or `.d.ts` declarations drift.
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
    "brand": "./src/assets/svg",
    "ui": {
      "dir": "./src/assets/ui-icons",
      "currentColor": true
    }
  }
}
```

- Pass a string path (`"brand": "./src/assets/svg"`) to preserve original SVG colors.
- Pass `{ "dir": "...", "currentColor": true }` (or set top-level `"currentColor": true` / `--current-color`) to automatically normalize hardcoded monochrome hex, `rgb()`/`hsl()`, and named `fill` / `stroke` colors in custom SVGs to `currentColor` while preserving `none`, `transparent`, `inherit`, `currentColor`, `url(#...)`, and `var(...)`.

```tsx
import BrandLogo from '~icons/brand/logo';

export function Header() {
  return <BrandLogo className="h-8 w-8" />;
}
```

You can also pass custom collections on the CLI with `--custom brand=./src/assets/svg`.

## Framework targets (`framework`)

Set `framework` in `iconify-gen.config.json`, plugin options, or via `--framework <name>`:

| Framework | Output | Props typing (`format: "tsx"`) | ID scoping (only when SVG has `id="..."`) |
| --- | --- | --- | --- |
| `react` (default) | `.tsx` / `.jsx` | `SVGProps<SVGSVGElement>` from `'react'` | `useId()` from `'react'` |
| `preact` | `.tsx` / `.jsx` | `JSX.SVGAttributes<SVGSVGElement>` from `'preact'` | `useId()` from `'preact/hooks'` |
| `solid` | `.tsx` / `.jsx` | `ComponentProps<'svg'>` from `'solid-js'` | `createUniqueId()` from `'solid-js'` |
| `vue` | `.vue` | `<script setup lang="ts">` (`<script setup>` for `jsx`) | `useId()` from `'vue'` |
| `svelte` | `.svelte` | `SVGAttributes<SVGSVGElement>` from `'svelte/elements'` + `$props()` | `$props.id()` |

### Vue 3

```bash
npx iconify-gen --framework vue
```

```vue
<script setup lang="ts">
import HomeIcon from '~icons/mdi/home.vue';
</script>

<template>
  <HomeIcon class="icon" aria-hidden="true" />
</template>
```

### Svelte 5

```bash
npx iconify-gen --framework svelte
```

```svelte
<script lang="ts">
import HomeIcon from '~icons/mdi/home.svelte';
</script>

<HomeIcon class="icon" aria-hidden="true" />
```

### Solid & Preact

```bash
npx iconify-gen --framework solid
# or
npx iconify-gen --framework preact
```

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

## Default props, sizing, and React 18 `forwardRef`

### Default `<svg>` props (`defaultProps`)

Emit default attributes on every generated `<svg>` element before `{...props}` so callers can still override any attribute per usage:

```json
{
  "defaultProps": {
    "aria-hidden": true,
    "focusable": false,
    "className": "icon"
  }
}
```

### Scaling & aspect-ratio sizing (`scale`, `sizeMode`)

By default, icons emit `width="1em" height="1em"` for backwards compatibility. Customize sizing via `scale` and `sizeMode`:

- `scale`: Multiplies dimensions in `em` (e.g. `"scale": 1.25` emits `1.25em`).
- `sizeMode`: `"square"` (default, `width === height`) or `"aspect"` (computes `width` and `height` from each icon's `viewBox`, so a wide logo with `viewBox="0 0 120 32"` emits `width="3.75em" height="1em"` instead of squishing to `1em × 1em`).

```json
{
  "scale": 1.25,
  "sizeMode": "aspect"
}
```

### React 18 `forwardRef`

Generated components default to plain functions (`forwardRef: false`) with zero wrapper overhead for React 19. For React 18 apps that pass `ref` to icons, enable `forwardRef: true` (or `--forward-ref`):

```json
{
  "forwardRef": true
}
```

Components are wrapped in `forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>((props, ref) => ...)` (or JS `forwardRef((props, ref) => ...)` in `jsx` format), forwarding `ref={ref}` to `<svg>` while preserving `.displayName` and `useId()` scoping.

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

# Generate for Vue, Svelte, Solid, or Preact
npx iconify-gen --framework vue

# Generate icons and ambient TypeScript declarations
npx iconify-gen --dts

# Fetch missing sets from api.iconify.design when not installed locally
npx iconify-gen --fetch

# Map local SVG directories (with optional currentColor normalization & aspect-ratio sizing)
npx iconify-gen --custom brand=./src/assets/svg --current-color --size-mode aspect --scale 1.25

# Emit React 18 forwardRef components
npx iconify-gen --forward-ref

# Always include specific icons and emit a typed barrel file
npx iconify-gen --include mdi:home --include mdi:bell --barrel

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
  "framework": "react",
  "format": "tsx",
  "renderMode": "jsx",
  "dts": true,
  "scale": 1,
  "sizeMode": "square",
  "forwardRef": false,
  "defaultProps": {
    "aria-hidden": true,
    "focusable": false
  },
  "fetch": false,
  "currentColor": false,
  "customCollections": {
    "brand": "./src/assets/svg",
    "ui": {
      "dir": "./src/assets/ui-icons",
      "currentColor": true
    }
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
| `framework` | `"react"` | Target framework (`"react"`, `"preact"`, `"solid"`, `"vue"`, or `"svelte"`) |
| `format` | `"tsx"` | Output format (`"tsx"` for TypeScript or `"jsx"` for JavaScript) |
| `renderMode` | `"jsx"` | `"jsx"` for native SVG elements, or `"raw"` for `dangerouslySetInnerHTML`/`innerHTML`/`v-html`/`{@html}` |
| `dts` | `false` | Emit ambient `.d.ts` declarations (`true` → `<outDir>/iconify-gen.d.ts`, or a custom file path) |
| `defaultProps` | `{}` | Default attributes emitted on `<svg>` before `{...props}` (caller props override defaults) |
| `scale` | `1` | Scale multiplier for icon dimensions in `em` (e.g. `1.25` → `1.25em`) |
| `sizeMode` | `"square"` | `"square"` (`width === height`) or `"aspect"` (preserve `viewBox` aspect ratio) |
| `forwardRef` | `false` | Wrap generated components in `React.forwardRef` for React 18 compatibility |
| `currentColor` | `false` | Default `currentColor` normalization for `customCollections` (can be overridden per collection) |
| `fetch` | `false` | Fetch missing icon sets from `api.iconify.design` when not installed locally |
| `customCollections` | `{}` | Map custom set prefixes to local SVG directories (`string` or `{ dir, currentColor? }`) |
| `include` | `[]` | Static list of icons (`"set:name"` or `"set/name"`) to always generate and never prune |
| `barrel` | `false` | Emit a typed barrel (`true` for `<outDir>/index.ts\|js`, or a custom file path) |
| `transformSvg` | `undefined` | `(svg, { set, name, source }) => string \| Promise<string>` hook run on the SVG body before JSX emit (`source` is `'local' \| 'fetch' \| 'custom'`) |
| `check` | `false` | Check for missing/changed/unused icons and stale `.d.ts` without writing |

## License

MIT
