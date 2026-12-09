# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-08

### Added

- **File:line error diagnostics & fuzzy suggestions:** Unknown icons, missing icon sets, and missing custom SVGs now report exact relative `file:line` import locations and `"Did you mean?"` Damerau-Levenshtein / prefix / token-order suggestions.
- **`iconify-gen init` & ambient TypeScript declarations (`--dts` / `dts`):** One-command setup detecting Next.js/Vite/package manager and safely updating JSONC `tsconfig.json` `paths` (preserving comments and `baseUrl`), plus optional `.d.ts` ambient module generation verified by `--check`.
- **Dynamic / CMS-driven icons (`include` & `barrel`):** Always-generated `include` list (`"set:name"` or `"set/name"`, never pruned) and optional typed static barrel (`icons`, `IconName`, `getIcon`).
- **`defaultProps`, `scale` / `sizeMode: 'aspect'`, `currentColor`, and React 18 `forwardRef`:** Default `<svg>` props before `{...props}`, aspect-ratio and scaled `em` sizing, per-collection or global `currentColor` normalization for custom SVGs, and `React.forwardRef` wrapper support.
- **TypeScript/JS config files (`iconify-gen.config.ts`/`.mts`/`.mjs`/`.js`/`.cjs`), `defineConfig()`, and `transformSvg` hook:** Programmatic sync/async SVG transformation before JSX emit and cache-busted live config reload in watch/dev mode.
- **Multi-framework targets (`framework: 'react' | 'preact' | 'solid' | 'vue' | 'svelte'`):** Native SFC `.vue` / `.svelte` and `.tsx`/`.jsx` output with framework-appropriate ID scoping (`useId`, `createUniqueId`, `$props.id()`) and `.vue`/`.svelte` `<script>` scanning.
- **CLI inspection (`iconify-gen list`, `--files`, `--stats`, `--json`) & `inspectIcons()` API:** Per-set breakdown, importing file paths, disk footprint, largest icons, and unused file detection.
- **Incremental watch sync (`createIncrementalSyncer`):** Sub-millisecond dev saves with per-file icon index, shared refcounts, custom SVG refreshes, and folder-deletion reconciliation.
- **Cross-OS & multi-Node CI matrix** (`ubuntu-latest` on Node 20/22/24, `windows-latest` & `macos-latest` on Node 24, plus Bun) and automated GitHub Releases in `.github/workflows/release.yml`.

### Changed

- Replaced synchronous UTF-8 source scanning with an async concurrent `Buffer` scanner (`scanIconImportsAsync`) that skips non-matching files before UTF-8 decoding.
- Imported `@iconify/utils` subpaths directly (`get-icon`, `svg/build`, lazy `svg/parse`), loaded `@iconify-json/*` sets in parallel with `stat()`-validated caching, and skipped reading kept files during pruning (~2× faster cold CLI, ~270× faster dev saves).

### Fixed

- Added `"default"` export conditions to `.`, `./vite`, and `./next` in `package.json` so Node CommonJS `require('iconify-gen/next')` works seamlessly via native `require(esm)`.
- Widened `NextConfig` typing in `iconify-gen/next` (`NextConfigObject = object`) so typed `NextConfig` interfaces without string index signatures compile cleanly.
- Guarded Next.js auto-sync against `phase-production-server` (`next start`) and `next typegen`, and restricted dev file watching strictly to `phase-development-server`.

## [0.1.0] - 2026-12-08

### Added

- Initial release of `iconify-gen`: zero-plugin static Iconify React component generator for Next.js (Turbopack & Webpack), Vite, and Bun.
- CLI (`iconify-gen`) supporting one-shot generation, `--watch` mode, `--check` CI drift verification, and automatic pruning of unused icon components.
- Framework integrations for Next.js (`iconify-gen/next`) and Vite (`iconify-gen/vite`).
- Automatic React `useId()` scoping for SVG `id="..."` attributes and `url(#...)` / `href="#..."` / `xlinkHref="#..."` references, keeping plain icons hook-free.
- Optional Iconify API fallback (`fetch: true` / `--fetch`) to batch-fetch missing icon sets once from `api.iconify.design` while staying offline for already-generated icons.
- Custom local SVG collections (`customCollections` / `--custom <set>=<dir>`) processed through the same JSX emit, `useId()` scoping, and prune pipeline.
- Automated npm publishing workflow (`.github/workflows/release.yml`) with provenance on `v*` tags.

[Unreleased]: https://github.com/christianwdev/iconify-gen/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/christianwdev/iconify-gen/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/christianwdev/iconify-gen/releases/tag/v0.1.0
