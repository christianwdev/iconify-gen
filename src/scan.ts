import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { IconLocation, IconRef } from './types.js';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.vue', '.svelte']);
const SFC_EXTENSIONS = new Set(['.vue', '.svelte']);
const SFC_SCRIPT_OR_COMMENT_REGEX =
  /<!--[\s\S]*?-->|<script(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\s*\/>|<script(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?>([\s\S]*?)<\/script>/gi;
const READ_CONCURRENCY = 64;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const DTS_EXTENSION_RE = /\.d\.[cm]?ts$/i;

function hasExtension({ fileName, extensions }: { fileName: string; extensions: Set<string> }): boolean {
  const dot = fileName.lastIndexOf('.');

  return dot !== -1 && extensions.has(fileName.slice(dot).toLowerCase());
}

export function hasSourceExtension(fileName: string): boolean {
  if (DTS_EXTENSION_RE.test(fileName)) return false;

  return hasExtension({ fileName, extensions: SOURCE_EXTENSIONS });
}

export function extractSfcScriptContent(source: string): string {
  SFC_SCRIPT_OR_COMMENT_REGEX.lastIndex = 0;

  let content = '';
  let match: RegExpExecArray | null;

  while ((match = SFC_SCRIPT_OR_COMMENT_REGEX.exec(source))) {
    if (match[1]) content += content ? `\n${match[1]}` : match[1];
  }

  return content;
}

export function buildImportPattern(prefix: string): RegExp {
  const escapedPrefix = escapeRegExp(prefix.replace(/\/+$/, ''));

  return new RegExp(
    `(?:(?:import|export)\\s+(?:[\\s\\S]*?\\s+from\\s+)?|import\\s*\\(\\s*)['"]${escapedPrefix}/([a-z0-9-]+)/(?!\\.\\.)([a-z0-9_-]+?)(?:\\.(?:[jt]sx?|vue|svelte))?['"]`,
    'gi',
  );
}

export function stripJsComments(source: string): string {
  if (!source.includes('//') && !source.includes('/*')) return source;

  let out = '';
  let chunkStart = 0;
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source.charCodeAt(i);

    // ' (39), " (34), ` (96)
    if (ch === 39 || ch === 34 || ch === 96) {
      const quote = ch;
      i += 1;

      while (i < len) {
        const inner = source.charCodeAt(i);
        i += 1;

        if (inner === 92 && i < len) {
          i += 1;
          continue;
        }

        if (inner === quote) break;
      }

      continue;
    }

    // / (47)
    if (ch === 47 && i + 1 < len) {
      const next = source.charCodeAt(i + 1);

      if (next === 47) {
        out += source.slice(chunkStart, i);
        i += 2;

        while (i < len && source.charCodeAt(i) !== 10) i += 1;

        chunkStart = i;
        continue;
      }

      if (next === 42) {
        out += source.slice(chunkStart, i);
        i += 2;

        while (i < len && !(source.charCodeAt(i) === 42 && source.charCodeAt(i + 1) === 47)) {
          if (source.charCodeAt(i) === 10) out += '\n';

          i += 1;
        }

        i += 2;
        chunkStart = i;
        continue;
      }
    }

    i += 1;
  }

  if (chunkStart === 0) return source;

  return chunkStart < len ? out + source.slice(chunkStart) : out;
}

function mergeIconRefs({ target, incoming }: { target: Map<string, IconRef>; incoming: IconRef[] }): void {
  for (const ref of incoming) {
    const key = `${ref.set}/${ref.name}`;
    const existing = target.get(key);

    if (!existing) {
      target.set(key, ref.locations ? { ...ref, locations: [...ref.locations] } : { set: ref.set, name: ref.name });
    } else if (ref.locations?.length) {
      (existing.locations ??= []).push(...ref.locations);
    }
  }
}

function finalizeIconRefs(refMap: Map<string, IconRef>): IconRef[] {
  const refs = [...refMap.values()].sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));

  for (const ref of refs) {
    if (!ref.locations || ref.locations.length <= 1) continue;

    ref.locations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

    let write = 1;

    for (let i = 1; i < ref.locations.length; i += 1) {
      const loc = ref.locations[i];
      const prev = ref.locations[write - 1];

      if (loc && (!prev || prev.file !== loc.file || prev.line !== loc.line)) {
        ref.locations[write++] = loc;
      }
    }

    ref.locations.length = write;
  }

  return refs;
}
export function extractIconRefsFromSource(
  raw: string,
  prefix: string,
  pattern?: RegExp,
  filePath?: string,
): IconRef[] {
  if (!raw.includes(prefix)) return [];

  const source = filePath && hasExtension({ fileName: filePath, extensions: SFC_EXTENSIONS }) ? extractSfcScriptContent(raw) : raw;

  if (!source.includes(prefix)) return [];

  const clean = stripJsComments(source);
  const regex = pattern ?? buildImportPattern(prefix);
  regex.lastIndex = 0;

  const seen = new Map<string, IconRef>();
  const refs: IconRef[] = [];
  let match: RegExpExecArray | null;
  let line = 1;
  let lineCursor = 0;

  while ((match = regex.exec(clean))) {
    const set = match[1]?.toLowerCase();
    const name = match[2]?.toLowerCase();

    if (!set || !name) continue;

    let location: IconLocation | undefined;

    if (filePath !== undefined) {
      const targetOffset = match.index + match[0].length - 1;

      for (; lineCursor < targetOffset; lineCursor += 1) {
        if (clean.charCodeAt(lineCursor) === 10) line += 1;
      }

      location = { file: filePath, line };
    }

    const key = `${set}/${name}`;
    const existing = seen.get(key);

    if (existing) {
      const last = existing.locations?.[existing.locations.length - 1];

      if (location && (!last || last.line !== location.line || last.file !== location.file)) {
        (existing.locations ??= []).push(location);
      }

      continue;
    }

    const ref: IconRef = location ? { set, name, locations: [location] } : { set, name };
    seen.set(key, ref);
    refs.push(ref);
  }

  return refs;
}

