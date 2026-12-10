import { createHash } from 'node:crypto';
import { existsSync, readFileSync, watch } from 'node:fs';
import { mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getIconData } from '@iconify/utils/lib/icon-set/get-icon';
import { iconToSVG } from '@iconify/utils/lib/svg/build';
import type { IconifyIcon, IconifyJSON } from '@iconify/types';
import {
  formatIconLocations,
  formatImportedAtSuffix,
  formatSuggestionsSuffix,
  suggestIconNames,
} from './diagnostics.js';
import {
  DEFAULT_HEADER,
  DEFAULT_HTML_HEADER,
  getDefaultHeader,
  getIconFileExtension,
  isIconFramework,
  renderBarrelFile,
  renderDtsFile,
  renderIconFile,
} from './render.js';
import {
  buildImportPattern,
  hasSourceExtension,
  scanFileForIcons,
  scanIconImportsWithIndexAsync,
} from './scan.js';
import { normalizeSvgCurrentColor } from './svgToJsx.js';
import type {
  BarrelStatus,
  CustomCollectionConfig,
  DefaultSvgProps,
  GenerateIconsResult,
  IconDiskStatus,
  IconFormat,
  IconFramework,
  IconifyGenOptions,
  IconLocation,
  IconRef,
  IconSetStats,
  IconSource,
  IconSourceType,
  InspectedIcon,
  InspectIconsResult,
  RenderMode,
  ResolvedCustomCollection,
  ResolvedIconifyGenOptions,
  SizeMode,
  SvgTransform,
  UnusedIconFile,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';

export { DEFAULT_HEADER, DEFAULT_HTML_HEADER };
const GENERATED_ICON_EXTENSIONS = new Set(['.tsx', '.jsx', '.vue', '.svelte']);
const DEFAULT_IGNORE = ['node_modules', '.git', '.next', 'dist', 'build', '.turbo', '.nuxt', '.svelte-kit'];
const CONFIG_FILE_PREFIX = 'iconify-gen.config.';
const CONFIG_FILE_NAME = `${CONFIG_FILE_PREFIX}json`;
const MODULE_CONFIG_EXTS = ['ts', 'mts', 'mjs', 'js', 'cjs'] as const;
const DEFAULT_DTS_FILE_NAME = 'iconify-gen.d.ts';
const CUSTOM_ICON_NAME_RE = /^[a-z0-9_-]+$/;
const ICONIFY_API_BASE_URL = 'https://api.iconify.design';
const MAX_FETCH_QUERY_LENGTH = 400;
const IO_CONCURRENCY = 64;
const LARGEST_ICONS_LIMIT = 5;

type CachedCollection = {
  mtimeMs: number;
  size: number;
  data: IconifyJSON;
};

type SvgParseModule = typeof import('@iconify/utils/lib/svg/parse');

const collectionFileCache = new Map<string, CachedCollection>();
const selfRequire = createRequire(import.meta.url);
let svgParseModulePromise: Promise<SvgParseModule> | null = null;

function loadSvgParseModule(): Promise<SvgParseModule> {
  if (!svgParseModulePromise) {
    svgParseModulePromise = import('@iconify/utils/lib/svg/parse');
  }

  return svgParseModulePromise;
}

function iconKey(ref: IconRef): string {
  return `${ref.set}/${ref.name}`;
}

function parseIconKey(key: string): IconRef {
  const slash = key.indexOf('/');

  return {
    set: key.slice(0, slash),
    name: key.slice(slash + 1),
  };
}

const INCLUDE_ICON_PATTERN = /^([a-z0-9-]+)[:/]([a-z0-9_-]+)$/i;

export function parseIconRef(input: string): IconRef {
  const match = typeof input === 'string' ? INCLUDE_ICON_PATTERN.exec(input.trim()) : null;

  if (!match) {
    throw new Error(
      `Invalid include icon ${typeof input === 'string' ? `"${input}"` : JSON.stringify(input)}. Expected "<set>:<name>" or "<set>/<name>" (e.g. "mdi:home" or "solar/star-linear").`,
    );
  }

  return { set: match[1]!.toLowerCase(), name: match[2]!.toLowerCase() };
}

function dedupeSortedRefs(lists: ReadonlyArray<Iterable<IconRef>>): IconRef[] {
  const map = new Map<string, IconRef>();

  for (const list of lists) {
    for (const ref of list) map.set(iconKey(ref), ref);
  }

  return [...map.values()].sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function hasGeneratedHeader({ contents, header }: { contents: string; header: string }): boolean {
  return (
    contents.startsWith(header) ||
    (header === DEFAULT_HEADER && contents.startsWith(DEFAULT_HTML_HEADER)) ||
    (header === DEFAULT_HTML_HEADER && contents.startsWith(DEFAULT_HEADER))
  );
}

async function readBufferIfExists(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath);
  } catch (error) {
    if (isEnoent(error)) return null;

    throw error;
  }
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (isEnoent(error)) return null;

    throw error;
  }
}

function toRelativePosix({ cwd, targetPath }: { cwd: string; targetPath: string }): string {
  const rel = relative(cwd, targetPath);
  return rel ? rel.split(sep).join('/') : '.';
}

async function mapWithConcurrency<T>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;

  const limit = Math.min(concurrency, items.length);
  let cursor = 0;

  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (cursor < items.length) {
        const item = items[cursor++];

        if (item !== undefined) {
          await worker(item);
        }
      }
    }),
  );
}

export function defineConfig(config: IconifyGenOptions): IconifyGenOptions {
  return config;
}

function isConfigFilePath({ filePath, cwd }: { filePath: string; cwd: string }): boolean {
  const name = basename(filePath);
  return dirname(filePath) === cwd && (name === 'package.json' || name.startsWith(CONFIG_FILE_PREFIX));
}

function parseOptionsRecord(raw: unknown): IconifyGenOptions {
  if (!isObjectRecord(raw)) return {};

  const parsed: IconifyGenOptions = {};

  if (typeof raw.src === 'string' || (Array.isArray(raw.src) && raw.src.every(item => typeof item === 'string'))) {
    parsed.src = raw.src;
  }

  if (typeof raw.outDir === 'string') parsed.outDir = raw.outDir;

  if (typeof raw.prefix === 'string') parsed.prefix = raw.prefix;

  if (raw.format === 'tsx' || raw.format === 'jsx') parsed.format = raw.format;

  if (isIconFramework(raw.framework)) parsed.framework = raw.framework;

  if (raw.renderMode === 'jsx' || raw.renderMode === 'raw') parsed.renderMode = raw.renderMode;

  if (typeof raw.fetch === 'boolean') parsed.fetch = raw.fetch;

  if (isObjectRecord(raw.customCollections)) {
    const customCollections: Record<string, CustomCollectionConfig> = {};

    for (const [key, value] of Object.entries(raw.customCollections)) {
      if (typeof value === 'string') {
        customCollections[key] = value;
      } else if (isObjectRecord(value) && typeof value.dir === 'string') {
        customCollections[key] = {
          dir: value.dir,
          ...(typeof value.currentColor === 'boolean' ? { currentColor: value.currentColor } : {}),
        };
      }
    }

    parsed.customCollections = customCollections;
  }

  if (typeof raw.currentColor === 'boolean') parsed.currentColor = raw.currentColor;

  if (isObjectRecord(raw.defaultProps)) {
    const defaultProps: DefaultSvgProps = {};

    for (const [key, value] of Object.entries(raw.defaultProps)) {
      if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
        defaultProps[key] = value;
      }
    }

    parsed.defaultProps = defaultProps;
  }

  if (typeof raw.scale === 'number') parsed.scale = raw.scale;

  if (raw.sizeMode === 'square' || raw.sizeMode === 'aspect') parsed.sizeMode = raw.sizeMode;

  if (typeof raw.forwardRef === 'boolean') parsed.forwardRef = raw.forwardRef;

  if (Array.isArray(raw.ignore) && raw.ignore.every(item => typeof item === 'string')) {
    parsed.ignore = raw.ignore;
  }

  if (raw.include !== undefined) {
    if (!Array.isArray(raw.include) || !raw.include.every(item => typeof item === 'string')) {
      throw new Error(
        'Invalid "include" option in config: expected an array of strings (e.g. ["mdi:home", "solar/star-linear"]).',
      );
    }

    parsed.include = raw.include;
  }

  if (raw.barrel !== undefined) {
    if (typeof raw.barrel !== 'boolean' && typeof raw.barrel !== 'string') {
      throw new Error('Invalid "barrel" option in config: expected a boolean or file path string.');
    }

    parsed.barrel = raw.barrel;
  }

  if (typeof raw.header === 'string') parsed.header = raw.header;

  if (typeof raw.dts === 'boolean' || typeof raw.dts === 'string') parsed.dts = raw.dts;
  if (typeof raw.transformSvg === 'function') parsed.transformSvg = raw.transformSvg as SvgTransform;

  return parsed;
}

