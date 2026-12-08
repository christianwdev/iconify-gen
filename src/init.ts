import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { loadConfig } from './generator.js';
import type { IconFormat, IconifyGenOptions } from './types.js';

const CONFIG_FILE_NAME = 'iconify-gen.config.json';
const TSCONFIG_FILE_NAME = 'tsconfig.json';
const CONFIG_EXTS = ['ts', 'mts', 'mjs', 'js', 'cjs'];
const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
];
const INSTALL_CMD: Record<PackageManager, string> = {
  bun: 'bun add -d',
  pnpm: 'pnpm add -D',
  yarn: 'yarn add -D',
  npm: 'npm i -D',
};
const FRAMEWORK_LABELS: Record<DetectedFramework, string> = {
  next: 'Next.js',
  vite: 'Vite',
  unknown: 'Generic React / TypeScript',
};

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

type JsoncToken = { type: '{' | '}' | '[' | ']' | ':' | ',' | 'string' | 'primitive'; start: number; end: number };

const JSONC_TOKEN_RE =
  /(?:\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)|("(?:\\[\s\S]|[^"\\])*")|([{}[\]:,])|([^\s{}[\]:,"\/]+)/y;

const isObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function tokenizeJsonc(text: string): JsoncToken[] | null {
  const tokens: JsoncToken[] = [];
  JSONC_TOKEN_RE.lastIndex = text.startsWith('\uFEFF') ? 1 : 0;

  while (JSONC_TOKEN_RE.lastIndex < text.length) {
    const start = JSONC_TOKEN_RE.lastIndex;
    const match = JSONC_TOKEN_RE.exec(text);

    if (!match) return null;

    if (match[1]) tokens.push({ type: 'string', start, end: JSONC_TOKEN_RE.lastIndex });
    else if (match[2]) tokens.push({ type: match[2] as '{' | '}' | '[' | ']' | ':' | ',', start, end: JSONC_TOKEN_RE.lastIndex });
    else if (match[3]) tokens.push({ type: 'primitive', start, end: JSONC_TOKEN_RE.lastIndex });
  }

  return tokens;
}

export function parseJsonc(text: string): unknown {
  const tokens = tokenizeJsonc(text);

  if (!tokens) throw new SyntaxError('Invalid JSONC syntax');

  const parts: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    const nextType = tokens[i + 1]?.type;

    if (tok.type === ',' && (nextType === '}' || nextType === ']')) continue;

    parts.push(text.slice(tok.start, tok.end));
  }

  return JSON.parse(parts.join(' '));
}

function findMatchingClose({ tokens, openIndex }: { tokens: JsoncToken[]; openIndex: number }): number {
  const open = tokens[openIndex]?.type;
  const close = open === '{' ? '}' : open === '[' ? ']' : null;

  if (!close) return -1;

  for (let i = openIndex, depth = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!.type;

    if (t === open) depth += 1;
    else if (t === close && (depth -= 1) === 0) return i;
  }

  return -1;
}