export async function scanFileForIcons({
  filePath,
  prefix,
  prefixBuf,
  pattern,
}: {
  filePath: string;
  prefix: string;
  prefixBuf?: Buffer;
  pattern?: RegExp;
}): Promise<IconRef[]> {
  const buf = await readFile(filePath);
  const needle = prefixBuf ?? Buffer.from(prefix, 'utf8');

  if (!buf.includes(needle)) return [];

  return extractIconRefsFromSource(buf.toString('utf8'), prefix, pattern, resolve(filePath));
}

function collectSourceFilesSync({
  dir,
  outDirAbs,
  ignore,
  excludeFiles,
  results,
}: {
  dir: string;
  outDirAbs: string;
  ignore: Set<string>;
  excludeFiles?: Set<string>;
  results: string[];
}): void {
  if (!existsSync(dir)) return;

  const absDir = resolve(dir);

  if (absDir === outDirAbs) return;

  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (ignore.has(entry.name)) continue;

    const fullPath = join(absDir, entry.name);

    if (entry.isDirectory()) {
      collectSourceFilesSync({ dir: fullPath, outDirAbs, ignore, excludeFiles, results });
      continue;
    }

    if (entry.isFile() && hasSourceExtension(entry.name) && !excludeFiles?.has(fullPath)) {
      results.push(fullPath);
    }
  }
}

async function collectSourceFilesAsync({
  dir,
  outDirAbs,
  ignore,
  excludeFiles,
  results,
}: {
  dir: string;
  outDirAbs: string;
  ignore: Set<string>;
  excludeFiles?: Set<string>;
  results: string[];
}): Promise<void> {
  const absDir = resolve(dir);

  if (absDir === outDirAbs) return;

  let entries;

  try {
    entries = await readdir(absDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;

    throw error;
  }

  const subdirs: Promise<void>[] = [];

  for (const entry of entries) {
    if (ignore.has(entry.name)) continue;

    const fullPath = join(absDir, entry.name);

    if (entry.isDirectory()) {
      subdirs.push(collectSourceFilesAsync({ dir: fullPath, outDirAbs, ignore, excludeFiles, results }));
      continue;
    }

    if (entry.isFile() && hasSourceExtension(entry.name) && !excludeFiles?.has(fullPath)) {
      results.push(fullPath);
    }
  }

  if (subdirs.length > 0) await Promise.all(subdirs);
}

export function scanIconImports({
  srcDirs,
  outDir,
  prefix,
  ignore,
  excludeFiles,
}: {
  srcDirs: string[];
  outDir: string;
  prefix: string;
  ignore: Set<string>;
  excludeFiles?: Set<string>;
}): IconRef[] {
  const pattern = buildImportPattern(prefix);
  const prefixBuf = Buffer.from(prefix, 'utf8');
  const outDirAbs = resolve(outDir);
  const files: string[] = [];

  for (const dir of srcDirs) {
    collectSourceFilesSync({ dir, outDirAbs, ignore, excludeFiles, results: files });
  }

  const refMap = new Map<string, IconRef>();

  for (const filePath of files) {
    const buf = readFileSync(filePath);

    if (!buf.includes(prefixBuf)) continue;

    const found = extractIconRefsFromSource(buf.toString('utf8'), prefix, pattern, filePath);

    if (found.length > 0) {
      mergeIconRefs({ target: refMap, incoming: found });
    }
  }

  return finalizeIconRefs(refMap);
}

export async function scanIconImportsWithIndexAsync({
  srcDirs,
  outDir,
  prefix,
  ignore,
  excludeFiles,
}: {
  srcDirs: string[];
  outDir: string;
  prefix: string;
  ignore: Set<string>;
  excludeFiles?: Set<string>;
}): Promise<{ refs: IconRef[]; fileRefs: Map<string, IconRef[]> }> {
  const outDirAbs = resolve(outDir);
  const files: string[] = [];

  await Promise.all(
    srcDirs.map(dir => collectSourceFilesAsync({ dir, outDirAbs, ignore, excludeFiles, results: files })),
  );

  const prefixBuf = Buffer.from(prefix, 'utf8');
  const fileRefs = new Map<string, IconRef[]>();
  const refMap = new Map<string, IconRef>();

  const workerCount = Math.min(READ_CONCURRENCY, files.length);
  let cursor = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      const pattern = buildImportPattern(prefix);

      while (cursor < files.length) {
        const filePath = files[cursor++];

        if (!filePath) continue;

        let buf: Buffer;

        try {
          buf = await readFile(filePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') continue;

          throw error;
        }

        if (!buf.includes(prefixBuf)) continue;

        const found = extractIconRefsFromSource(buf.toString('utf8'), prefix, pattern, filePath);

        if (found.length === 0) continue;

        fileRefs.set(filePath, found);
        mergeIconRefs({ target: refMap, incoming: found });
      }
    }),
  );

  return { refs: finalizeIconRefs(refMap), fileRefs };
}

export async function scanIconImportsAsync(options: {
  srcDirs: string[];
  outDir: string;
  prefix: string;
  ignore: Set<string>;
  excludeFiles?: Set<string>;
}): Promise<IconRef[]> {
  const { refs } = await scanIconImportsWithIndexAsync(options);

  return refs;
}