export function loadConfig(cwd: string = process.cwd()): IconifyGenOptions {
  const configPath = join(cwd, CONFIG_FILE_NAME);

  if (existsSync(configPath)) {
    const raw: unknown = JSON.parse(readFileSync(configPath, 'utf8'));

    return parseOptionsRecord(raw);
  }

  const pkgPath = join(cwd, 'package.json');

  if (existsSync(pkgPath)) {
    const raw: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'));

    if (isObjectRecord(raw) && raw.iconifyGen !== undefined) {
      return parseOptionsRecord(raw.iconifyGen);
    }
  }

  return {};
}

export async function loadConfigAsync(cwd: string = process.cwd()): Promise<IconifyGenOptions> {
  const absCwd = resolve(cwd);

  for (const ext of MODULE_CONFIG_EXTS) {
    const fileName = `${CONFIG_FILE_PREFIX}${ext}`;
    const configPath = join(absCwd, fileName);
    const fileStat = await stat(configPath).catch(err => (isEnoent(err) ? null : Promise.reject(err)));
    if (!fileStat?.isFile()) continue;

    const hash = createHash('sha1').update(await readFile(configPath)).digest('hex').slice(0, 12);
    // Invalidate Node CJS and Bun module caches so live config edits reload immediately.
    delete selfRequire.cache[configPath];
    try {
      delete selfRequire.cache[selfRequire.resolve(configPath)];
    } catch {}

    let mod: unknown;
    try {
      mod = await import(`${pathToFileURL(configPath).href}?t=${fileStat.mtimeMs}-${hash}`);
    } catch (error) {
      const isTs = ext === 'ts' || ext === 'mts';
      const isBun = typeof (process.versions as Record<string, string | undefined>).bun === 'string';
      const [majorStr, minorStr] = (process.versions.node ?? '').split('.');
      const major = Number(majorStr);
      const minor = Number(minorStr);
      const lacksNativeTs = major > 0 && (major < 22 || (major === 22 && minor < 6));

      if (
        isTs &&
        !isBun &&
        ((error as NodeJS.ErrnoException)?.code === 'ERR_UNKNOWN_FILE_EXTENSION' ||
          (lacksNativeTs && error instanceof SyntaxError))
      ) {
        throw new Error(
          `Cannot load TypeScript config "${fileName}" on Node ${process.versions.node}. Native TypeScript execution requires Bun or Node >= 22.6 (pass --experimental-strip-types on Node 22.6-22.17, or use Node >= 22.18 / 23.6+ by default). Upgrade Node, run with Bun, or use "iconify-gen.config.mjs" / "iconify-gen.config.json" instead.`,
          { cause: error },
        );
      }

      throw new Error(`Failed to load config "${fileName}": ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }

    let raw: unknown = mod && typeof mod === 'object' && 'default' in mod ? (mod as { default: unknown }).default : mod;
    if (isObjectRecord(raw) && raw.default !== undefined) raw = raw.default;
    if (typeof raw === 'function') raw = await (raw as () => unknown)();

    return parseOptionsRecord(raw);
  }

  const jsonText = await readTextIfExists(join(absCwd, CONFIG_FILE_NAME));
  if (jsonText !== null) return parseOptionsRecord(JSON.parse(jsonText));

  const pkgText = await readTextIfExists(join(absCwd, 'package.json'));
  const pkg: unknown = pkgText !== null ? JSON.parse(pkgText) : null;
  return isObjectRecord(pkg) && pkg.iconifyGen !== undefined ? parseOptionsRecord(pkg.iconifyGen) : {};
}

function mergeResolvedOptions({
  cwd,
  fileConfig,
  options,
}: {
  cwd: string;
  fileConfig: IconifyGenOptions;
  options: IconifyGenOptions;
}): ResolvedIconifyGenOptions {
  const merged: IconifyGenOptions = { ...fileConfig, ...options };
  const rawSrc = merged.src ?? 'src';
  const outDir = resolve(cwd, merged.outDir ?? 'src/icons');
  const format: IconFormat = merged.format ?? 'tsx';
  const framework: IconFramework = merged.framework ?? 'react';
  const currentColor = merged.currentColor ?? false;
  const scale = merged.scale ?? 1;
  const dts =
    merged.dts === true
      ? join(outDir, DEFAULT_DTS_FILE_NAME)
      : typeof merged.dts === 'string' && merged.dts.trim().length > 0
        ? resolve(cwd, merged.dts.trim())
        : null;
  let include: IconRef[] = [];

  if (merged.include !== undefined) {
    if (!Array.isArray(merged.include)) {
      throw new Error(
        'Invalid "include" option: expected an array of strings (e.g. ["mdi:home", "solar/star-linear"]).',
      );
    }

    const parsed = new Map<string, IconRef>();

    for (const entry of merged.include) {
      const ref = parseIconRef(entry);
      parsed.set(iconKey(ref), ref);
    }

    include = [...parsed.values()].sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));
  }

  let barrel: string | null = null;

  if (merged.barrel === true) {
    barrel = join(outDir, format === 'tsx' ? 'index.ts' : 'index.js');
  } else if (typeof merged.barrel === 'string') {
    const trimmed = merged.barrel.trim();
    if (!trimmed) throw new Error('Invalid "barrel" option: path must be a non-empty string.');
    barrel = resolve(cwd, trimmed);
  } else if (merged.barrel !== undefined && merged.barrel !== false) {
    throw new Error('Invalid "barrel" option: expected a boolean or file path string.');
  }

  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    throw new Error(`Invalid scale "${String(scale)}". Expected a positive finite number.`);
  }

  const sizeMode: SizeMode = merged.sizeMode ?? 'square';

  if (sizeMode !== 'square' && sizeMode !== 'aspect') {
    throw new Error(`Invalid sizeMode "${String(sizeMode)}". Expected "square" or "aspect".`);
  }

  const customCollections: Record<string, ResolvedCustomCollection> = {};

  for (const [key, entry] of Object.entries({ ...fileConfig.customCollections, ...options.customCollections })) {
    const set = key.trim().toLowerCase();
    const dir = typeof entry === 'string' ? entry : entry?.dir;
    if (set && dir) {
      customCollections[set] = {
        dir: resolve(cwd, dir),
        currentColor: typeof entry === 'string' ? currentColor : (entry.currentColor ?? currentColor),
      };
    }
  }

  const transformSvg = options.transformSvg ?? fileConfig.transformSvg;

  return {
    cwd,
    srcDirs: Array.isArray(rawSrc) ? rawSrc.map(dir => resolve(cwd, dir)) : [resolve(cwd, rawSrc)],
    outDir,
    prefix: merged.prefix ?? '~icons',
    format,
    framework,
    renderMode: merged.renderMode ?? 'jsx',
    check: merged.check ?? false,
    fetch: merged.fetch ?? false,
    customCollections,
    currentColor,
    defaultProps: { ...fileConfig.defaultProps, ...options.defaultProps },
    scale,
    sizeMode,
    forwardRef: merged.forwardRef ?? false,
    include,
    barrel,
    dts,
    ignore: new Set([...DEFAULT_IGNORE, ...(merged.ignore ?? [])]),
    header: merged.header ?? getDefaultHeader(framework),
    ...(transformSvg ? { transformSvg } : {}),
  };
}

export function resolveOptions(options: IconifyGenOptions = {}): ResolvedIconifyGenOptions {
  const cwd = resolve(options.cwd ?? process.cwd());
  return mergeResolvedOptions({ cwd, fileConfig: loadConfig(cwd), options });
}

export async function resolveOptionsAsync(options: IconifyGenOptions = {}): Promise<ResolvedIconifyGenOptions> {
  const cwd = resolve(options.cwd ?? process.cwd());
  return mergeResolvedOptions({ cwd, fileConfig: await loadConfigAsync(cwd), options });
}

function resolveLocalCollectionPath({ set, resolvers }: { set: string; resolvers: NodeRequire[] }): string | null {
  const specifier = `@iconify-json/${set}/icons.json`;

  for (const resolver of resolvers) {
    try {
      return resolver.resolve(specifier);
    } catch {
      continue;
    }
  }

  return null;
}

async function loadLocalCollectionByPath(resolvedPath: string): Promise<IconifyJSON> {
  const fileStat = await stat(resolvedPath);
  const cached = collectionFileCache.get(resolvedPath);

  if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
    return cached.data;
  }

  const raw = await readFile(resolvedPath, 'utf8');
  const data = JSON.parse(raw) as IconifyJSON;
  collectionFileCache.set(resolvedPath, {
    mtimeMs: fileStat.mtimeMs,
    size: fileStat.size,
    data,
  });

  return data;
}

async function loadLocalCollectionsParallel({
  sets,
  cwd,
}: {
  sets: Iterable<string>;
  cwd: string;
}): Promise<Map<string, IconifyJSON | null>> {
  const resolvers = [createRequire(join(cwd, 'package.json')), selfRequire];
  const results = new Map<string, IconifyJSON | null>();
  const toLoad: Array<{ set: string; path: string }> = [];

  for (const set of sets) {
    const resolvedPath = resolveLocalCollectionPath({ set, resolvers });

    if (!resolvedPath) {
      results.set(set, null);
      continue;
    }

    toLoad.push({ set, path: resolvedPath });
  }

  await Promise.all(
    toLoad.map(async ({ set, path }) => {
      const data = await loadLocalCollectionByPath(path);
      results.set(set, data);
    }),
  );

  return results;
}

async function resolveCustomSvgPath(
  dir: string,
  name: string,
  dirListingCache: Map<string, Map<string, string> | null>,
): Promise<string | null> {
  const exactPath = join(dir, `${name}.svg`);

  try {
    await stat(exactPath);

    return exactPath;
  } catch (error) {
    if (!isEnoent(error)) throw error;
  }

  let listing = dirListingCache.get(dir);

  if (listing === undefined) {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      listing = new Map<string, string>();

      for (const entry of entries) {
        if (entry.isFile()) {
          listing.set(entry.name.toLowerCase(), join(dir, entry.name));
        }
      }
    } catch (error) {
      if (isEnoent(error)) {
        listing = null;
      } else {
        throw error;
      }
    }

    dirListingCache.set(dir, listing);
  }

  return listing?.get(`${name.toLowerCase()}.svg`) ?? null;
}

async function loadCustomSvgIcon({
  dir,
  currentColor,
  ref,
  cwd,
  dirListingCache,
}: {
  dir: string;
  currentColor: boolean;
  ref: IconRef;
  cwd: string;
  dirListingCache: Map<string, Map<string, string> | null>;
}): Promise<IconifyIcon> {
  const expectedPath = join(dir, `${ref.name}.svg`);
  const svgPath = await resolveCustomSvgPath(dir, ref.name, dirListingCache);

  if (!svgPath) {
    const available: string[] = [];

    for (const name of dirListingCache.get(dir)?.keys() ?? []) {
      if (name.endsWith('.svg')) available.push(name.slice(0, -4));
    }

    const locationText = formatIconLocations({ locations: ref.locations, cwd });
    const detail = locationText ? `expected "${expectedPath}", imported at ${locationText}` : `expected "${expectedPath}"`;
    throw new Error(
      `Unknown custom icon "${ref.set}:${ref.name}" (${detail}).${formatSuggestionsSuffix(suggestIconNames({ query: ref.name, candidates: available }))}`,
    );
  }

  const [{ parseSVGContent, convertParsedSVG }, rawText] = await Promise.all([
    loadSvgParseModule(),
    readFile(svgPath, 'utf8'),
  ]);
  const raw = rawText.replace(/^\uFEFF/, '');
  const parsed = parseSVGContent(raw);

  if (!parsed) {
    throw new Error(
      `Invalid SVG file "${svgPath}" for custom icon "${ref.set}:${ref.name}"${formatImportedAtSuffix({ locations: ref.locations, cwd })}.`,
    );
  }

  let data = convertParsedSVG(parsed);

  if (!data) {
    const width = Number.parseFloat(parsed.attribs.width ?? '');
    const height = Number.parseFloat(parsed.attribs.height ?? '');

    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      data = convertParsedSVG({
        ...parsed,
        attribs: {
          ...parsed.attribs,
          viewBox: `0 0 ${width} ${height}`,
        },
      });
    }
  }

  if (!data) {
    throw new Error(
      `SVG file "${svgPath}" for custom icon "${ref.set}:${ref.name}"${formatImportedAtSuffix({ locations: ref.locations, cwd })} is missing a valid viewBox or width/height.`,
    );
  }

  return currentColor ? { ...data, body: normalizeSvgCurrentColor(data.body) } : data;
}

function chunkIconNames(names: string[]): string[][] {
  const chunks: string[][] = [];
  let current: string[] = [];
  let currentLength = 0;

  for (const name of names) {
    const encodedLen = encodeURIComponent(name).length;
    const nextLength = current.length === 0 ? encodedLen : currentLength + 1 + encodedLen;

    if (current.length > 0 && nextLength > MAX_FETCH_QUERY_LENGTH) {
      chunks.push(current);
      current = [name];
      currentLength = encodedLen;
      continue;
    }

    current.push(name);
    currentLength = nextLength;
  }

  if (current.length > 0) chunks.push(current);

  return chunks;
}

async function fetchCollectionIcons({
  set,
  names,
  locations,
  cwd,
}: {
  set: string;
  names: string[];
  locations?: readonly IconLocation[];
  cwd: string;
}): Promise<IconifyJSON> {
  if (typeof globalThis.fetch !== 'function') {
    throw new Error(
      'Global fetch() is not available in this runtime. Upgrade to Node >= 20 or install @iconify-json packages locally.',
    );
  }

  const locationSuffix = formatImportedAtSuffix({ locations, cwd });
  const mergedIcons: Record<string, IconifyIcon> = {};
  const mergedAliases: NonNullable<IconifyJSON['aliases']> = {};
  const defaults: Partial<Pick<IconifyJSON, 'width' | 'height' | 'left' | 'top'>> = {};

  for (const chunk of chunkIconNames(names)) {
    const query = chunk.map(encodeURIComponent).join(',');
    const url = `${ICONIFY_API_BASE_URL}/${encodeURIComponent(set)}.json?icons=${query}`;

    let response: Response;

    try {
      response = await globalThis.fetch(url);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Failed to fetch icon set "${set}" from Iconify API${locationSuffix}: ${detail}`);
    }

    if (!response.ok) {
      throw new Error(
        `Failed to fetch icon set "${set}" from Iconify API (${response.status} ${response.statusText || 'HTTP error'})${locationSuffix}.`,
      );
    }

    const payload: unknown = await response.json();

    if (!isObjectRecord(payload) || !isObjectRecord(payload.icons)) {
      throw new Error(`Invalid response from Iconify API for icon set "${set}"${locationSuffix}.`);
    }

    const data = payload as unknown as IconifyJSON;

    if (data.width !== undefined && defaults.width === undefined) defaults.width = data.width;
    if (data.height !== undefined && defaults.height === undefined) defaults.height = data.height;
    if (data.left !== undefined && defaults.left === undefined) defaults.left = data.left;
    if (data.top !== undefined && defaults.top === undefined) defaults.top = data.top;

    Object.assign(mergedIcons, data.icons);

    if (data.aliases) {
      Object.assign(mergedAliases, data.aliases);
    }
  }

  const result: IconifyJSON = {
    prefix: set,
    icons: mergedIcons,
    ...defaults,
  };

  if (Object.keys(mergedAliases).length > 0) {
    result.aliases = mergedAliases;
  }

  return result;
}