function findObjectPropertyRange({
  text,
  tokens,
  openIndex,
  closeIndex,
  propertyName,
}: {
  text: string;
  tokens: JsoncToken[];
  openIndex: number;
  closeIndex: number;
  propertyName: string;
}): { openIndex: number; closeIndex: number } | null {
  for (let i = openIndex + 1, depth = 0; i < closeIndex; i += 1) {
    const t = tokens[i]!.type;

    if (t === '{' || t === '[') {
      depth += 1;
    } else if (t === '}' || t === ']') {
      depth -= 1;
    } else if (depth === 0 && t === 'string' && tokens[i + 1]?.type === ':') {
      let key: unknown;

      try {
        key = JSON.parse(text.slice(tokens[i]!.start, tokens[i]!.end));
      } catch {
        continue;
      }

      if (key === propertyName) {
        const valueIndex = i + 2;
        const valueClose = tokens[valueIndex]?.type === '{' ? findMatchingClose({ tokens, openIndex: valueIndex }) : -1;

        return valueClose === -1 ? null : { openIndex: valueIndex, closeIndex: valueClose };
      }
    }
  }

  return null;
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
  const indentUnit = /^([ \t]+)\S/m.exec(raw)?.[1] ?? '  ';
  const lineStart = (offset: number) => raw.lastIndexOf('\n', offset - 1) + 1;
  const lineIndent = (offset: number) => /^[ \t]*/.exec(raw.slice(lineStart(offset), offset))?.[0] ?? '';
  const objectIndent = lineIndent(openTok.start);
  const betweenBraces = raw.slice(openTok.end, closeTok.start);
  const isSingleLine = !/[\r\n]/.test(betweenBraces);
  const closeLineStart = lineStart(closeTok.start);
  const closeOnOwnLine = /^[ \t]*$/.test(raw.slice(closeLineStart, closeTok.start));

  const formatEntry = (baseIndent: string) =>
    entryLines
      .map(line => {
        const [, spaces = '', content = ''] = /^(\s*)(.*)$/.exec(line) ?? [];

        return `${baseIndent}${indentUnit.repeat(spaces.length / 2)}${content}`;
      })
      .join(eol);

  if (closeIndex === openIndex + 1) {
    const formatted = formatEntry(`${objectIndent}${indentUnit}`);

    if (isSingleLine && betweenBraces.trim().length === 0) {
      return `${raw.slice(0, openTok.end)}${eol}${formatted}${eol}${objectIndent}${raw.slice(closeTok.start)}`;
    }

    return closeOnOwnLine
      ? `${raw.slice(0, closeLineStart)}${formatted}${eol}${raw.slice(closeLineStart)}`
      : `${raw.slice(0, closeTok.start)}${eol}${formatted}${eol}${objectIndent}${raw.slice(closeTok.start)}`;
  }

  const lastTok = tokens[closeIndex - 1]!;
  const hasTrailingComma = lastTok.type === ',';

  if (isSingleLine) {
    return `${raw.slice(0, lastTok.end)}${hasTrailingComma ? ' ' : ', '}${singleLineEntry}${raw.slice(lastTok.end)}`;
  }

  const comma = hasTrailingComma ? '' : ',';
  const firstPropTok = tokens[openIndex + 1]!;
  const propIndent =
    lineStart(firstPropTok.start) > lineStart(openTok.start)
      ? lineIndent(firstPropTok.start)
      : `${objectIndent}${indentUnit}`;
  const formatted = formatEntry(propIndent);

  return closeOnOwnLine && closeLineStart > lastTok.end
    ? `${raw.slice(0, lastTok.end)}${comma}${raw.slice(lastTok.end, closeLineStart)}${formatted}${eol}${raw.slice(closeLineStart)}`
    : `${raw.slice(0, lastTok.end)}${comma}${raw.slice(lastTok.end, closeTok.start)}${eol}${formatted}${eol}${objectIndent}${raw.slice(closeTok.start)}`;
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
  const rel = relative(baseUrl ? resolve(cwd, baseUrl) : cwd, resolve(cwd, outDir))
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');

  if (!rel || rel === '.') return './*';

  return `${rel.startsWith('./') || rel.startsWith('../') ? rel : `./${rel}`}/*`;
}

