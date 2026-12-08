# iconify-gen

Zero-plugin static Iconify component generator for React, Next.js (Turbopack & Webpack), Vite, and Bun.

Import icons directly from `~icons/<set>/<name>` just like `unplugin-icons`, without bundler virtual modules or runtime network fetches. `iconify-gen` scans your source files, generates clean, typed static `.tsx` or `.jsx` components on disk from `@iconify-json/*`, auto-prunes unused icons, and verifies everything in CI.

## Why?

- **Works everywhere:** Next.js Turbopack, Webpack, Vite, Bun, Node, Storybook, and test runners—no bundler virtual-module hacks.
- **Zero runtime overhead:** Plain static React components with real JSX SVG elements (no `dangerouslySetInnerHTML` by default, no CDN requests).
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

## Framework auto-sync

### Next.js (Turbopack & Webpack)

```ts
import { withIconifyGen } from 'iconify-gen/next';

export default withIconifyGen({
  // your Next.js config
});
```

Runs automatically on `next dev` and `next build`, and watches for new or removed icon imports during dev without touching bundler loaders.

### Vite

```ts
import react from '@vitejs/plugin-react';
import iconifyGen from 'iconify-gen/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), iconifyGen()],
});
```

### CLI & CI

```bash
# Generate and prune icons once
npx iconify-gen

# Watch for changes
npx iconify-gen --watch

# Verify generated icons are up to date in CI
npx iconify-gen --check
```

## Configuration

Zero config is required (`src` → `src/icons`, prefix `~icons`, format `tsx`, real JSX SVG elements). You can customize via CLI flags, plugin options, `iconify-gen.config.json`, or `"iconifyGen"` in `package.json`:

```json
{
  "src": "src",
  "outDir": "src/icons",
  "prefix": "~icons",
  "format": "tsx",
  "renderMode": "jsx"
}
```

| Option | Default | Description |
| --- | --- | --- |
| `src` | `"src"` | Source directory (or array of directories) to scan |
| `outDir` | `"src/icons"` | Output directory for generated icon components |
| `prefix` | `"~icons"` | Import path prefix to scan |
| `format` | `"tsx"` | Output format (`"tsx"` with `SVGProps<SVGSVGElement>` or `"jsx"`) |
| `renderMode` | `"jsx"` | `"jsx"` for real JSX SVG elements, or `"raw"` for `dangerouslySetInnerHTML` |
| `check` | `false` | Check for missing/changed/unused icons without writing |

## License

MIT