async function listUnusedGeneratedIconFilesWithSize({
  dir,
  header,
  keepPaths,
}: {
  dir: string;
  header: string;
  keepPaths: Set<string>;
}): Promise<Array<{ path: string; bytes: number }>> {
  let entries;

  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) return [];

    throw error;
  }

  const subdirs: Promise<Array<{ path: string; bytes: number }>>[] = [];
  const candidateFiles: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      subdirs.push(listUnusedGeneratedIconFilesWithSize({ dir: fullPath, header, keepPaths }));
      continue;
    }

    if (!GENERATED_ICON_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;

    // Skip reading files that are actively kept — zero wasted syscalls on unchanged icons.
    if (keepPaths.has(resolve(fullPath))) continue;

    candidateFiles.push(fullPath);
  }

  const unused: Array<{ path: string; bytes: number }> = [];

  await mapWithConcurrency(candidateFiles, IO_CONCURRENCY, async filePath => {
    const buf = await readBufferIfExists(filePath);

    if (buf !== null && hasGeneratedHeader({ contents: buf.toString('utf8'), header })) {
      unused.push({ path: filePath, bytes: buf.byteLength });
    }
  });

  if (subdirs.length > 0) {
    const nested = await Promise.all(subdirs);

    for (const list of nested) {
      unused.push(...list);
    }
  }

  return unused;
}