export function detectProjectSetup(cwd: string = process.cwd()): DetectedProject {
  const absCwd = resolve(cwd);
  const pkgPath = join(absCwd, 'package.json');
  const hasPackageJson = existsSync(pkgPath);
  const hasTsConfig = existsSync(join(absCwd, TSCONFIG_FILE_NAME));
  const hasJsConfig = existsSync(join(absCwd, 'jsconfig.json'));
  const allDeps = new Set<string>();
  const iconPackages: string[] = [];

  if (hasPackageJson) {
    try {
      const raw: unknown = JSON.parse(readFileSync(pkgPath, 'utf8'));

      if (isObjectRecord(raw)) {
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
          const record = raw[field];

          if (isObjectRecord(record)) {
            for (const dep in record) {
              if (!allDeps.has(dep) && dep.startsWith('@iconify-json/')) {
                iconPackages.push(dep);
              }

              allDeps.add(dep);
            }
          }
        }
      }
    } catch {
      // Ignore malformed package.json during detection
    }
  }

  iconPackages.sort();

  const hasNext = allDeps.has('next') || CONFIG_EXTS.some(ext => existsSync(join(absCwd, `next.config.${ext}`)));
  const hasVite = allDeps.has('vite') || CONFIG_EXTS.some(ext => existsSync(join(absCwd, `vite.config.${ext}`)));

  return {
    cwd: absCwd,
    framework: hasNext ? 'next' : hasVite ? 'vite' : 'unknown',
    packageManager: LOCKFILES.find(([file]) => existsSync(join(absCwd, file)))?.[1] ?? 'npm',
    hasPackageJson,
    hasTsConfig,
    hasJsConfig,
    hasTypeScript: hasTsConfig || allDeps.has('typescript'),
    iconPackages,
    defaultSrc: !existsSync(join(absCwd, 'src')) && hasNext && existsSync(join(absCwd, 'app')) ? 'app' : 'src',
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
  const aliasKey = `${prefix.replace(/\/+$/, '')}/*`;
  const defaultTarget = computeAliasTarget({ cwd, outDir });
  const skip = ({ reason, aliasTarget = defaultTarget }: { reason: string; aliasTarget?: string }): TsConfigUpdateResult => ({
    status: 'skipped',
    path: tsconfigPath,
    aliasKey,
    aliasTarget,
    reason,
  });

  if (!existsSync(tsconfigPath)) {
    return { status: 'missing', path: tsconfigPath, aliasKey, aliasTarget: defaultTarget };
  }

  const raw = readFileSync(tsconfigPath, 'utf8');
  let parsed: unknown;

  try {
    parsed = parseJsonc(raw);
  } catch {
    return skip({ reason: 'Could not parse tsconfig.json' });
  }

  if (!isObjectRecord(parsed)) return skip({ reason: 'tsconfig.json root must be a JSON object' });

  const compilerOptions = isObjectRecord(parsed.compilerOptions) ? parsed.compilerOptions : undefined;
  const aliasTarget = computeAliasTarget({
    cwd,
    outDir,
    baseUrl: typeof compilerOptions?.baseUrl === 'string' ? compilerOptions.baseUrl : undefined,
  });

  if (isObjectRecord(compilerOptions?.paths) && Object.hasOwn(compilerOptions.paths, aliasKey)) {
    return { status: 'unchanged', path: tsconfigPath, aliasKey, aliasTarget };
  }

  const tokens = tokenizeJsonc(raw);
  const rootClose = tokens?.[0]?.type === '{' ? findMatchingClose({ tokens, openIndex: 0 }) : -1;

  if (!tokens || rootClose === -1) return skip({ reason: 'Could not locate root object in tsconfig.json', aliasTarget });

  const keyLit = JSON.stringify(aliasKey);
  const targetLit = JSON.stringify(aliasTarget);
  const compilerRange = findObjectPropertyRange({
    text: raw,
    tokens,
    openIndex: 0,
    closeIndex: rootClose,
    propertyName: 'compilerOptions',
  });

  if (!compilerRange && Object.hasOwn(parsed, 'compilerOptions')) {
    return skip({ reason: 'compilerOptions is not a JSON object', aliasTarget });
  }

  const pathsRange = compilerRange
    ? findObjectPropertyRange({
        text: raw,
        tokens,
        openIndex: compilerRange.openIndex,
        closeIndex: compilerRange.closeIndex,
        propertyName: 'paths',
      })
    : null;

  if (compilerRange && !pathsRange && compilerOptions && Object.hasOwn(compilerOptions, 'paths')) {
    return skip({ reason: 'compilerOptions.paths is not a JSON object', aliasTarget });
  }

  const edit = pathsRange
    ? {
        ...pathsRange,
        entryLines: [`${keyLit}: [${targetLit}]`],
        singleLineEntry: `${keyLit}: [${targetLit}]`,
      }
    : compilerRange
      ? {
          ...compilerRange,
          entryLines: ['"paths": {', `  ${keyLit}: [${targetLit}]`, '}'],
          singleLineEntry: `"paths": { ${keyLit}: [${targetLit}] }`,
        }
      : {
          openIndex: 0,
          closeIndex: rootClose,
          entryLines: ['"compilerOptions": {', '  "paths": {', `    ${keyLit}: [${targetLit}]`, '  }', '}'],
          singleLineEntry: `"compilerOptions": { "paths": { ${keyLit}: [${targetLit}] } }`,
        };

  const updated = insertPropertyIntoJsoncObject({ raw, tokens, ...edit });

  try {
    const verified = parseJsonc(updated);

    if (
      !isObjectRecord(verified) ||
      !isObjectRecord(verified.compilerOptions) ||
      !isObjectRecord(verified.compilerOptions.paths) ||
      !Array.isArray(verified.compilerOptions.paths[aliasKey])
    ) {
      return skip({ reason: 'Refused to write invalid tsconfig.json edit', aliasTarget });
    }
  } catch {
    return skip({ reason: 'Refused to write invalid tsconfig.json edit', aliasTarget });
  }

  writeFileSync(tsconfigPath, updated, 'utf8');

  return { status: 'updated', path: tsconfigPath, aliasKey, aliasTarget };
}

