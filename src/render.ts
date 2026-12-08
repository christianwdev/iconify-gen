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
  const valueImports: string[] = [];

  if (forwardRef) valueImports.push('forwardRef');
  if (hasIds) valueImports.push('useId');

  if (format === 'tsx') {
    if (valueImports.length === 0) {
      return "import type { SVGProps } from 'react';\n\n";
    }

    return `import { ${valueImports.join(', ')}, type SVGProps } from 'react';\n\n`;
  }

  return valueImports.length > 0 ? `import { ${valueImports.join(', ')} } from 'react';\n\n` : '';
}

function formatSvgProp(name: string, value: string | number | boolean): string {
  if (!VALID_JSX_ATTR_NAME.test(name) || DISALLOWED_DEFAULT_PROPS.has(name)) {
    throw new Error(`Invalid defaultProps attribute name "${name}".`);
  }

  if (typeof value === 'string') {
    return `${name}=${JSON.stringify(value)}`;
  }

  if (typeof value === 'boolean') {
    return `${name}={${value}}`;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return `${name}={${value}}`;
  }

  throw new Error(`Invalid defaultProps value for "${name}": expected a string, boolean, or finite number.`);
}

function buildSvgAttributes({
  width,
  height,
  viewBox,
  defaultProps,
}: {
  width: string;
  height: string;
  viewBox: string;
  defaultProps?: DefaultSvgProps;
}): string[] {
  const baseEntries: Array<[string, string | number | boolean]> = [
    ['xmlns', 'http://www.w3.org/2000/svg'],
    ['width', width],
    ['height', height],
    ['viewBox', viewBox],
  ];
  const baseMap = new Map<string, string | number | boolean>(baseEntries);
  const extraEntries: Array<[string, string | number | boolean]> = [];

  if (defaultProps) {
    for (const [key, value] of Object.entries(defaultProps)) {
      if (baseMap.has(key)) {
        baseMap.set(key, value);
      } else {
        extraEntries.push([key, value]);
      }
    }
  }

  return [...baseMap.entries(), ...extraEntries].map(([name, value]) => formatSvgProp(name, value));
}

function wrapComponent({
  header,
  reactImport,
  component,
  displayName,
  format,
  forwardRef,
  idHook,
  jsxElement,
}: {
  header: string;
  reactImport: string;
  component: string;
  displayName: string;
  format: IconFormat;
  forwardRef: boolean;
  idHook: string;
  jsxElement: string;
}): string {
  if (forwardRef) {
    const forwardRefOpen =
      format === 'tsx'
        ? `const ${component} = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>((props, ref) => {`
        : `const ${component} = forwardRef((props, ref) => {`;

    return `${header}
${reactImport}${forwardRefOpen}
${idHook}  return (
${jsxElement}
  );
});

${component}.displayName = ${JSON.stringify(displayName)};

export default ${component};
`;
  }

  const propsSignature = format === 'tsx' ? 'props: SVGProps<SVGSVGElement>' : 'props';

  return `${header}
${reactImport}export default function ${component}(${propsSignature}) {
${idHook}  return (
${jsxElement}
  );
}

${component}.displayName = ${JSON.stringify(displayName)};
`;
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
  const displayName = `${ref.set}:${ref.name}`;
  const svgAttrs = buildSvgAttributes({ width, height, viewBox, defaultProps });

  if (renderMode === 'raw') {
    const { htmlExpr, hasIds } = scopeRawSvgIds(body);
    const reactImport = buildReactImport({ format, hasIds, forwardRef });
    const idHook = hasIds ? '  const id = useId();\n\n' : '';
    const rawAttrs = [
      ...svgAttrs,
      '{...props}',
      ...(forwardRef ? ['ref={ref}'] : []),
      `dangerouslySetInnerHTML={{ __html: ${htmlExpr} }}`,
    ];
    const jsxElement = `    <svg\n${rawAttrs.map(attr => `      ${attr}`).join('\n')}\n    />`;

    return wrapComponent({
      header,
      reactImport,
      component,
      displayName,
      format,
      forwardRef,
      idHook,
      jsxElement,
    });
  }

  const { jsx: jsxBody, hasIds } = convertSvgBodyToJsx(body);
  const reactImport = buildReactImport({ format, hasIds, forwardRef });
  const idHook = hasIds ? '  const id = useId();\n\n' : '';
  const openAttrs = [...svgAttrs, '{...props}', ...(forwardRef ? ['ref={ref}'] : [])].join(' ');
  const jsxElement = `    <svg ${openAttrs}>\n      ${jsxBody}\n    </svg>`;

  return wrapComponent({
    header,
    reactImport,
    component,
    displayName,
    format,
    forwardRef,
    idHook,
    jsxElement,
  });
}
