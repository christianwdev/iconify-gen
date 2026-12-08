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

function escapeSingleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function renderAmbientIconModule(specifier: string): string {
  return [
    `declare module '${escapeSingleQuoted(specifier)}' {`,
    "  import type { ComponentType, SVGProps } from 'react';",
    '  const Icon: ComponentType<SVGProps<SVGSVGElement>>;',
    '  export default Icon;',
    '}',
  ].join('\n');
}

export function renderDtsFile({
  refs,
  prefix,
  header,
}: {
  refs: readonly IconRef[];
  prefix: string;
  header: string;
}): string {
  const normalizedPrefix = prefix.replace(/\/+$/, '');
  const seen = new Set<string>();
  const uniqueRefs: IconRef[] = [];

  for (const ref of refs) {
    const key = `${ref.set}/${ref.name}`;

    if (seen.has(key)) continue;

    seen.add(key);
    uniqueRefs.push(ref);
  }

  uniqueRefs.sort((a, b) => a.set.localeCompare(b.set) || a.name.localeCompare(b.name));

  const blocks = uniqueRefs.map(ref => renderAmbientIconModule(`${normalizedPrefix}/${ref.set}/${ref.name}`));
  blocks.push(renderAmbientIconModule(`${normalizedPrefix}/*`));

  return `${header}\n\n${blocks.join('\n\n')}\n`;
}