export function initProject(options: InitProjectOptions = {}): InitProjectResult {
  const cwd = resolve(options.cwd ?? process.cwd());
  const detected = detectProjectSetup(cwd);
  const configPath = join(cwd, CONFIG_FILE_NAME);
  const configExists = existsSync(configPath);
  const existing = configExists ? loadConfig(cwd) : {};

  const src = options.src ?? existing.src ?? detected.defaultSrc;
  const firstSrc = Array.isArray(src) ? (src[0] ?? 'src') : src;
  const outDir =
    options.outDir ?? existing.outDir ?? (firstSrc === 'src' ? 'src/icons' : `${firstSrc.replace(/\/+$/, '')}/icons`);
  const prefix = options.prefix ?? existing.prefix ?? '~icons';
  const format: IconFormat =
    options.format ?? existing.format ?? (!detected.hasTypeScript && detected.hasJsConfig ? 'jsx' : 'tsx');
  const dts = options.dts ?? existing.dts;

  const config: IconifyGenOptions = {
    src,
    outDir,
    prefix,
    format,
    ...(dts !== undefined && dts !== false ? { dts } : {}),
  };

  if (!configExists) {
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  }

  return {
    detected,
    config,
    configFile: { status: configExists ? 'exists' : 'created', path: configPath },
    tsconfig: updateTsConfigPaths({ tsconfigPath: join(cwd, TSCONFIG_FILE_NAME), cwd, prefix, outDir }),
  };
}

export function formatInitSummary(result: InitProjectResult): string {
  const { detected, config, configFile, tsconfig } = result;
  const tsconfigStatusLine: Record<TsConfigUpdateResult['status'], string> = {
    updated: `  + Updated ${TSCONFIG_FILE_NAME} paths ("${tsconfig.aliasKey}": ["${tsconfig.aliasTarget}"])`,
    unchanged: `  = ${TSCONFIG_FILE_NAME} already maps "${tsconfig.aliasKey}"`,
    skipped: `  ! Skipped ${TSCONFIG_FILE_NAME} (${tsconfig.reason ?? 'manual update required'})`,
    missing: `  - No ${TSCONFIG_FILE_NAME} found (skipped path alias setup)`,
  };

  const nextSteps: string[] = [];
  let step = 1;

  if (detected.iconPackages.length === 0) {
    nextSteps.push(
      `  ${step++}. Install an icon set (or enable "fetch": true): ${INSTALL_CMD[detected.packageManager]} @iconify-json/mdi`,
    );
  }

  if (detected.framework === 'next') {
    nextSteps.push(
      `  ${step++}. Wrap your Next.js config in next.config.ts:\n\n     import { withIconifyGen } from 'iconify-gen/next';\n\n     export default withIconifyGen({\n       // your Next.js config\n     });\n`,
    );
  } else if (detected.framework === 'vite') {
    nextSteps.push(
      `  ${step++}. Add the Vite plugin in vite.config.ts:\n\n     import iconifyGen from 'iconify-gen/vite';\n     import { defineConfig } from 'vite';\n\n     export default defineConfig({\n       plugins: [iconifyGen()],\n     });\n`,
    );
  } else {
    nextSteps.push(`  ${step++}. Run "npx iconify-gen" (or "npx iconify-gen --watch" in dev).`);
  }

  const prefix = (config.prefix ?? '~icons').replace(/\/+$/, '');
  const sampleSet = detected.iconPackages[0]?.replace(/^@iconify-json\//, '') ?? 'mdi';
  nextSteps.push(`  ${step++}. Import any icon in your components:\n     import HomeIcon from '${prefix}/${sampleSet}/home';`);

  return [
    'iconify-gen init',
    '',
    'Detected:',
    `  Framework:     ${FRAMEWORK_LABELS[detected.framework]}`,
    `  Icon packages: ${detected.iconPackages.length > 0 ? detected.iconPackages.join(', ') : 'none installed'}`,
    `  tsconfig.json: ${detected.hasTsConfig ? 'found' : 'not found'}`,
    '',
    'Configured:',
    configFile.status === 'created' ? `  + Created ${CONFIG_FILE_NAME}` : `  = Kept existing ${CONFIG_FILE_NAME}`,
    tsconfigStatusLine[tsconfig.status],
    '',
    'Next steps:',
    ...nextSteps,
  ].join('\n');
}
