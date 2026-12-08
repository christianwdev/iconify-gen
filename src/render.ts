import { svgBodyToJsx } from './svgToJsx.js';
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
  const typeImport = format === 'tsx' ? "import type { SVGProps } from 'react';\n\n" : '';
  const propsSignature = format === 'tsx' ? 'props: SVGProps<SVGSVGElement>' : 'props';

  if (renderMode === 'raw') {
    return `${header}
${typeImport}export default function ${component}(${propsSignature}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="1em"
      height="1em"
      viewBox=${JSON.stringify(viewBox)}
      {...props}
      dangerouslySetInnerHTML={{ __html: ${JSON.stringify(body)} }}
    />
  );
}

${component}.displayName = ${JSON.stringify(`${ref.set}:${ref.name}`)};
`;
  }

  const jsxBody = svgBodyToJsx(body);

  return `${header}
${typeImport}export default function ${component}(${propsSignature}) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox=${JSON.stringify(viewBox)} {...props}>
      ${jsxBody}
    </svg>
  );
}

${component}.displayName = ${JSON.stringify(`${ref.set}:${ref.name}`)};
`;
}
