import { dirname, join, relative } from 'node:path';
import { convertSvgBodyToJsx, scopeRawSvgIds } from './svgToJsx.js';
import type { IconFormat, IconRef, RenderMode } from './types.js';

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

function buildReactImport({ format, hasIds }: { format: IconFormat; hasIds: boolean }): string {
  if (format === 'tsx') {
    return hasIds
      ? "import { useId, type SVGProps } from 'react';\n\n"
      : "import type { SVGProps } from 'react';\n\n";
  }

  return hasIds ? "import { useId } from 'react';\n\n" : '';
}

export function renderIconFile({
  ref,
  body,
  viewBox,
  format,
  renderMode,
  header,
}: {
  ref: IconRef;
  body: string;
  viewBox: string;
  format: IconFormat;
  renderMode: RenderMode;
  header: string;
}): string {
  const component = toComponentName(ref.name);
  const propsSignature = format === 'tsx' ? 'props: SVGProps<SVGSVGElement>' : 'props';

  if (renderMode === 'raw') {
    const { htmlExpr, hasIds } = scopeRawSvgIds(body);
    const reactImport = buildReactImport({ format, hasIds });
    const idHook = hasIds ? '  const id = useId();\n\n' : '';

    return `${header}
${reactImport}export default function ${component}(${propsSignature}) {
${idHook}  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="1em"
      height="1em"
      viewBox=${JSON.stringify(viewBox)}
      {...props}
      dangerouslySetInnerHTML={{ __html: ${htmlExpr} }}
    />
  );
}

${component}.displayName = ${JSON.stringify(`${ref.set}:${ref.name}`)};
`;
  }

  const { jsx: jsxBody, hasIds } = convertSvgBodyToJsx(body);
  const reactImport = buildReactImport({ format, hasIds });
  const idHook = hasIds ? '  const id = useId();\n\n' : '';

  return `${header}
${reactImport}export default function ${component}(${propsSignature}) {
${idHook}  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox=${JSON.stringify(viewBox)} {...props}>
      ${jsxBody}
    </svg>
  );
}

${component}.displayName = ${JSON.stringify(`${ref.set}:${ref.name}`)};
`;
}

const BARREL_RESERVED_EXPORTS = new Set(['icons', 'getIcon', 'IconName']);

function isTypeScriptBarrel(barrelPath: string, format: IconFormat): boolean {
  const lower = barrelPath.toLowerCase();

  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return true;
  }

  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return false;
  }

  return format === 'tsx';
}

function toPosixRelativeImport(fromDir: string, targetPathWithoutExt: string): string {
  const rel = relative(fromDir, targetPathWithoutExt).replace(/\\/g, '/');

  if (rel.startsWith('./') || rel.startsWith('../')) return rel;

  return `./${rel}`;
}

function allocateBarrelIdentifier(ref: IconRef, used: Set<string>): string {
  const base = toComponentName(`${ref.set}-${ref.name}`);

  if (!used.has(base)) {
    used.add(base);

    return base;
  }

  let suffix = 2;

  while (used.has(`${base}_${suffix}`)) {
    suffix += 1;
  }

  const unique = `${base}_${suffix}`;
  used.add(unique);

  return unique;
}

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
  const isTs = isTypeScriptBarrel(barrelPath, format);
  const sortedRefs = [...refs].sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));

  if (sortedRefs.length === 0) {
    if (isTs) {
      return `${header}
export const icons = {} as const;

export type IconName = keyof typeof icons;

export function getIcon<K extends IconName>(name: K): (typeof icons)[K] {
  return icons[name];
}
`;
    }

    return `${header}
export const icons = {};

export function getIcon(name) {
  return icons[name];
}
`;
  }

  const fromDir = dirname(barrelPath);
  const usedNames = new Set(BARREL_RESERVED_EXPORTS);
  const entries = sortedRefs.map(ref => {
    const identifier = allocateBarrelIdentifier(ref, usedNames);
    const importPath = toPosixRelativeImport(fromDir, join(outDir, ref.set, ref.name));
    const key = `${ref.set}:${ref.name}`;

    return { identifier, importPath, key };
  });

  const imports = entries.map(entry => `import ${entry.identifier} from '${entry.importPath}';`).join('\n');
  const namedExports = entries.map(entry => entry.identifier).join(', ');
  const mapEntries = entries.map(entry => `  '${entry.key}': ${entry.identifier},`).join('\n');

  if (isTs) {
    return `${header}
${imports}

export { ${namedExports} };

export const icons = {
${mapEntries}
} as const;

export type IconName = keyof typeof icons;

export function getIcon<K extends IconName>(name: K): (typeof icons)[K] {
  return icons[name];
}
`;
  }

  return `${header}
${imports}

export { ${namedExports} };

export const icons = {
${mapEntries}
};

export function getIcon(name) {
  return icons[name];
}
`;
}
