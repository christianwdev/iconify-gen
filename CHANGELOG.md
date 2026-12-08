# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Changes staged for **v0.1.1**:

### Added

- Cross-OS and multi-Node CI matrix (`ubuntu-latest` on Node 20/22/24, `windows-latest` and `macos-latest` on Node 24, plus Bun) with a Node CommonJS `require()` export smoke check.
- Automated GitHub Release creation in `.github/workflows/release.yml` using `gh release create --generate-notes` after publishing to npm.
- `CHANGELOG.md` following Keep a Changelog format.
- Incremental watch sync (`createIncrementalSyncer`) with per-file icon reference tracking, shared refcounts, custom SVG change detection, and directory deletion reconciliation.

### Changed

- Replaced synchronous UTF-8 source scanning with an async `Buffer`-based fast-path scanner (`scanIconImportsAsync`) that skips files without the configured prefix before decoding strings.
- Loaded `@iconify-json/*` icon sets via direct subpath imports (`@iconify-json/<set>/icons.json`) with parallel I/O across icon reads, writes, and pruning.

### Fixed

- Added `"default"` export conditions to `.`, `./vite`, and `./next` in `package.json` so Node CommonJS `require('iconify-gen/next')` works seamlessly alongside ESM `import`.
- Widened `NextConfig` typing in `iconify-gen/next` (`NextConfigObject = object`) so typed `NextConfig` objects from `next` pass without index-signature errors.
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

[Unreleased]: https://github.com/christianwdev/iconify-gen/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/christianwdev/iconify-gen/releases/tag/v0.1.0
