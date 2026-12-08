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
