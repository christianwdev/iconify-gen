import { dirname, join, relative } from 'node:path';
import { convertSvgBodyToJsx, scopeRawSvgIds } from './svgToJsx.js';
import type { DefaultSvgProps, IconFormat, IconRef, RenderMode } from './types.js';

const VALID_JSX_ATTR_NAME = /^[a-zA-Z_][\w:-]*$/;
const DISALLOWED_DEFAULT_PROPS = new Set(['ref', 'dangerouslySetInnerHTML']);

const RESERVED_IDENTIFIERS = new Set([
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

export function toComponentName(iconName: string): string {
  const pascal = iconName
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

  if (!pascal) return 'Icon';

  if (/^[0-9]/.test(pascal) || RESERVED_IDENTIFIERS.has(pascal.toLowerCase())) {
    return `Icon${pascal}`;
  }

  return pascal;
}

function buildReactImport({
  format,
  hasIds,
  forwardRef,
}: {
  format: IconFormat;
  hasIds: boolean;
  forwardRef: boolean;
}): string {
  const specifiers: string[] = [];

  if (forwardRef) specifiers.push('forwardRef');
  if (hasIds) specifiers.push('useId');
  if (format === 'tsx') specifiers.push('type SVGProps');

  if (specifiers.length === 0) return '';

  if (specifiers.length === 1 && specifiers[0] === 'type SVGProps') {
    return "import type { SVGProps } from 'react';\n\n";
  }

  return `import { ${specifiers.join(', ')} } from 'react';\n\n`;
}

function formatSvgProp({ name, value }: { name: string; value: string | number | boolean }): string {
  if (!VALID_JSX_ATTR_NAME.test(name) || DISALLOWED_DEFAULT_PROPS.has(name)) {
    throw new Error(`Invalid defaultProps attribute name "${name}".`);
  }

  if (typeof value === 'string') return `${name}=${JSON.stringify(value)}`;

  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
    return `${name}={${value}}`;
  }

  throw new Error(`Invalid defaultProps value for "${name}": expected a string, boolean, or finite number.`);
}

export function renderIconFile({
  ref,
  body,
  viewBox,
  width = '1em',
  height = '1em',
  format,
  renderMode,
  header,
  defaultProps,
  forwardRef = false,
}: {
  ref: IconRef;
  body: string;
  viewBox: string;
  width?: string;
  height?: string;
  format: IconFormat;
  renderMode: RenderMode;
  header: string;
  defaultProps?: DefaultSvgProps;
  forwardRef?: boolean;
}): string {
  const component = toComponentName(ref.name);
  const svgAttrs: string[] = [];
  const mergedProps: DefaultSvgProps = {
    xmlns: 'http://www.w3.org/2000/svg',
    width,
    height,
    viewBox,
    ...defaultProps,
  };

  for (const [name, value] of Object.entries(mergedProps)) {
    svgAttrs.push(formatSvgProp({ name, value }));
  }

  svgAttrs.push('{...props}');
  if (forwardRef) svgAttrs.push('ref={ref}');

  let hasIds: boolean;
  let jsxElement: string;

  if (renderMode === 'raw') {
    const raw = scopeRawSvgIds(body);
    hasIds = raw.hasIds;
    svgAttrs.push(`dangerouslySetInnerHTML={{ __html: ${raw.htmlExpr} }}`);
    jsxElement = `    <svg\n      ${svgAttrs.join('\n      ')}\n    />`;
  } else {
    const converted = convertSvgBodyToJsx(body);
    hasIds = converted.hasIds;
    jsxElement = `    <svg ${svgAttrs.join(' ')}>\n      ${converted.jsx}\n    </svg>`;
  }

  const reactImport = buildReactImport({ format, hasIds, forwardRef });
  const idHook = hasIds ? '  const id = useId();\n\n' : '';
  const opening = forwardRef
    ? `const ${component} = forwardRef${format === 'tsx' ? '<SVGSVGElement, SVGProps<SVGSVGElement>>' : ''}((props, ref) => {`
    : `export default function ${component}(${format === 'tsx' ? 'props: SVGProps<SVGSVGElement>' : 'props'}) {`;
  const closing = forwardRef ? '});' : '}';
  const exportFooter = forwardRef ? `\nexport default ${component};\n` : '';

  return `${header}\n${reactImport}${opening}\n${idHook}  return (\n${jsxElement}\n  );\n${closing}\n\n${component}.displayName = ${JSON.stringify(`${ref.set}:${ref.name}`)};\n${exportFooter}`;
}

const BARREL_RESERVED_EXPORTS = new Set(['icons', 'getIcon', 'IconName']);

export function renderBarrelFile({
  refs,
  outDir,
  barrelPath,
  format,
  header,
}: {
  refs: readonly IconRef[];
  outDir: string;
  barrelPath: string;
  format: IconFormat;
  header: string;
}): string {
  const ext = barrelPath.toLowerCase();
  const isTs = /\.[mc]?tsx?$/.test(ext) || (!/\.[mc]?jsx?$/.test(ext) && format === 'tsx');
  const fromDir = dirname(barrelPath);
  const usedNames = new Set(BARREL_RESERVED_EXPORTS);

  const sorted = [...refs].sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));
  const imports: string[] = [];
  const names: string[] = [];
  const mapLines: string[] = [];

  for (const ref of sorted) {
    const base = toComponentName(`${ref.set}-${ref.name}`);
    let identifier = base;

    for (let suffix = 2; usedNames.has(identifier); suffix += 1) {
      identifier = `${base}_${suffix}`;
    }

    usedNames.add(identifier);

    const rel = relative(fromDir, join(outDir, ref.set, ref.name)).replace(/\\/g, '/');
    const importPath = /^\.\.?\//.test(rel) ? rel : `./${rel}`;

    imports.push(`import ${identifier} from '${importPath}';`);
    names.push(identifier);
    mapLines.push(`  '${ref.set}:${ref.name}': ${identifier},`);
  }

  const importsBlock = imports.length > 0 ? `${imports.join('\n')}\n\nexport { ${names.join(', ')} };\n\n` : '';
  const mapBody = mapLines.length > 0 ? `{\n${mapLines.join('\n')}\n}` : '{}';
  const tail = isTs
    ? ` as const;\n\nexport type IconName = keyof typeof icons;\n\nexport function getIcon<K extends IconName>(name: K): (typeof icons)[K] {\n  return icons[name];\n}\n`
    : `;\n\nexport function getIcon(name) {\n  return icons[name];\n}\n`;

  return `${header}\n${importsBlock}export const icons = ${mapBody}${tail}`;
}

const DTS_MODULE_BODY =
  "  import type { ComponentType, SVGProps } from 'react';\n  const Icon: ComponentType<SVGProps<SVGSVGElement>>;\n  export default Icon;";

export function renderDtsFile({
  refs,
  prefix,
  header,
}: {
  refs: readonly IconRef[];
  prefix: string;
  header: string;
}): string {
  const esc = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const base = esc(prefix.replace(/\/+$/, ''));
  const seen = new Set<string>();
  const unique: IconRef[] = [];

  for (const ref of refs) {
    const key = `${ref.set}/${ref.name}`;

    if (seen.has(key)) continue;

    seen.add(key);
    unique.push(ref);
  }

  unique.sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));

  const blocks: string[] = [];

  for (const ref of unique) {
    blocks.push(`declare module '${base}/${esc(ref.set)}/${esc(ref.name)}' {\n${DTS_MODULE_BODY}\n}`);
  }

  blocks.push(`declare module '${base}/*' {\n${DTS_MODULE_BODY}\n}`);

  return `${header}\n\n${blocks.join('\n\n')}\n`;
}
