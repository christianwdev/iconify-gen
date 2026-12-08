import { existsSync, readFileSync, watch } from 'node:fs';
import { mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { getIconData } from '@iconify/utils/lib/icon-set/get-icon';
import { iconToSVG } from '@iconify/utils/lib/svg/build';
import type { IconifyIcon, IconifyJSON } from '@iconify/types';
import {
  DEFAULT_HEADER,
  DEFAULT_HTML_HEADER,
  getDefaultHeader,
  getIconFileExtension,
  isIconFramework,
  renderIconFile,
} from './render.js';
import {
  buildImportPattern,
  hasSourceExtension,
  scanFileForIcons,
  scanIconImportsWithIndexAsync,
} from './scan.js';
import type {
  GenerateIconsResult,
  IconFormat,
  IconFramework,
  IconifyGenOptions,
  IconRef,
  RenderMode,
  ResolvedIconifyGenOptions,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';

export { DEFAULT_HEADER, DEFAULT_HTML_HEADER };
const GENERATED_ICON_EXTENSIONS = new Set(['.tsx', '.jsx', '.vue', '.svelte']);
const DEFAULT_IGNORE = ['node_modules', '.git', '.next', 'dist', 'build', '.turbo', '.nuxt', '.svelte-kit'];
const CONFIG_FILE_NAME = 'iconify-gen.config.json';
const ICONIFY_API_BASE_URL = 'https://api.iconify.design';
const MAX_FETCH_QUERY_LENGTH = 400;
const IO_CONCURRENCY = 64;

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

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

function hasGeneratedIconExtension(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');

  if (dot === -1) return false;

  return GENERATED_ICON_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

function hasGeneratedHeader(contents: string, header: string): boolean {
  if (contents.startsWith(header)) return true;

  if (header === DEFAULT_HEADER && contents.startsWith(DEFAULT_HTML_HEADER)) return true;
  if (header === DEFAULT_HTML_HEADER && contents.startsWith(DEFAULT_HEADER)) return true;

  return false;
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if (isEnoent(error)) return null;

    throw error;
  }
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
    const customCollections: Record<string, string> = {};

    for (const [key, value] of Object.entries(raw.customCollections)) {
      if (typeof value === 'string') {
        customCollections[key] = value;
      }
    }

    parsed.customCollections = customCollections;
  }

  if (Array.isArray(raw.ignore) && raw.ignore.every(item => typeof item === 'string')) {
    parsed.ignore = raw.ignore;
  }

  if (typeof raw.header === 'string') parsed.header = raw.header;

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

export function resolveOptions(options: IconifyGenOptions = {}): ResolvedIconifyGenOptions {
  const cwd = resolve(options.cwd ?? process.cwd());
  const fileConfig = loadConfig(cwd);
  const merged: IconifyGenOptions = { ...fileConfig, ...options };

  const rawSrc = merged.src ?? 'src';
  const srcList = Array.isArray(rawSrc) ? rawSrc : [rawSrc];
  const srcDirs = srcList.map(dir => resolve(cwd, dir));
  const outDir = resolve(cwd, merged.outDir ?? 'src/icons');
  const prefix = merged.prefix ?? '~icons';
  const format: IconFormat = merged.format ?? 'tsx';
  const framework: IconFramework = merged.framework ?? 'react';
  const renderMode: RenderMode = merged.renderMode ?? 'jsx';
  const check = merged.check ?? false;
  const fetch = merged.fetch ?? false;
  const ignore = new Set([...DEFAULT_IGNORE, ...(merged.ignore ?? [])]);
  const header = merged.header ?? getDefaultHeader(framework);

  const rawCustomCollections = {
    ...fileConfig.customCollections,
    ...options.customCollections,
  };
  const customCollections: Record<string, string> = {};

  for (const [key, dir] of Object.entries(rawCustomCollections)) {
    const normalizedSet = key.trim().toLowerCase();

    if (normalizedSet && dir) {
      customCollections[normalizedSet] = resolve(cwd, dir);
    }
  }

  return {
    cwd,
    srcDirs,
    outDir,
    prefix,
    format,
    framework,
    renderMode,
    check,
    fetch,
    customCollections,
    ignore,
    header,
  };
}

function resolveLocalCollectionPath(set: string, resolvers: NodeRequire[]): string | null {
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
    const resolvedPath = resolveLocalCollectionPath(set, resolvers);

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
  ref,
  dirListingCache,
}: {
  dir: string;
  ref: IconRef;
  dirListingCache: Map<string, Map<string, string> | null>;
}): Promise<IconifyIcon> {
  const expectedPath = join(dir, `${ref.name}.svg`);
  const svgPath = await resolveCustomSvgPath(dir, ref.name, dirListingCache);

  if (!svgPath) {
    throw new Error(`Unknown custom icon "${ref.set}:${ref.name}" (expected "${expectedPath}").`);
  }

  const [{ parseSVGContent, convertParsedSVG }, rawText] = await Promise.all([
    loadSvgParseModule(),
    readFile(svgPath, 'utf8'),
  ]);
  const raw = rawText.replace(/^\uFEFF/, '');
  const parsed = parseSVGContent(raw);

  if (!parsed) {
    throw new Error(`Invalid SVG file "${svgPath}" for custom icon "${ref.set}:${ref.name}".`);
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
      `SVG file "${svgPath}" for custom icon "${ref.set}:${ref.name}" is missing a valid viewBox or width/height.`,
    );
  }

  return data;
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

async function fetchCollectionIcons({ set, names }: { set: string; names: string[] }): Promise<IconifyJSON> {
  if (typeof globalThis.fetch !== 'function') {
    throw new Error(
      'Global fetch() is not available in this runtime. Upgrade to Node >= 20 or install @iconify-json packages locally.',
    );
  }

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
      throw new Error(`Failed to fetch icon set "${set}" from Iconify API: ${detail}`);
    }

    if (!response.ok) {
      throw new Error(
        `Failed to fetch icon set "${set}" from Iconify API (${response.status} ${response.statusText || 'HTTP error'}).`,
      );
    }

    const payload: unknown = await response.json();

    if (!isObjectRecord(payload) || !isObjectRecord(payload.icons)) {
      throw new Error(`Invalid response from Iconify API for icon set "${set}".`);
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

async function listUnusedGeneratedIconFiles({
  dir,
  header,
  keepPaths,
}: {
  dir: string;
  header: string;
  keepPaths: Set<string>;
}): Promise<string[]> {
  let entries;

  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) return [];

    throw error;
  }

  const subdirs: Promise<string[]>[] = [];
  const candidateFiles: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      subdirs.push(listUnusedGeneratedIconFiles({ dir: fullPath, header, keepPaths }));
      continue;
    }

    if (!hasGeneratedIconExtension(entry.name)) continue;

    // Skip reading files that are actively kept — zero wasted syscalls on unchanged icons.
    if (keepPaths.has(resolve(fullPath))) continue;

    candidateFiles.push(fullPath);
  }

  const unused: string[] = [];

  await mapWithConcurrency(candidateFiles, IO_CONCURRENCY, async filePath => {
    const contents = await readTextIfExists(filePath);

    if (contents !== null && hasGeneratedHeader(contents, header)) {
      unused.push(filePath);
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

async function removeEmptyDirsAsync(dir: string, stopAt: string): Promise<void> {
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

  await removeEmptyDirsAsync(dirname(absDir), absStop);
}

async function writeRenderedIconAsync({
  ref,
  data,
  filePath,
  resolved,
  ensuredDirs,
}: {
  ref: IconRef;
  data: IconifyIcon;
  filePath: string;
  resolved: ResolvedIconifyGenOptions;
  ensuredDirs: Set<string>;
}): Promise<'written' | 'unchanged'> {
  const svg = iconToSVG(data);
  const viewBox = svg.attributes.viewBox || '0 0 24 24';

  const contents = renderIconFile({
    ref,
    body: svg.body,
    viewBox,
    format: resolved.format,
    framework: resolved.framework,
    renderMode: resolved.renderMode,
    header: resolved.header,
  });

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
  const extension = getIconFileExtension(resolved.framework, resolved.format);
  const keepPaths = new Set<string>();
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
    const customDir = resolved.customCollections[ref.set];

    if (customDir) {
      const data = await loadCustomSvgIcon({
        dir: customDir,
        ref,
        dirListingCache: customDirListingCache,
      });
      const status = await writeRenderedIconAsync({ ref, data, filePath, resolved, ensuredDirs });

      if (status === 'written') written += 1;
      else unchanged += 1;

      return;
    }

    const localCollection = localCollections.get(ref.set) ?? null;

    if (localCollection) {
      const data = getIconData(localCollection, ref.name);

      if (!data) {
        throw new Error(`Unknown icon "${ref.set}:${ref.name}" in "@iconify-json/${ref.set}".`);
      }

      const status = await writeRenderedIconAsync({ ref, data, filePath, resolved, ensuredDirs });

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
      `Missing icon set "@iconify-json/${ref.set}". Install it as a devDependency (e.g. npm i -D @iconify-json/${ref.set} or bun add -d @iconify-json/${ref.set}), or enable fetch (--fetch) to download from the Iconify API.`,
    );
  });

  for (const [set, items] of pendingFetchBySet) {
    items.sort((a, b) => a.ref.name.localeCompare(b.ref.name));

    const collection = await fetchCollectionIcons({
      set,
      names: items.map(item => item.ref.name),
    });

    await mapWithConcurrency(items, IO_CONCURRENCY, async ({ ref, filePath }) => {
      const data = getIconData(collection, ref.name);

      if (!data) {
        throw new Error(`Unknown icon "${ref.set}:${ref.name}" in Iconify set "${ref.set}".`);
      }

      const status = await writeRenderedIconAsync({ ref, data, filePath, resolved, ensuredDirs });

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
    await removeEmptyDirsAsync(dir, resolved.outDir);
  }

  return filePaths.length;
}

export async function generateIcons(options: IconifyGenOptions = {}): Promise<GenerateIconsResult> {
  const resolved = resolveOptions(options);
  const { refs } = await scanIconImportsWithIndexAsync({
    srcDirs: resolved.srcDirs,
    outDir: resolved.outDir,
    prefix: resolved.prefix,
    ignore: resolved.ignore,
  });

  const { written, unchanged, fetched, keepPaths } = await generateTargetRefs({ refs, resolved });
  const unusedFiles = await listUnusedGeneratedIconFiles({
    dir: resolved.outDir,
    header: resolved.header,
    keepPaths,
  });
  const pruned = await pruneFilePaths({ filePaths: unusedFiles, resolved });

  return {
    written,
    unchanged,
    pruned,
    fetched,
    total: refs.length,
    outOfDate: written + pruned > 0,
    icons: refs,
  };
}

function isInsideDir(filePath: string, dirPath: string): boolean {
  return filePath === dirPath || filePath.startsWith(`${dirPath}${sep}`);
}

function hasIgnoredSegment(filePath: string, baseDir: string, ignore: Set<string>): boolean {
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
  const iconRefCount = new Map<string, number>();

  const getSortedIcons = (): IconRef[] => {
    const refs = [...iconRefCount.keys()].map(parseIconKey);
    refs.sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));

    return refs;
  };

  const fullSync = async (): Promise<GenerateIconsResult> => {
    resolved = resolveOptions({ ...options, check: false });
    pattern = buildImportPattern(resolved.prefix);
    prefixBuf = Buffer.from(resolved.prefix, 'utf8');

    const { refs, fileRefs } = await scanIconImportsWithIndexAsync({
      srcDirs: resolved.srcDirs,
      outDir: resolved.outDir,
      prefix: resolved.prefix,
      ignore: resolved.ignore,
    });

    const { written, unchanged, fetched, keepPaths } = await generateTargetRefs({ refs, resolved });
    const unusedFiles = await listUnusedGeneratedIconFiles({
      dir: resolved.outDir,
      header: resolved.header,
      keepPaths,
    });
    const pruned = await pruneFilePaths({ filePaths: unusedFiles, resolved });

    fileToIcons.clear();
    iconRefCount.clear();

    for (const [filePath, foundRefs] of fileRefs) {
      const absFile = resolve(filePath);
      const keys = new Set<string>();

      for (const ref of foundRefs) {
        const key = iconKey(ref);
        keys.add(key);
        iconRefCount.set(key, (iconRefCount.get(key) ?? 0) + 1);
      }

      if (keys.size > 0) {
        fileToIcons.set(absFile, keys);
      }
    }

    initialized = true;

    return {
      written,
      unchanged,
      pruned,
      fetched,
      total: refs.length,
      outOfDate: written + pruned > 0,
      icons: refs,
    };
  };

  const syncPaths = async (changedPaths: string[]): Promise<GenerateIconsResult> => {
    if (!initialized || changedPaths.length === 0) {
      return fullSync();
    }

    const configPath = join(resolved.cwd, CONFIG_FILE_NAME);
    const pkgPath = join(resolved.cwd, 'package.json');
    const sourceFilesToScan = new Set<string>();
    const customIconsToRefresh = new Set<string>();

    for (const rawPath of changedPaths) {
      const absPath = resolve(rawPath);

      if (isInsideDir(absPath, resolved.outDir)) continue;

      if (absPath === configPath || absPath === pkgPath) {
        return fullSync();
      }

      // If a directory containing tracked icon-importing files was deleted or renamed, run a full sync.
      const dirPrefix = `${absPath}${sep}`;

      for (const trackedFile of fileToIcons.keys()) {
        if (trackedFile.startsWith(dirPrefix)) {
          return fullSync();
        }
      }

      let matchedCustom = false;

      for (const [set, customDir] of Object.entries(resolved.customCollections)) {
        if (!isInsideDir(absPath, customDir)) continue;

        if (extname(absPath).toLowerCase() === '.svg') {
          const name = basename(absPath, extname(absPath)).toLowerCase();
          const key = `${set}/${name}`;

          if ((iconRefCount.get(key) ?? 0) > 0) {
            customIconsToRefresh.add(key);
          }
        }

        matchedCustom = true;
        break;
      }

      if (matchedCustom) continue;

      if (!hasSourceExtension(absPath)) continue;

      const matchingSrcDir = resolved.srcDirs.find(srcDir => isInsideDir(absPath, srcDir));

      if (!matchingSrcDir) continue;

      if (hasIgnoredSegment(absPath, matchingSrcDir, resolved.ignore)) continue;

      sourceFilesToScan.add(absPath);
    }

    if (sourceFilesToScan.size === 0 && customIconsToRefresh.size === 0) {
      return {
        written: 0,
        unchanged: iconRefCount.size,
        pruned: 0,
        fetched: 0,
        total: iconRefCount.size,
        outOfDate: false,
        icons: getSortedIcons(),
      };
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
        const nextKeys = new Set(newRefs.map(iconKey));

        if (prevKeys) {
          for (const key of prevKeys) {
            if (nextKeys.has(key)) continue;

            const nextCount = (iconRefCount.get(key) ?? 1) - 1;

            if (nextCount <= 0) {
              iconRefCount.delete(key);
              removedKeys.add(key);
              addedKeys.delete(key);
            } else {
              iconRefCount.set(key, nextCount);
            }
          }
        }

        for (const key of nextKeys) {
          if (prevKeys?.has(key)) continue;

          const prevCount = iconRefCount.get(key) ?? 0;
          iconRefCount.set(key, prevCount + 1);

          if (prevCount === 0) {
            addedKeys.add(key);
            removedKeys.delete(key);
          }
        }

        if (nextKeys.size === 0) {
          fileToIcons.delete(filePath);
        } else {
          fileToIcons.set(filePath, nextKeys);
        }
      }

      const toGenerateKeys = new Set<string>(addedKeys);

      for (const key of customIconsToRefresh) {
        if ((iconRefCount.get(key) ?? 0) > 0) {
          toGenerateKeys.add(key);
        }
      }

      if (toGenerateKeys.size === 0 && removedKeys.size === 0) {
        return {
          written: 0,
          unchanged: iconRefCount.size,
          pruned: 0,
          fetched: 0,
          total: iconRefCount.size,
          outOfDate: false,
          icons: getSortedIcons(),
        };
      }

      let written = 0;
      let fetched = 0;

      if (toGenerateKeys.size > 0) {
        const targetRefs = [...toGenerateKeys].map(parseIconKey);
        const generated = await generateTargetRefs({ refs: targetRefs, resolved });
        written = generated.written;
        fetched = generated.fetched;
      }

      let pruned = 0;

      if (removedKeys.size > 0) {
        const extension = getIconFileExtension(resolved.framework, resolved.format);
        const filesToPrune: string[] = [];

        await mapWithConcurrency([...removedKeys], IO_CONCURRENCY, async key => {
          const ref = parseIconKey(key);
          const filePath = join(resolved.outDir, ref.set, `${ref.name}${extension}`);
          const contents = await readTextIfExists(filePath);

          if (contents !== null && hasGeneratedHeader(contents, resolved.header)) {
            filesToPrune.push(filePath);
          }
        });

        pruned = await pruneFilePaths({ filePaths: filesToPrune, resolved });
      }

      const total = iconRefCount.size;

      return {
        written,
        unchanged: Math.max(0, total - written),
        pruned,
        fetched,
        total,
        outOfDate: written + pruned > 0,
        icons: getSortedIcons(),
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
  const candidates = [...resolved.srcDirs, ...Object.values(resolved.customCollections)];
  const unique = [...new Set(candidates.map(dir => resolve(dir)))];

  // Avoid adding a subdirectory if one of its parent directories is already watched recursively.
  return unique.filter(dir => !unique.some(other => other !== dir && dir.startsWith(`${other}${sep}`)));
}

export function watchIcons(options: WatchIconsOptions = {}): WatchIconsHandle {
  const { debounceMs = 100, onSync, onError, ...genOptions } = options;
  const syncer = createIncrementalSyncer(genOptions);
  const resolved = syncer.getResolvedOptions();
  const outDirPrefix = `${resolved.outDir}${sep}`;
  const watchers: ReturnType<typeof watch>[] = [];
  const pendingPaths = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isRunning = false;
  let needsFullSync = true;
  let closed = false;

  const runSync = async () => {
    if (closed || isRunning) return;

    isRunning = true;

    try {
      while (!closed && (needsFullSync || pendingPaths.size > 0)) {
        const result = needsFullSync
          ? ((needsFullSync = false), pendingPaths.clear(), await syncer.fullSync())
          : await syncer.syncPaths(Array.from(pendingPaths, p => (pendingPaths.delete(p), p)));

        if (!closed) onSync?.(result);
      }
    } catch (error) {
      if (!closed) onError?.(error);
    } finally {
      isRunning = false;

      if (!closed && (needsFullSync || pendingPaths.size > 0)) {
        void runSync();
      }
    }
  };

  void runSync();

  const schedule = (changedPath: string) => {
    const absChanged = resolve(changedPath);

    if (absChanged === resolved.outDir || absChanged.startsWith(outDirPrefix)) return;

    pendingPaths.add(absChanged);

    if (timer) clearTimeout(timer);

    timer = setTimeout(() => {
      void runSync();
    }, debounceMs);
  };

  for (const dir of collectWatchDirs(resolved)) {
    if (!existsSync(dir)) continue;

    const watcher = watch(dir, { recursive: true }, (_event, fileName) => {
      if (!fileName) {
        needsFullSync = true;

        if (timer) clearTimeout(timer);

        timer = setTimeout(() => {
          void runSync();
        }, debounceMs);

        return;
      }

      schedule(join(dir, String(fileName)));
    });

    watchers.push(watcher);
  }

  return {
    close: () => {
      closed = true;

      if (timer) clearTimeout(timer);

      for (const watcher of watchers) watcher.close();
    },
  };
}

export function formatSummary(result: GenerateIconsResult): string {
  const fetchedSuffix = result.fetched > 0 ? ` (${result.fetched} fetched)` : '';

  return `Icons: ${result.written} written${fetchedSuffix}, ${result.unchanged} unchanged, ${result.pruned} pruned (${result.total} used).`;
}

export { iconKey };
