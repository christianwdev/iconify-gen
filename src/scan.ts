import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { IconRef } from './types.js';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasSourceExtension(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');

  if (dot === -1) return false;

  return SOURCE_EXTENSIONS.has(fileName.slice(dot));
}

export function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ch;
      i += 1;

      while (i < len) {
        const inner = source[i];
        out += inner;
        i += 1;

        if (inner === '\\' && i < len) {
          out += source[i];
          i += 1;
          continue;
        }

        if (inner === quote) break;
      }

      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;

      while (i < len && source[i] !== '\n') i += 1;

      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;

      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';

        i += 1;
      }

      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function collectSourceFiles({
  dir,
  outDirAbs,
  ignore,
  results,
}: {
  dir: string;
  outDirAbs: string;
  ignore: Set<string>;
  results: string[];
}): void {
  if (!existsSync(dir)) return;

  const absDir = resolve(dir);

  if (absDir === outDirAbs) return;

  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (ignore.has(entry.name)) continue;

    const fullPath = join(absDir, entry.name);

    if (entry.isDirectory()) {
      collectSourceFiles({ dir: fullPath, outDirAbs, ignore, results });
      continue;
    }

    if (entry.isFile() && hasSourceExtension(entry.name)) {
      results.push(fullPath);
    }
  }
}

export function scanIconImports({
  srcDirs,
  outDir,
  prefix,
  ignore,
}: {
  srcDirs: string[];
  outDir: string;
  prefix: string;
  ignore: Set<string>;
}): IconRef[] {
  const escapedPrefix = escapeRegExp(prefix.replace(/\/+$/, ''));
  const pattern = new RegExp(
    `(?:(?:import|export)\\s+(?:[\\s\\S]*?\\s+from\\s+)?|import\\s*\\(\\s*)['"]${escapedPrefix}/([a-z0-9-]+)/(?!\\.\\.)([a-z0-9_-]+?)(?:\\.[jt]sx?)?['"]`,
    'gi',
  );

  const outDirAbs = resolve(outDir);
  const files: string[] = [];

  for (const dir of srcDirs) {
    collectSourceFiles({ dir, outDirAbs, ignore, results: files });
  }

  const seen = new Set<string>();
  const refs: IconRef[] = [];

  for (const filePath of files) {
    const raw = readFileSync(filePath, 'utf8');

    if (!raw.includes(prefix)) continue;

    const clean = stripJsComments(raw);
    pattern.lastIndex = 0;

    let match: RegExpExecArray | null;

    while ((match = pattern.exec(clean))) {
      const set = match[1]?.toLowerCase();
      const name = match[2]?.toLowerCase();

      if (!set || !name) continue;

      const key = `${set}/${name}`;

      if (seen.has(key)) continue;

      seen.add(key);
      refs.push({ set, name });
    }
  }

  refs.sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));

  return refs;
}
