import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { loadConfig } from './generator.js';
import type { IconFormat, IconifyGenOptions } from './types.js';

const CONFIG_FILE_NAME = 'iconify-gen.config.json';
const TSCONFIG_FILE_NAME = 'tsconfig.json';
const NEXT_CONFIG_FILES = ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js', 'next.config.cjs'];
const VITE_CONFIG_FILES = ['vite.config.ts', 'vite.config.mts', 'vite.config.mjs', 'vite.config.js', 'vite.config.cjs'];

export type DetectedFramework = 'next' | 'vite' | 'unknown';
export type PackageManager = 'bun' | 'pnpm' | 'yarn' | 'npm';

export type DetectedProject = {
  cwd: string;
  framework: DetectedFramework;
  packageManager: PackageManager;
  hasPackageJson: boolean;
  hasTsConfig: boolean;
  hasJsConfig: boolean;
  hasTypeScript: boolean;
  iconPackages: string[];
  defaultSrc: string;
};

export type InitProjectOptions = {
  cwd?: string;
  src?: string | string[];
  outDir?: string;
  prefix?: string;
  format?: IconFormat;
  dts?: boolean | string;
  yes?: boolean;
};

export type TsConfigUpdateResult = {
  status: 'updated' | 'unchanged' | 'missing' | 'skipped';
  path: string;
  aliasKey: string;
  aliasTarget: string;
  reason?: string;
};

export type ConfigWriteResult = {
  status: 'created' | 'exists';
  path: string;
};

export type InitProjectResult = {
  detected: DetectedProject;
  config: IconifyGenOptions;
  configFile: ConfigWriteResult;
  tsconfig: TsConfigUpdateResult;
};

type JsoncTokenType = 'lbrace' | 'rbrace' | 'lbracket' | 'rbracket' | 'colon' | 'comma' | 'string' | 'primitive';