async function listUnusedGeneratedIconFiles(options: {
  dir: string;
  header: string;
  keepPaths: Set<string>;
}): Promise<string[]> {
  const files = await listUnusedGeneratedIconFilesWithSize(options);

  return files.map(item => item.path);
}

async function removeEmptyDirsAsync({ dir, stopAt }: { dir: string; stopAt: string }): Promise<void> {
  const absDir = resolve(dir);
  const absStop = resolve(stopAt);

  if (absDir === absStop) return;

  let entries;

  try {
    entries = await readdir(absDir);
  } catch (error) {
    if (isEnoent(error)) return;

    throw error;
  }

  if (entries.length > 0) return;

  try {
    await rmdir(absDir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;

    if (code === 'ENOENT' || code === 'ENOTEMPTY') return;

    throw error;
  }

  await removeEmptyDirsAsync({ dir: dirname(absDir), stopAt: absStop });
}

async function renderIconFromData({
  ref,
  data,
  source,
  resolved,
}: {
  ref: IconRef;
  data: IconifyIcon;
  source: IconSource;
  resolved: ResolvedIconifyGenOptions;
}): Promise<string> {
  const heightEm = `${Number(resolved.scale.toFixed(6))}em`;
  const svg = iconToSVG(data, resolved.sizeMode === 'aspect' ? { height: heightEm } : { width: heightEm, height: heightEm });
  const body = resolved.transformSvg
    ? await resolved.transformSvg(svg.body, { set: ref.set, name: ref.name, source })
    : svg.body;

  if (typeof body !== 'string') {
    throw new Error(`transformSvg for "${ref.set}:${ref.name}" must return a string (received ${typeof body}).`);
  }

  return renderIconFile({
    ref,
    body,
    viewBox: svg.attributes.viewBox || '0 0 24 24',
    width: svg.attributes.width ?? heightEm,
    height: svg.attributes.height ?? heightEm,
    format: resolved.format,
    framework: resolved.framework,
    renderMode: resolved.renderMode,
    header: resolved.header,
    defaultProps: resolved.defaultProps,
    forwardRef: resolved.forwardRef,
  });
}

async function writeRenderedIconAsync({
  ref,
  data,
  source,
  filePath,
  resolved,
  ensuredDirs,
}: {
  ref: IconRef;
  data: IconifyIcon;
  source: IconSource;
  filePath: string;
  resolved: ResolvedIconifyGenOptions;
  ensuredDirs: Set<string>;
}): Promise<'written' | 'unchanged'> {
  const contents = await renderIconFromData({ ref, data, source, resolved });

  const existing = await readTextIfExists(filePath);
  const previous = existing === null ? '' : existing.includes('\r') ? existing.replace(/\r\n/g, '\n') : existing;

  if (previous === contents) {
    return 'unchanged';
  }

  if (!resolved.check) {
    const parent = dirname(filePath);

    if (!ensuredDirs.has(parent)) {
      await mkdir(parent, { recursive: true });
      ensuredDirs.add(parent);
    }

    await writeFile(filePath, contents, 'utf8');
  }

  return 'written';
}

async function generateTargetRefs({
  refs,
  resolved,
}: {
  refs: IconRef[];
  resolved: ResolvedIconifyGenOptions;
}): Promise<{ written: number; unchanged: number; fetched: number; keepPaths: Set<string> }> {
  const extension = getIconFileExtension({ framework: resolved.framework, format: resolved.format });
  const keepPaths = new Set<string>(resolved.barrel ? [resolved.barrel] : []);
  const setsNeedingLocalLookup = new Set<string>();

  for (const ref of refs) {
    keepPaths.add(resolve(join(resolved.outDir, ref.set, `${ref.name}${extension}`)));

    if (!resolved.customCollections[ref.set]) {
      setsNeedingLocalLookup.add(ref.set);
    }
  }

  const localCollections = await loadLocalCollectionsParallel({
    sets: setsNeedingLocalLookup,
    cwd: resolved.cwd,
  });

  const ensuredDirs = new Set<string>();
  const customDirListingCache = new Map<string, Map<string, string> | null>();
  const pendingFetchBySet = new Map<string, Array<{ ref: IconRef; filePath: string }>>();

  let written = 0;
  let unchanged = 0;
  let fetched = 0;

  await mapWithConcurrency(refs, IO_CONCURRENCY, async ref => {
    const filePath = join(resolved.outDir, ref.set, `${ref.name}${extension}`);
    const customCollection = resolved.customCollections[ref.set];

    if (customCollection) {
      const data = await loadCustomSvgIcon({
        dir: customCollection.dir,
        currentColor: customCollection.currentColor,
        ref,
        cwd: resolved.cwd,
        dirListingCache: customDirListingCache,
      });
      const status = await writeRenderedIconAsync({ ref, data, source: 'custom', filePath, resolved, ensuredDirs });

      if (status === 'written') written += 1;
      else unchanged += 1;

      return;
    }

    const localCollection = localCollections.get(ref.set) ?? null;

    if (localCollection) {
      const data = getIconData(localCollection, ref.name);

      if (!data) {
        const candidates = Object.keys(localCollection.icons);

        if (localCollection.aliases) {
          for (const alias in localCollection.aliases) candidates.push(alias);
        }

        throw new Error(
          `Unknown icon "${ref.set}:${ref.name}" in "@iconify-json/${ref.set}"${formatImportedAtSuffix({ locations: ref.locations, cwd: resolved.cwd })}.${formatSuggestionsSuffix(suggestIconNames({ query: ref.name, candidates }))}`,
        );
      }

      const status = await writeRenderedIconAsync({ ref, data, source: 'local', filePath, resolved, ensuredDirs });

      if (status === 'written') written += 1;
      else unchanged += 1;

      return;
    }

    const existing = await readTextIfExists(filePath);

    if (existing !== null && existing.startsWith(resolved.header)) {
      unchanged += 1;
      return;
    }

    if (resolved.fetch) {
      const list = pendingFetchBySet.get(ref.set) ?? [];
      list.push({ ref, filePath });
      pendingFetchBySet.set(ref.set, list);
      return;
    }

    throw new Error(
      `Missing icon set "@iconify-json/${ref.set}"${formatImportedAtSuffix({ locations: ref.locations, cwd: resolved.cwd })}. Install it as a devDependency (e.g. npm i -D @iconify-json/${ref.set} or bun add -d @iconify-json/${ref.set}), or enable fetch (--fetch) to download from the Iconify API.`,
    );
  });

  for (const [set, items] of [...pendingFetchBySet.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    items.sort((a, b) => a.ref.name.localeCompare(b.ref.name));

    const setLocations: IconLocation[] = [];

    for (const item of items) {
      if (item.ref.locations) setLocations.push(...item.ref.locations);
    }

    if (setLocations.length > 1) setLocations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

    const collection = await fetchCollectionIcons({
      set,
      names: items.map(item => item.ref.name),
      locations: setLocations,
      cwd: resolved.cwd,
    });

    await mapWithConcurrency(items, IO_CONCURRENCY, async ({ ref, filePath }) => {
      const data = getIconData(collection, ref.name);

      if (!data) {
        throw new Error(
          `Unknown icon "${ref.set}:${ref.name}" in Iconify set "${ref.set}"${formatImportedAtSuffix({ locations: ref.locations, cwd: resolved.cwd })}.`,
        );
      }

      const status = await writeRenderedIconAsync({ ref, data, source: 'fetch', filePath, resolved, ensuredDirs });

      if (status === 'written') {
        written += 1;
        fetched += 1;
      } else {
        unchanged += 1;
      }
    });
  }

  return { written, unchanged, fetched, keepPaths };
}

async function pruneFilePaths({
  filePaths,
  resolved,
}: {
  filePaths: string[];
  resolved: ResolvedIconifyGenOptions;
}): Promise<number> {
  if (filePaths.length === 0) return 0;

  if (resolved.check) return filePaths.length;

  const dirsToCheck = new Set<string>();

  await mapWithConcurrency(filePaths, IO_CONCURRENCY, async filePath => {
    try {
      await unlink(filePath);
      dirsToCheck.add(dirname(filePath));
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
  });

  for (const dir of dirsToCheck) {
    await removeEmptyDirsAsync({ dir, stopAt: resolved.outDir });
  }

  return filePaths.length;
}

async function syncDtsFileAsync({
  refs,
  resolved,
}: {
  refs: readonly IconRef[];
  resolved: ResolvedIconifyGenOptions;
}): Promise<{ dtsPath?: string; dtsWritten?: boolean }> {
  if (!resolved.dts) return {};

  const customRefs: IconRef[] = [];

  await Promise.all(
    Object.entries(resolved.customCollections).map(async ([set, { dir }]) => {
      let dirEntries;

      try {
        dirEntries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (isEnoent(error)) return;

        throw error;
      }

      for (const entry of dirEntries) {
        const ext = extname(entry.name);
        const name = basename(entry.name, ext).toLowerCase();

        if (entry.isFile() && ext.toLowerCase() === '.svg' && CUSTOM_ICON_NAME_RE.test(name)) {
          customRefs.push({ set, name });
        }
      }
    }),
  );

  const jsHeader =
    resolved.framework === 'vue' || resolved.framework === 'svelte' ? DEFAULT_HEADER : resolved.header;
  const contents = renderDtsFile({
    refs: customRefs.length > 0 ? [...refs, ...customRefs] : refs,
    prefix: resolved.prefix,
    header: jsHeader,
    framework: resolved.framework,
  });

  const existing = await readTextIfExists(resolved.dts);
  const previous = existing === null ? '' : existing.includes('\r') ? existing.replace(/\r\n/g, '\n') : existing;

  if (previous === contents) {
    return { dtsPath: resolved.dts, dtsWritten: false };
  }

  if (!resolved.check) {
    await mkdir(dirname(resolved.dts), { recursive: true });
    await writeFile(resolved.dts, contents, 'utf8');
  }

  return { dtsPath: resolved.dts, dtsWritten: true };
}

async function syncBarrelFile({
  refs,
  resolved,
}: {
  refs: readonly IconRef[];
  resolved: ResolvedIconifyGenOptions;
}): Promise<BarrelStatus | undefined> {
  if (!resolved.barrel) return undefined;

  const barrelPath = resolved.barrel;
  const existing = await readTextIfExists(barrelPath);

  const barrelHeader =
    resolved.framework === 'vue' || resolved.framework === 'svelte' ? DEFAULT_HEADER : resolved.header;

  if (refs.length === 0) {
    if (existing === null || !existing.startsWith(barrelHeader)) return 'unchanged';

    if (!resolved.check) {
      await unlink(barrelPath).catch(error => {
        if (!isEnoent(error)) throw error;
      });
      if (isInsideDir({ filePath: barrelPath, dirPath: resolved.outDir })) {
        await removeEmptyDirsAsync({ dir: dirname(barrelPath), stopAt: resolved.outDir });
      }
    }

    return 'removed';
  }

  const contents = renderBarrelFile({
    refs,
    outDir: resolved.outDir,
    barrelPath,
    format: resolved.format,
    header: barrelHeader,
    framework: resolved.framework,
  });

  if ((existing ? existing.replace(/\r\n/g, '\n') : '') === contents) return 'unchanged';

  if (!resolved.check) {
    await mkdir(dirname(barrelPath), { recursive: true });
    await writeFile(barrelPath, contents, 'utf8');
  }

  return 'written';
}

export async function inspectIcons(options: IconifyGenOptions = {}): Promise<InspectIconsResult> {
  const resolved = await resolveOptionsAsync(options);
  const { refs: scannedRefs, fileRefs } = await scanIconImportsWithIndexAsync({
    srcDirs: resolved.srcDirs,
    outDir: resolved.outDir,
    prefix: resolved.prefix,
    ignore: resolved.ignore,
    excludeFiles: resolved.barrel ? new Set([resolved.barrel]) : undefined,
  });

  const refs = resolved.include.length > 0 ? dedupeSortedRefs([scannedRefs, resolved.include]) : scannedRefs;
  const iconImporters = new Map<string, string[]>();

  for (const [filePath, foundRefs] of fileRefs) {
    const relFile = toRelativePosix({ cwd: resolved.cwd, targetPath: filePath });

    for (const ref of foundRefs) {
      const key = iconKey(ref);
      const list = iconImporters.get(key);

      if (list) {
        list.push(relFile);
      } else {
        iconImporters.set(key, [relFile]);
      }
    }
  }

  for (const list of iconImporters.values()) {
    list.sort((a, b) => a.localeCompare(b));
  }

  const extension = getIconFileExtension({ framework: resolved.framework, format: resolved.format });
  const keepPaths = new Set<string>(resolved.barrel ? [resolved.barrel] : []);
  const setsNeedingLocalLookup = new Set<string>();

  for (const ref of refs) {
    keepPaths.add(resolve(join(resolved.outDir, ref.set, `${ref.name}${extension}`)));

    if (!resolved.customCollections[ref.set]) {
      setsNeedingLocalLookup.add(ref.set);
    }
  }

  const [localCollections, unusedRaw] = await Promise.all([
    loadLocalCollectionsParallel({
      sets: setsNeedingLocalLookup,
      cwd: resolved.cwd,
    }),
    listUnusedGeneratedIconFilesWithSize({
      dir: resolved.outDir,
      header: resolved.header,
      keepPaths,
    }),
  ]);

  const customDirListingCache = new Map<string, Map<string, string> | null>();
  const indexedRefs = refs.map((ref, index) => ({ ref, index }));
  const icons = new Array<InspectedIcon>(refs.length);

  await mapWithConcurrency(indexedRefs, IO_CONCURRENCY, async ({ ref, index }) => {
    const filePath = join(resolved.outDir, ref.set, `${ref.name}${extension}`);
    const relFile = toRelativePosix({ cwd: resolved.cwd, targetPath: filePath });
    const customCollection = resolved.customCollections[ref.set];
    const localCollection = customCollection ? null : (localCollections.get(ref.set) ?? null);
    const source: IconSourceType = customCollection ? 'custom' : localCollection ? 'local' : 'remote';

    const buf = await readBufferIfExists(filePath);
    const bytes = buf ? buf.byteLength : 0;
    let status: IconDiskStatus;

    if (buf === null) {
      status = 'missing';
    } else {
      const existingText = buf.toString('utf8');
      const normalizedExisting = existingText.includes('\r')
        ? existingText.replace(/\r\n/g, '\n')
        : existingText;

      if (source === 'custom' && customCollection) {
        try {
          const data = await loadCustomSvgIcon({
            dir: customCollection.dir,
            currentColor: customCollection.currentColor,
            ref,
            cwd: resolved.cwd,
            dirListingCache: customDirListingCache,
          });
          const expected = await renderIconFromData({ ref, data, source: 'custom', resolved });
          status = normalizedExisting === expected ? 'synced' : 'out-of-date';
        } catch {
          status = 'out-of-date';
        }
      } else if (source === 'local' && localCollection) {
        const data = getIconData(localCollection, ref.name);

        if (!data) {
          status = 'out-of-date';
        } else {
          const expected = await renderIconFromData({ ref, data, source: 'local', resolved });
          status = normalizedExisting === expected ? 'synced' : 'out-of-date';
        }
      } else {
        status = normalizedExisting.startsWith(resolved.header) ? 'synced' : 'out-of-date';
      }
    }

    icons[index] = {
      set: ref.set,
      name: ref.name,
      id: `${ref.set}:${ref.name}`,
      source,
      status,
      file: relFile,
      bytes,
      importedBy: iconImporters.get(iconKey(ref)) ?? [],
    };
  });

  const unused: UnusedIconFile[] = [];
  let unusedBytes = 0;

  for (const item of unusedRaw) {
    unusedBytes += item.bytes;
    unused.push({ file: toRelativePosix({ cwd: resolved.cwd, targetPath: item.path }), bytes: item.bytes });
  }

  unused.sort((a, b) => a.file.localeCompare(b.file));

  const setStatsMap = new Map<string, IconSetStats>();
  const nonEmptyIcons: InspectedIcon[] = [];
  let totalBytes = 0;
  let totalSynced = 0;
  let totalMissing = 0;
  let totalOutOfDate = 0;

  for (const icon of icons) {
    totalBytes += icon.bytes;
    if (icon.bytes > 0) nonEmptyIcons.push(icon);

    if (icon.status === 'synced') totalSynced += 1;
    else if (icon.status === 'missing') totalMissing += 1;
    else totalOutOfDate += 1;

    let setStats = setStatsMap.get(icon.set);

    if (!setStats) {
      setStats = {
        set: icon.set,
        source: icon.source,
        count: 0,
        bytes: 0,
        synced: 0,
        missing: 0,
        outOfDate: 0,
      };
      setStatsMap.set(icon.set, setStats);
    }

    setStats.count += 1;
    setStats.bytes += icon.bytes;

    if (icon.status === 'synced') setStats.synced += 1;
    else if (icon.status === 'missing') setStats.missing += 1;
    else setStats.outOfDate += 1;
  }

  const sets = [...setStatsMap.values()].sort((a, b) => a.set.localeCompare(b.set));
  nonEmptyIcons.sort((a, b) => b.bytes - a.bytes || a.set.localeCompare(b.set) || a.name.localeCompare(b.name));
  const largest = nonEmptyIcons.slice(0, LARGEST_ICONS_LIMIT);

  const outOfSyncCount = totalMissing + totalOutOfDate + unused.length;

  return {
    outDir: toRelativePosix({ cwd: resolved.cwd, targetPath: resolved.outDir }),
    prefix: resolved.prefix,
    format: resolved.format,
    icons,
    sets,
    unused,
    largest,
    totals: {
      icons: icons.length,
      sets: sets.length,
      bytes: totalBytes,
      synced: totalSynced,
      missing: totalMissing,
      outOfDate: totalOutOfDate,
      unused: unused.length,
      unusedBytes,
      outOfSync: outOfSyncCount,
    },
    outOfSync: outOfSyncCount > 0,
  };
}

export async function generateIcons(options: IconifyGenOptions = {}): Promise<GenerateIconsResult> {
  const resolved = await resolveOptionsAsync(options);
  const { refs: scannedRefs } = await scanIconImportsWithIndexAsync({
    srcDirs: resolved.srcDirs,
    outDir: resolved.outDir,
    prefix: resolved.prefix,
    ignore: resolved.ignore,
    excludeFiles: resolved.barrel ? new Set([resolved.barrel]) : undefined,
  });

  const refs = resolved.include.length > 0 ? dedupeSortedRefs([scannedRefs, resolved.include]) : scannedRefs;
  const { written, unchanged, fetched, keepPaths } = await generateTargetRefs({ refs, resolved });

  if (resolved.dts) {
    keepPaths.add(resolve(resolved.dts));
  }

  const unusedFiles = await listUnusedGeneratedIconFiles({
    dir: resolved.outDir,
    header: resolved.header,
    keepPaths,
  });
  const pruned = await pruneFilePaths({ filePaths: unusedFiles, resolved });
  const barrel = await syncBarrelFile({ refs, resolved });
  const dtsResult = await syncDtsFileAsync({ refs, resolved });

  return {
    written,
    unchanged,
    pruned,
    fetched,
    total: refs.length,
    outOfDate: written + pruned > 0 || (barrel !== undefined && barrel !== 'unchanged') || Boolean(dtsResult.dtsWritten),
    icons: refs,
    ...(barrel !== undefined ? { barrel } : {}),
    ...dtsResult,
  };
}

function isInsideDir({ filePath, dirPath }: { filePath: string; dirPath: string }): boolean {
  return filePath === dirPath || filePath.startsWith(`${dirPath}${sep}`);
}

function hasIgnoredSegment({
  filePath,
  baseDir,
  ignore,
}: {
  filePath: string;
  baseDir: string;
  ignore: Set<string>;
}): boolean {
  const rel = relative(baseDir, filePath);

  if (!rel || rel.startsWith('..')) return false;

  for (const segment of rel.split(sep)) {
    if (ignore.has(segment)) return true;
  }

  return false;
}

export type IncrementalIconSyncer = {
  fullSync: () => Promise<GenerateIconsResult>;
  syncPaths: (changedPaths: string[]) => Promise<GenerateIconsResult>;
  getResolvedOptions: () => ResolvedIconifyGenOptions;
};

export function createIncrementalSyncer(options: IconifyGenOptions = {}): IncrementalIconSyncer {
  let resolved = resolveOptions({ ...options, check: false });
  let pattern = buildImportPattern(resolved.prefix);
  let prefixBuf = Buffer.from(resolved.prefix, 'utf8');
  let initialized = false;

  const fileToIcons = new Map<string, Set<string>>();
  const iconToFiles = new Map<string, Map<string, IconLocation[]>>();

  const buildIconRef = (key: string): IconRef => {
    const base = parseIconKey(key);
    const locations: IconLocation[] = [];

    for (const locs of iconToFiles.get(key)?.values() ?? []) locations.push(...locs);

    if (locations.length > 1) locations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

    return locations.length > 0 ? { ...base, locations } : base;
  };

  const getSortedIcons = (): IconRef[] => {
    const refs: IconRef[] = [];

    for (const key of iconToFiles.keys()) refs.push(buildIconRef(key));

    return refs.sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));
  };

  const INCLUDE_SENTINEL = '<include>';
  const noopResult = (): GenerateIconsResult => ({
    written: 0,
    unchanged: iconToFiles.size,
    pruned: 0,
    fetched: 0,
    total: iconToFiles.size,
    outOfDate: false,
    icons: getSortedIcons(),
    ...(resolved.barrel ? { barrel: 'unchanged' as const } : {}),
    ...(resolved.dts ? { dtsPath: resolved.dts, dtsWritten: false } : {}),
  });

  const fullSync = async (): Promise<GenerateIconsResult> => {
    resolved = await resolveOptionsAsync({ ...options, check: false });
    pattern = buildImportPattern(resolved.prefix);
    prefixBuf = Buffer.from(resolved.prefix, 'utf8');

    const { refs: scannedRefs, fileRefs } = await scanIconImportsWithIndexAsync({
      srcDirs: resolved.srcDirs,
      outDir: resolved.outDir,
      prefix: resolved.prefix,
      ignore: resolved.ignore,
      excludeFiles: resolved.barrel ? new Set([resolved.barrel]) : undefined,
    });

    const refs = resolved.include.length > 0 ? dedupeSortedRefs([scannedRefs, resolved.include]) : scannedRefs;
    const { written, unchanged, fetched, keepPaths } = await generateTargetRefs({ refs, resolved });

    if (resolved.dts) {
      keepPaths.add(resolve(resolved.dts));
    }

    const unusedFiles = await listUnusedGeneratedIconFiles({
      dir: resolved.outDir,
      header: resolved.header,
      keepPaths,
    });
    const pruned = await pruneFilePaths({ filePaths: unusedFiles, resolved });
    const barrel = await syncBarrelFile({ refs, resolved });
    const dtsResult = await syncDtsFileAsync({ refs, resolved });

    fileToIcons.clear();
    iconToFiles.clear();

    for (const ref of resolved.include) {
      const key = iconKey(ref);
      const byFile = iconToFiles.get(key) ?? new Map<string, IconLocation[]>();
      byFile.set(INCLUDE_SENTINEL, []);
      iconToFiles.set(key, byFile);
    }

    for (const [filePath, foundRefs] of fileRefs) {
      const absFile = resolve(filePath);
      const keys = new Set<string>();

      for (const ref of foundRefs) {
        const key = iconKey(ref);
        keys.add(key);
        const byFile = iconToFiles.get(key) ?? new Map<string, IconLocation[]>();
        byFile.set(absFile, ref.locations ? [...ref.locations] : []);
        iconToFiles.set(key, byFile);
      }

      if (keys.size > 0) fileToIcons.set(absFile, keys);
    }

    initialized = true;

    return {
      written,
      unchanged,
      pruned,
      fetched,
      total: refs.length,
      outOfDate: written + pruned > 0 || (barrel !== undefined && barrel !== 'unchanged') || Boolean(dtsResult.dtsWritten),
      icons: refs,
      ...(barrel !== undefined ? { barrel } : {}),
      ...dtsResult,
    };
  };

  const syncPaths = async (changedPaths: string[]): Promise<GenerateIconsResult> => {
    if (!initialized || changedPaths.length === 0) {
      return fullSync();
    }

    const sourceFilesToScan = new Set<string>();
    const customIconsToRefresh = new Set<string>();
    let customSvgChanged = false;

    for (const rawPath of changedPaths) {
      const absPath = resolve(rawPath);

      if (isConfigFilePath({ filePath: absPath, cwd: resolved.cwd })) {
        return fullSync();
      }

      if (isInsideDir({ filePath: absPath, dirPath: resolved.outDir }) || absPath === resolved.barrel || absPath === resolved.dts) continue;

      // If a directory containing tracked icon-importing files was deleted or renamed, run a full sync.
      const dirPrefix = `${absPath}${sep}`;

      for (const trackedFile of fileToIcons.keys()) {
        if (trackedFile.startsWith(dirPrefix)) {
          return fullSync();
        }
      }

      let matchedCustom = false;

      for (const [set, customCollection] of Object.entries(resolved.customCollections)) {
        if (!isInsideDir({ filePath: absPath, dirPath: customCollection.dir })) continue;

        if (extname(absPath).toLowerCase() === '.svg') {
          customSvgChanged = true;
          const name = basename(absPath, extname(absPath)).toLowerCase();
          const key = `${set}/${name}`;

          if ((iconToFiles.get(key)?.size ?? 0) > 0) {
            customIconsToRefresh.add(key);
          }
        }

        matchedCustom = true;
        break;
      }

      if (matchedCustom) continue;

      if (!hasSourceExtension(absPath)) continue;

      const matchingSrcDir = resolved.srcDirs.find(srcDir => isInsideDir({ filePath: absPath, dirPath: srcDir }));

      if (!matchingSrcDir) continue;

      if (hasIgnoredSegment({ filePath: absPath, baseDir: matchingSrcDir, ignore: resolved.ignore })) continue;

      sourceFilesToScan.add(absPath);
    }

    if (sourceFilesToScan.size === 0 && customIconsToRefresh.size === 0 && !(customSvgChanged && resolved.dts)) {
      return noopResult();
    }

    try {
      const addedKeys = new Set<string>();
      const removedKeys = new Set<string>();

      for (const filePath of sourceFilesToScan) {
        let newRefs: IconRef[];

        try {
          newRefs = await scanFileForIcons({
            filePath,
            prefix: resolved.prefix,
            prefixBuf,
            pattern,
          });
        } catch (error) {
          if (isEnoent(error)) {
            newRefs = [];
          } else {
            return fullSync();
          }
        }

        const prevKeys = fileToIcons.get(filePath);
        const nextKeys = new Set<string>();

        for (const ref of newRefs) {
          const key = iconKey(ref);
          nextKeys.add(key);
          const byFile = iconToFiles.get(key) ?? new Map<string, IconLocation[]>();

          if (byFile.size === 0) {
            addedKeys.add(key);
            removedKeys.delete(key);
          }

          byFile.set(filePath, ref.locations ? [...ref.locations] : []);
          iconToFiles.set(key, byFile);
        }

        if (prevKeys) {
          for (const key of prevKeys) {
            if (nextKeys.has(key)) continue;

            const byFile = iconToFiles.get(key);
            byFile?.delete(filePath);

            if (!byFile?.size) {
              iconToFiles.delete(key);
              removedKeys.add(key);
              addedKeys.delete(key);
            }
          }
        }

        if (nextKeys.size === 0) fileToIcons.delete(filePath);
        else fileToIcons.set(filePath, nextKeys);
      }

      const toGenerateKeys = new Set<string>(addedKeys);

      for (const key of customIconsToRefresh) {
        if ((iconToFiles.get(key)?.size ?? 0) > 0) {
          toGenerateKeys.add(key);
        }
      }

      if (toGenerateKeys.size === 0 && removedKeys.size === 0 && !(customSvgChanged && resolved.dts)) {
        return noopResult();
      }

      let written = 0;
      let fetched = 0;

      if (toGenerateKeys.size > 0) {
        const targetRefs: IconRef[] = [];

        for (const key of toGenerateKeys) targetRefs.push(buildIconRef(key));

        const generated = await generateTargetRefs({ refs: targetRefs, resolved });
        written = generated.written;
        fetched = generated.fetched;
      }

      let pruned = 0;

      if (removedKeys.size > 0) {
        const extension = getIconFileExtension({ framework: resolved.framework, format: resolved.format });
        const filesToPrune: string[] = [];

        await mapWithConcurrency([...removedKeys], IO_CONCURRENCY, async key => {
          const ref = parseIconKey(key);
          const filePath = join(resolved.outDir, ref.set, `${ref.name}${extension}`);
          const contents = await readTextIfExists(filePath);

          if (contents !== null && hasGeneratedHeader({ contents, header: resolved.header })) {
            filesToPrune.push(filePath);
          }
        });

        pruned = await pruneFilePaths({ filePaths: filesToPrune, resolved });
      }

      const sortedIcons = getSortedIcons();
      const barrel =
        addedKeys.size > 0 || removedKeys.size > 0
          ? await syncBarrelFile({ refs: sortedIcons, resolved })
          : resolved.barrel
            ? ('unchanged' as const)
            : undefined;
      const dtsResult = await syncDtsFileAsync({ refs: sortedIcons, resolved });
      const total = iconToFiles.size;

      return {
        written,
        unchanged: Math.max(0, total - written),
        pruned,
        fetched,
        total,
        outOfDate:
          written + pruned > 0 || (barrel !== undefined && barrel !== 'unchanged') || Boolean(dtsResult.dtsWritten),
        icons: sortedIcons,
        ...(barrel !== undefined ? { barrel } : {}),
        ...dtsResult,
      };
    } catch (error) {
      // Force full reconciliation on the next run so in-memory index can never drift after an error.
      initialized = false;
      throw error;
    }
  };

  return {
    fullSync,
    syncPaths,
    getResolvedOptions: () => resolved,
  };
}

function collectWatchDirs(resolved: ResolvedIconifyGenOptions): string[] {
  const uniqueSet = new Set<string>();

  for (const dir of resolved.srcDirs) uniqueSet.add(resolve(dir));
  for (const collection of Object.values(resolved.customCollections)) uniqueSet.add(resolve(collection.dir));

  const unique = [...uniqueSet];

  // Avoid adding a subdirectory if one of its parent directories is already watched recursively.
  return unique.filter(dir => !unique.some(other => other !== dir && dir.startsWith(`${other}${sep}`)));
}

export function watchIcons(options: WatchIconsOptions = {}): WatchIconsHandle {
  const { debounceMs = 100, onSync, onError, ...genOptions } = options;
  const syncer = createIncrementalSyncer(genOptions);
  const { cwd } = syncer.getResolvedOptions();
  const dirWatchers = new Map<string, ReturnType<typeof watch>>();
  const pendingPaths = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isRunning = false;
  let needsFullSync = true;
  let closed = false;

  const triggerDebounced = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void runSync(), debounceMs);
  };

  const schedule = (changedPath: string) => {
    const current = syncer.getResolvedOptions();
    const absChanged = resolve(changedPath);
    if (
      !isConfigFilePath({ filePath: absChanged, cwd: current.cwd }) &&
      (isInsideDir({ filePath: absChanged, dirPath: current.outDir }) ||
        absChanged === current.barrel ||
        absChanged === current.dts)
    ) {
      return;
    }

    pendingPaths.add(absChanged);
    triggerDebounced();
  };

  const reconcileWatchers = () => {
    if (closed) return;

    const desiredDirs = new Set<string>();

    for (const dir of collectWatchDirs(syncer.getResolvedOptions())) {
      if (!existsSync(dir)) continue;
      desiredDirs.add(dir);
      if (dirWatchers.has(dir)) continue;

      dirWatchers.set(
        dir,
        watch(dir, { recursive: true }, (_event, fileName) => {
          if (!fileName) {
            needsFullSync = true;
            triggerDebounced();
            return;
          }
          schedule(join(dir, String(fileName)));
        }),
      );
    }

    for (const [dir, watcher] of dirWatchers) {
      if (!desiredDirs.has(dir)) {
        watcher.close();
        dirWatchers.delete(dir);
      }
    }
  };

  const runSync = async () => {
    if (closed || isRunning) return;
    isRunning = true;

    try {
      while (!closed && (needsFullSync || pendingPaths.size > 0)) {
        const result = needsFullSync
          ? ((needsFullSync = false), pendingPaths.clear(), await syncer.fullSync())
          : await syncer.syncPaths(Array.from(pendingPaths, p => (pendingPaths.delete(p), p)));

        if (!closed) {
          reconcileWatchers();
          onSync?.(result);
        }
      }
    } catch (error) {
      if (!closed) onError?.(error);
    } finally {
      isRunning = false;
      if (!closed && (needsFullSync || pendingPaths.size > 0)) void runSync();
    }
  };

  reconcileWatchers();

  const rootWatcher = existsSync(cwd)
    ? watch(cwd, { recursive: false }, (_event, fileName) => {
        const target = fileName ? join(cwd, String(fileName)) : '';
        if (target && isConfigFilePath({ filePath: target, cwd })) schedule(target);
      })
    : undefined;

  void runSync();

  return {
    close: () => {
      closed = true;
      clearTimeout(timer);
      rootWatcher?.close();
      for (const watcher of dirWatchers.values()) watcher.close();
      dirWatchers.clear();
    },
  };
}

export function formatSummary(result: GenerateIconsResult): string {
  const fetchedSuffix = result.fetched > 0 ? ` (${result.fetched} fetched)` : '';
  const barrelSuffix =
    result.barrel === 'written' ? ', barrel updated' : result.barrel === 'removed' ? ', barrel removed' : '';
  const dtsSuffix = result.dtsWritten ? ', d.ts updated' : '';

  return `Icons: ${result.written} written${fetchedSuffix}, ${result.unchanged} unchanged, ${result.pruned} pruned (${result.total} used)${barrelSuffix}${dtsSuffix}.`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;

  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatStatusCounts({
  synced,
  missing,
  outOfDate,
  unused = 0,
}: {
  synced: number;
  missing: number;
  outOfDate: number;
  unused?: number;
}): string {
  if (missing === 0 && outOfDate === 0 && unused === 0) {
    return synced > 0 ? 'all synced' : 'none';
  }

  const parts: string[] = [];

  if (synced > 0) parts.push(`${synced} synced`);
  if (missing > 0) parts.push(`${missing} missing`);
  if (outOfDate > 0) parts.push(`${outOfDate} out-of-date`);
  if (unused > 0) parts.push(`${unused} unused`);

  return parts.join(', ');
}

export function formatInspectList(
  result: InspectIconsResult,
  options: { showFiles?: boolean } = {},
): string {
  const { showFiles = false } = options;
  const lines: string[] = [];

  if (result.icons.length === 0) {
    lines.push('No icon imports found.');
  } else {
    const nameWidth = Math.max(...result.icons.map(icon => icon.name.length));
    const statusWidth = Math.max(...result.icons.map(icon => icon.status.length));
    const fileCountLabels = result.icons.map(icon => pluralize(icon.importedBy.length, 'file'));
    const fileCountWidth = Math.max(...fileCountLabels.map(label => label.length));
    const sizeLabels = result.icons.map(icon => (icon.status === 'missing' ? '-' : formatBytes(icon.bytes)));
    const sizeWidth = Math.max(...sizeLabels.map(label => label.length));

    const iconsBySet = new Map<string, InspectedIcon[]>();

    for (const icon of result.icons) {
      const group = iconsBySet.get(icon.set);

      if (group) {
        group.push(icon);
      } else {
        iconsBySet.set(icon.set, [icon]);
      }
    }

    for (let s = 0; s < result.sets.length; s += 1) {
      const setStats = result.sets[s]!;
      const group = iconsBySet.get(setStats.set) ?? [];

      if (s > 0) lines.push('');

      lines.push(
        `${setStats.set} (${setStats.source} · ${pluralize(setStats.count, 'icon')} · ${formatBytes(setStats.bytes)})`,
      );

      for (const icon of group) {
        const countLabel = pluralize(icon.importedBy.length, 'file');
        const sizeLabel = icon.status === 'missing' ? '-' : formatBytes(icon.bytes);

        lines.push(
          `  ${icon.name.padEnd(nameWidth)}  ${icon.status.padEnd(statusWidth)}  ${countLabel.padEnd(fileCountWidth)}  ${sizeLabel.padStart(sizeWidth)}`,
        );

        if (showFiles) {
          for (const file of icon.importedBy) {
            lines.push(`    ${file}`);
          }
        }
      }
    }
  }

  if (result.unused.length > 0) {
    lines.push('');
    lines.push(`Unused generated files (${result.unused.length} · ${formatBytes(result.totals.unusedBytes)}):`);

    for (const item of result.unused) {
      lines.push(`  ${item.file} (${formatBytes(item.bytes)})`);
    }
  }

  if (result.icons.length > 0 || result.unused.length > 0) {
    lines.push('');
    const statusText = formatStatusCounts({
      synced: result.totals.synced,
      missing: result.totals.missing,
      outOfDate: result.totals.outOfDate,
      unused: result.totals.unused,
    });
    const outOfSyncSuffix = result.totals.outOfSync > 0 ? ` (${result.totals.outOfSync} out of sync)` : '';

    lines.push(
      `Total: ${pluralize(result.totals.icons, 'icon')} across ${pluralize(result.totals.sets, 'set')} (${formatBytes(result.totals.bytes)}) · ${statusText}${outOfSyncSuffix}`,
    );
  }

  return lines.join('\n');
}

export function formatInspectStats(result: InspectIconsResult): string {
  const lines: string[] = [];

  if (result.icons.length === 0 && result.unused.length === 0) {
    return 'No icon imports found.';
  }

  const footprint =
    result.totals.bytes >= 1024
      ? `${formatBytes(result.totals.bytes)} (${result.totals.bytes.toLocaleString('en-US')} B)`
      : formatBytes(result.totals.bytes);
  const statusText = formatStatusCounts({
    synced: result.totals.synced,
    missing: result.totals.missing,
    outOfDate: result.totals.outOfDate,
    unused: result.totals.unused,
  });
  const outOfSyncSuffix = result.totals.outOfSync > 0 ? ` (${result.totals.outOfSync} out of sync)` : '';

  lines.push('iconify-gen stats');
  lines.push('');
  lines.push(`  Icons:      ${result.totals.icons} (${pluralize(result.totals.sets, 'set')})`);
  lines.push(`  Footprint:  ${footprint}`);
  lines.push(`  Status:     ${statusText}${outOfSyncSuffix}`);

  if (result.sets.length > 0) {
    lines.push('');
    lines.push('By icon set:');

    const setWidth = Math.max('Set'.length, ...result.sets.map(item => item.set.length));
    const sourceWidth = Math.max('Source'.length, ...result.sets.map(item => item.source.length));
    const countWidth = Math.max('Icons'.length, ...result.sets.map(item => String(item.count).length));
    const sizeWidth = Math.max('Size'.length, ...result.sets.map(item => formatBytes(item.bytes).length));

    lines.push(
      `  ${'Set'.padEnd(setWidth)}  ${'Source'.padEnd(sourceWidth)}  ${'Icons'.padStart(countWidth)}  ${'Size'.padStart(sizeWidth)}  Status`,
    );

    for (const setStats of result.sets) {
      const setStatus = formatStatusCounts({
        synced: setStats.synced,
        missing: setStats.missing,
        outOfDate: setStats.outOfDate,
      });

      lines.push(
        `  ${setStats.set.padEnd(setWidth)}  ${setStats.source.padEnd(sourceWidth)}  ${String(setStats.count).padStart(countWidth)}  ${formatBytes(setStats.bytes).padStart(sizeWidth)}  ${setStatus}`,
      );
    }
  }

  if (result.largest.length > 0) {
    lines.push('');
    lines.push('Largest icons:');

    const idWidth = Math.max(...result.largest.map(icon => icon.id.length));
    const sizeWidth = Math.max(...result.largest.map(icon => formatBytes(icon.bytes).length));

    for (let i = 0; i < result.largest.length; i += 1) {
      const icon = result.largest[i]!;
      lines.push(
        `  ${i + 1}. ${icon.id.padEnd(idWidth)}  ${formatBytes(icon.bytes).padStart(sizeWidth)}  (${pluralize(icon.importedBy.length, 'file')})`,
      );
    }
  }

  if (result.unused.length > 0) {
    lines.push('');
    lines.push(`Unused generated files (${result.unused.length} · ${formatBytes(result.totals.unusedBytes)}):`);

    for (const item of result.unused) {
      lines.push(`  ${item.file} (${formatBytes(item.bytes)})`);
    }
  }

  return lines.join('\n');
}

export { iconKey };