type JsoncToken = {
  type: JsoncTokenType;
  start: number;
  end: number;
};

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tokenizeJsonc(text: string): JsoncToken[] | null {
  const tokens: JsoncToken[] = [];
  let i = 0;
  const len = text.length;

  if (len > 0 && text.charCodeAt(0) === 0xfeff) {
    i = 1;
  }

  while (i < len) {
    const ch = text.charCodeAt(i);

    // Whitespace
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i += 1;
      continue;
    }

    // Comments
    if (ch === 47 && i + 1 < len) {
      const next = text.charCodeAt(i + 1);

      if (next === 47) {
        i += 2;

        while (i < len && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) {
          i += 1;
        }

        continue;
      }

      if (next === 42) {
        i += 2;
        let closed = false;

        while (i + 1 < len) {
          if (text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47) {
            i += 2;
            closed = true;
            break;
          }

          i += 1;
        }

        if (!closed) return null;

        continue;
      }
    }

    // Punctuation
    if (ch === 123) {
      tokens.push({ type: 'lbrace', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === 125) {
      tokens.push({ type: 'rbrace', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === 91) {
      tokens.push({ type: 'lbracket', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === 93) {
      tokens.push({ type: 'rbracket', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === 58) {
      tokens.push({ type: 'colon', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === 44) {
      tokens.push({ type: 'comma', start: i, end: i + 1 });
      i += 1;
      continue;
    }

    // String literal
    if (ch === 34) {
      const start = i;
      i += 1;
      let closed = false;

      while (i < len) {
        const inner = text.charCodeAt(i);
        i += 1;

        if (inner === 92) {
          if (i >= len) return null;

          i += 1;
          continue;
        }

        if (inner === 34) {
          closed = true;
          break;
        }
      }

      if (!closed) return null;

      tokens.push({ type: 'string', start, end: i });
      continue;
    }

    // Primitive (number, true, false, null)
    const start = i;

    while (i < len) {
      const c = text.charCodeAt(i);

      if (
        c === 32 ||
        c === 9 ||
        c === 10 ||
        c === 13 ||
        c === 44 ||
        c === 58 ||
        c === 123 ||
        c === 125 ||
        c === 91 ||
        c === 93 ||
        c === 47
      ) {
        break;
      }

      i += 1;
    }

    if (i === start) return null;

    tokens.push({ type: 'primitive', start, end: i });
  }

  return tokens;
}

export function parseJsonc(text: string): unknown {
  const tokens = tokenizeJsonc(text);

  if (!tokens) {
    throw new SyntaxError('Invalid JSONC syntax');
  }

  const parts: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const next = tokens[i + 1];

    if (token.type === 'comma' && (next?.type === 'rbrace' || next?.type === 'rbracket')) {
      continue;
    }

    parts.push(text.slice(token.start, token.end));
  }

  return JSON.parse(parts.join(' '));
}

function findMatchingClose(tokens: JsoncToken[], openIndex: number): number {
  const openType = tokens[openIndex]?.type;
  const closeType = openType === 'lbrace' ? 'rbrace' : openType === 'lbracket' ? 'rbracket' : null;

  if (!closeType) return -1;

  let depth = 0;

  for (let i = openIndex; i < tokens.length; i += 1) {
    const t = tokens[i]!.type;

    if (t === openType) depth += 1;
    else if (t === closeType) {
      depth -= 1;

      if (depth === 0) return i;
    }
  }

  return -1;
}

function findObjectPropertyRange(
  text: string,
  tokens: JsoncToken[],
  objectOpenIndex: number,
  objectCloseIndex: number,
  propertyName: string,
): { openIndex: number; closeIndex: number } | null {
  let depth = 0;

  for (let i = objectOpenIndex + 1; i < objectCloseIndex; i += 1) {
    const token = tokens[i]!;

    if (token.type === 'lbrace' || token.type === 'lbracket') {
      depth += 1;
      continue;
    }

    if (token.type === 'rbrace' || token.type === 'rbracket') {
      depth -= 1;
      continue;
    }

    if (depth === 0 && token.type === 'string' && tokens[i + 1]?.type === 'colon') {
      let key: unknown;

      try {
        key = JSON.parse(text.slice(token.start, token.end));
      } catch {
        continue;
      }

      if (key === propertyName) {
        const valueIndex = i + 2;

        if (tokens[valueIndex]?.type !== 'lbrace') return null;

        const closeIndex = findMatchingClose(tokens, valueIndex);

        if (closeIndex === -1) return null;

        return { openIndex: valueIndex, closeIndex };
      }
    }
  }

  return null;
}

function getLineStart(text: string, offset: number): number {
  const nl = text.lastIndexOf('\n', offset - 1);

  return nl === -1 ? 0 : nl + 1;
}

function getLineIndent(text: string, offset: number): string {
  const lineStart = getLineStart(text, offset);
  let i = lineStart;

  while (i < offset && (text[i] === ' ' || text[i] === '\t')) {
    i += 1;
  }

  return text.slice(lineStart, i);
}

function detectIndentUnit(text: string): string {
  const lines = text.split(/\r?\n/);

  for (const line of lines) {
    const match = /^([ \t]+)\S/.exec(line);

    if (match?.[1]) {
      return match[1];
    }
  }

  return '  ';
}

function formatIndentedLines(lines: string[], baseIndent: string, indentUnit: string, eol: string): string {
  return lines
    .map(line => {
      const match = /^(\s*)(.*)$/.exec(line);
      const level = match?.[1] ? match[1].length / 2 : 0;
      const content = match?.[2] ?? line;

      return `${baseIndent}${indentUnit.repeat(level)}${content}`;
    })
    .join(eol);
}

function insertPropertyIntoJsoncObject({
  raw,
  tokens,
  openIndex,
  closeIndex,
  entryLines,
  singleLineEntry,
}: {
  raw: string;
  tokens: JsoncToken[];
  openIndex: number;
  closeIndex: number;
  entryLines: string[];
  singleLineEntry: string;
}): string {
  const openTok = tokens[openIndex]!;
  const closeTok = tokens[closeIndex]!;
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const indentUnit = detectIndentUnit(raw);
  const objectIndent = getLineIndent(raw, openTok.start);
  const isEmpty = closeIndex === openIndex + 1;
  const betweenBraces = raw.slice(openTok.end, closeTok.start);
  const isSingleLine = !betweenBraces.includes('\n') && !betweenBraces.includes('\r');

  if (isEmpty) {
    const propIndent = `${objectIndent}${indentUnit}`;
    const formatted = formatIndentedLines(entryLines, propIndent, indentUnit, eol);

    if (isSingleLine && betweenBraces.trim().length === 0) {
      return `${raw.slice(0, openTok.end)}${eol}${formatted}${eol}${objectIndent}${raw.slice(closeTok.start)}`;
    }

    const closeLineStart = getLineStart(raw, closeTok.start);
    const closePrefix = raw.slice(closeLineStart, closeTok.start);

    if (/^[ \t]*$/.test(closePrefix)) {
      return `${raw.slice(0, closeLineStart)}${formatted}${eol}${raw.slice(closeLineStart)}`;
    }

    return `${raw.slice(0, closeTok.start)}${eol}${formatted}${eol}${objectIndent}${raw.slice(closeTok.start)}`;
  }

  const lastTok = tokens[closeIndex - 1]!;
  const hasTrailingComma = lastTok.type === 'comma';
  const comma = hasTrailingComma ? '' : ',';

  if (isSingleLine) {
    const spacer = hasTrailingComma ? ' ' : ', ';

    return `${raw.slice(0, lastTok.end)}${spacer}${singleLineEntry}${raw.slice(lastTok.end)}`;
  }

  const firstPropTok = tokens[openIndex + 1]!;
  const openLineStart = getLineStart(raw, openTok.start);
  const firstPropLineStart = getLineStart(raw, firstPropTok.start);
  const propIndent =
    firstPropLineStart > openLineStart ? getLineIndent(raw, firstPropTok.start) : `${objectIndent}${indentUnit}`;
  const formatted = formatIndentedLines(entryLines, propIndent, indentUnit, eol);
  const closeLineStart = getLineStart(raw, closeTok.start);
  const closePrefix = raw.slice(closeLineStart, closeTok.start);

  if (/^[ \t]*$/.test(closePrefix) && closeLineStart > lastTok.end) {
    return (
      raw.slice(0, lastTok.end) +
      comma +
      raw.slice(lastTok.end, closeLineStart) +
      formatted +
      eol +
      raw.slice(closeLineStart)
    );
  }

  return (
    raw.slice(0, lastTok.end) +
    comma +
    raw.slice(lastTok.end, closeTok.start) +
    eol +
    formatted +
    eol +
    objectIndent +
    raw.slice(closeTok.start)
  );
}

function computeAliasTarget({
  cwd,
  outDir,
  baseUrl,
}: {
  cwd: string;
  outDir: string;
  baseUrl?: string;
}): string {
  const baseDir = baseUrl ? resolve(cwd, baseUrl) : cwd;
  const targetDir = resolve(cwd, outDir);
  let rel = relative(baseDir, targetDir).replace(/\\/g, '/');

  if (!rel || rel === '.') {
    return './*';
  }

  rel = rel.replace(/\/+$/, '');

  if (!rel.startsWith('./') && !rel.startsWith('../')) {
    rel = `./${rel}`;
  }

  return `${rel}/*`;
}

function detectPackageManager(cwd: string): PackageManager {
  if (existsSync(join(cwd, 'bun.lock')) || existsSync(join(cwd, 'bun.lockb'))) return 'bun';
  if (existsSync(join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(cwd, 'yarn.lock'))) return 'yarn';

  return 'npm';
}

export function detectProjectSetup(cwd: string = process.cwd()): DetectedProject {
  const absCwd = resolve(cwd);
  const pkgPath = join(absCwd, 'package.json');
  const hasPackageJson = existsSync(pkgPath);
  const hasTsConfig = existsSync(join(absCwd, TSCONFIG_FILE_NAME));
  const hasJsConfig = existsSync(join(absCwd, 'jsconfig.json'));

  const allDeps = new Set<string>();

  if (hasPackageJson) {
    try {
      const raw: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'));

      if (isObjectRecord(raw)) {
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
          const record = raw[field];

          if (isObjectRecord(record)) {
            for (const dep of Object.keys(record)) {
              allDeps.add(dep);
            }
          }
        }
      }
    } catch {
      // Ignore malformed package.json during detection
    }
  }

  const hasNext = allDeps.has('next') || NEXT_CONFIG_FILES.some(file => existsSync(join(absCwd, file)));
  const hasVite = allDeps.has('vite') || VITE_CONFIG_FILES.some(file => existsSync(join(absCwd, file)));
  const framework: DetectedFramework = hasNext ? 'next' : hasVite ? 'vite' : 'unknown';
  const hasTypeScript = hasTsConfig || allDeps.has('typescript');
  const iconPackages = [...allDeps].filter(dep => dep.startsWith('@iconify-json/')).sort();
  const packageManager = detectPackageManager(absCwd);

  let defaultSrc = 'src';

  if (!existsSync(join(absCwd, 'src')) && hasNext && existsSync(join(absCwd, 'app'))) {
    defaultSrc = 'app';
  }

  return {
    cwd: absCwd,
    framework,
    packageManager,
    hasPackageJson,
    hasTsConfig,
    hasJsConfig,
    hasTypeScript,
    iconPackages,
    defaultSrc,
  };
}

export function updateTsConfigPaths({
  tsconfigPath,
  cwd,
  prefix,
  outDir,
}: {
  tsconfigPath: string;
  cwd: string;
  prefix: string;
  outDir: string;
}): TsConfigUpdateResult {
  const normalizedPrefix = prefix.replace(/\/+$/, '');
  const aliasKey = `${normalizedPrefix}/*`;
  const defaultTarget = computeAliasTarget({ cwd, outDir });

  if (!existsSync(tsconfigPath)) {
    return {
      status: 'missing',
      path: tsconfigPath,
      aliasKey,
      aliasTarget: defaultTarget,
    };
  }

  const raw = readFileSync(tsconfigPath, 'utf8');
  let parsed: unknown;

  try {
    parsed = parseJsonc(raw);
  } catch {
    return {
      status: 'skipped',
      path: tsconfigPath,
      aliasKey,
      aliasTarget: defaultTarget,
      reason: 'Could not parse tsconfig.json',
    };
  }

  if (!isObjectRecord(parsed)) {
    return {
      status: 'skipped',
      path: tsconfigPath,
      aliasKey,
      aliasTarget: defaultTarget,
      reason: 'tsconfig.json root must be a JSON object',
    };
  }

  const compilerOptions = isObjectRecord(parsed.compilerOptions) ? parsed.compilerOptions : undefined;
  const baseUrl = typeof compilerOptions?.baseUrl === 'string' ? compilerOptions.baseUrl : undefined;
  const aliasTarget = computeAliasTarget({ cwd, outDir, baseUrl });
  const existingPaths = isObjectRecord(compilerOptions?.paths) ? compilerOptions.paths : undefined;

  if (existingPaths && Object.prototype.hasOwnProperty.call(existingPaths, aliasKey)) {
    return {
      status: 'unchanged',
      path: tsconfigPath,
      aliasKey,
      aliasTarget,
    };
  }

  const tokens = tokenizeJsonc(raw);
  const rootOpen = tokens?.[0]?.type === 'lbrace' ? 0 : -1;
  const rootClose = tokens && rootOpen !== -1 ? findMatchingClose(tokens, rootOpen) : -1;

  if (!tokens || rootOpen === -1 || rootClose === -1) {
    return {
      status: 'skipped',
      path: tsconfigPath,
      aliasKey,
      aliasTarget,
      reason: 'Could not locate root object in tsconfig.json',
    };
  }

  const keyLiteral = JSON.stringify(aliasKey);
  const targetLiteral = JSON.stringify(aliasTarget);
  let updated: string;

  const compilerRange = findObjectPropertyRange(raw, tokens, rootOpen, rootClose, 'compilerOptions');

  if (compilerRange) {
    const pathsRange = findObjectPropertyRange(
      raw,
      tokens,
      compilerRange.openIndex,
      compilerRange.closeIndex,
      'paths',
    );

    if (pathsRange) {
      updated = insertPropertyIntoJsoncObject({
        raw,
        tokens,
        openIndex: pathsRange.openIndex,
        closeIndex: pathsRange.closeIndex,
        entryLines: [`${keyLiteral}: [${targetLiteral}]`],
        singleLineEntry: `${keyLiteral}: [${targetLiteral}]`,
      });
    } else if (compilerOptions && Object.prototype.hasOwnProperty.call(compilerOptions, 'paths')) {
      return {
        status: 'skipped',
        path: tsconfigPath,
        aliasKey,
        aliasTarget,
        reason: 'compilerOptions.paths is not a JSON object',
      };
    } else {
      updated = insertPropertyIntoJsoncObject({
        raw,
        tokens,
        openIndex: compilerRange.openIndex,
        closeIndex: compilerRange.closeIndex,
        entryLines: ['"paths": {', `  ${keyLiteral}: [${targetLiteral}]`, '}'],
        singleLineEntry: `"paths": { ${keyLiteral}: [${targetLiteral}] }`,
      });
    }
  } else if (Object.prototype.hasOwnProperty.call(parsed, 'compilerOptions')) {
    return {
      status: 'skipped',
      path: tsconfigPath,
      aliasKey,
      aliasTarget,
      reason: 'compilerOptions is not a JSON object',
    };
  } else {
    updated = insertPropertyIntoJsoncObject({
      raw,
      tokens,
      openIndex: rootOpen,
      closeIndex: rootClose,
      entryLines: ['"compilerOptions": {', '  "paths": {', `    ${keyLiteral}: [${targetLiteral}]`, '  }', '}'],
      singleLineEntry: `"compilerOptions": { "paths": { ${keyLiteral}: [${targetLiteral}] } }`,
    });
  }

  try {
    const verified = parseJsonc(updated);

    if (
      !isObjectRecord(verified) ||
      !isObjectRecord(verified.compilerOptions) ||
      !isObjectRecord(verified.compilerOptions.paths) ||
      !Array.isArray(verified.compilerOptions.paths[aliasKey])
    ) {
      throw new Error('Verification failed');
    }
  } catch {
    return {
      status: 'skipped',
      path: tsconfigPath,
      aliasKey,
      aliasTarget,
      reason: 'Refused to write invalid tsconfig.json edit',
    };
  }

  writeFileSync(tsconfigPath, updated, 'utf8');

  return {
    status: 'updated',
    path: tsconfigPath,
    aliasKey,
    aliasTarget,
  };
}

export function initProject(options: InitProjectOptions = {}): InitProjectResult {
  const cwd = resolve(options.cwd ?? process.cwd());
  const detected = detectProjectSetup(cwd);
  const configPath = join(cwd, CONFIG_FILE_NAME);
  const configExists = existsSync(configPath);
  const existingConfig = configExists ? loadConfig(cwd) : {};

  const src = options.src ?? existingConfig.src ?? detected.defaultSrc;
  const firstSrc = Array.isArray(src) ? (src[0] ?? 'src') : src;
  const defaultOutDir = firstSrc === 'src' ? 'src/icons' : `${firstSrc.replace(/\/+$/, '')}/icons`;
  const outDir = options.outDir ?? existingConfig.outDir ?? defaultOutDir;
  const prefix = options.prefix ?? existingConfig.prefix ?? '~icons';
  const defaultFormat: IconFormat = !detected.hasTypeScript && detected.hasJsConfig ? 'jsx' : 'tsx';
  const format: IconFormat = options.format ?? existingConfig.format ?? defaultFormat;
  const dts = options.dts !== undefined ? options.dts : existingConfig.dts;

  const config: IconifyGenOptions = {
    src,
    outDir,
    prefix,
    format,
  };

  if (dts !== undefined && dts !== false) {
    config.dts = dts;
  }

  let configFile: ConfigWriteResult;

  if (configExists) {
    configFile = { status: 'exists', path: configPath };
  } else {
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    configFile = { status: 'created', path: configPath };
  }

  const tsconfigPath = join(cwd, TSCONFIG_FILE_NAME);
  const tsconfig = updateTsConfigPaths({
    tsconfigPath,
    cwd,
    prefix,
    outDir,
  });

  return {
    detected,
    config,
    configFile,
    tsconfig,
  };
}

function formatInstallCommand(pm: PackageManager, pkg: string): string {
  switch (pm) {
    case 'bun':
      return `bun add -d ${pkg}`;
    case 'pnpm':
      return `pnpm add -D ${pkg}`;
    case 'yarn':
      return `yarn add -D ${pkg}`;
    default:
      return `npm i -D ${pkg}`;
  }
}

export function formatInitSummary(result: InitProjectResult): string {
  const { detected, config, configFile, tsconfig } = result;
  const lines: string[] = [];

  const frameworkLabel =
    detected.framework === 'next' ? 'Next.js' : detected.framework === 'vite' ? 'Vite' : 'Generic React / TypeScript';

  lines.push('iconify-gen init');
  lines.push('');
  lines.push('Detected:');
  lines.push(`  Framework:     ${frameworkLabel}`);
  lines.push(
    `  Icon packages: ${detected.iconPackages.length > 0 ? detected.iconPackages.join(', ') : 'none installed'}`,
  );
  lines.push(`  tsconfig.json: ${detected.hasTsConfig ? 'found' : 'not found'}`);
  lines.push('');
  lines.push('Configured:');

  if (configFile.status === 'created') {
    lines.push(`  + Created ${CONFIG_FILE_NAME}`);
  } else {
    lines.push(`  = Kept existing ${CONFIG_FILE_NAME}`);
  }

  if (tsconfig.status === 'updated') {
    lines.push(`  + Updated ${TSCONFIG_FILE_NAME} paths ("${tsconfig.aliasKey}": ["${tsconfig.aliasTarget}"])`);
  } else if (tsconfig.status === 'unchanged') {
    lines.push(`  = ${TSCONFIG_FILE_NAME} already maps "${tsconfig.aliasKey}"`);
  } else if (tsconfig.status === 'skipped') {
    lines.push(`  ! Skipped ${TSCONFIG_FILE_NAME} (${tsconfig.reason ?? 'manual update required'})`);
  } else {
    lines.push(`  - No ${TSCONFIG_FILE_NAME} found (skipped path alias setup)`);
  }

  lines.push('');
  lines.push('Next steps:');

  let step = 1;

  if (detected.iconPackages.length === 0) {
    lines.push(
      `  ${step++}. Install an icon set (or enable "fetch": true): ${formatInstallCommand(detected.packageManager, '@iconify-json/mdi')}`,
    );
  }

  if (detected.framework === 'next') {
    lines.push(`  ${step++}. Wrap your Next.js config in next.config.ts:`);
    lines.push('');
    lines.push("     import { withIconifyGen } from 'iconify-gen/next';");
    lines.push('');
    lines.push('     export default withIconifyGen({');
    lines.push('       // your Next.js config');
    lines.push('     });');
    lines.push('');
  } else if (detected.framework === 'vite') {
    lines.push(`  ${step++}. Add the Vite plugin in vite.config.ts:`);
    lines.push('');
    lines.push("     import iconifyGen from 'iconify-gen/vite';");
    lines.push("     import { defineConfig } from 'vite';");
    lines.push('');
    lines.push('     export default defineConfig({');
    lines.push('       plugins: [iconifyGen()],');
    lines.push('     });');
    lines.push('');
  } else {
    lines.push(`  ${step++}. Run "npx iconify-gen" (or "npx iconify-gen --watch" in dev).`);
  }

  const prefix = (config.prefix ?? '~icons').replace(/\/+$/, '');
  const sampleSet = detected.iconPackages[0]?.replace(/^@iconify-json\//, '') ?? 'mdi';
  lines.push(`  ${step++}. Import any icon in your components:`);
  lines.push(`     import HomeIcon from '${prefix}/${sampleSet}/home';`);

  return lines.join('\n');
}
