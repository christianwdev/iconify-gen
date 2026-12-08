const SVG_ATTR_MAP: Record<string, string> = {
  class: 'className',
  for: 'htmlFor',
  'xlink:href': 'xlinkHref',
  'xlink:actuate': 'xlinkActuate',
  'xlink:arcrole': 'xlinkArcrole',
  'xlink:role': 'xlinkRole',
  'xlink:show': 'xlinkShow',
  'xlink:title': 'xlinkTitle',
  'xlink:type': 'xlinkType',
  'xml:base': 'xmlBase',
  'xml:lang': 'xmlLang',
  'xml:space': 'xmlSpace',
  'xmlns:xlink': 'xmlnsXlink',
  tabindex: 'tabIndex',
};

function toCamelCase(input: string): string {
  return input.replace(/-([a-z0-9])/gi, (_, char: string) => char.toUpperCase());
}

function convertStyleAttribute(rawStyle: string): string {
  const entries: string[] = [];

  for (const declaration of rawStyle.split(';')) {
    const colon = declaration.indexOf(':');

    if (colon === -1) continue;

    const rawProp = declaration.slice(0, colon).trim();
    const rawVal = declaration.slice(colon + 1).trim();

    if (!rawProp || !rawVal) continue;

    const prop = rawProp.startsWith('--') ? JSON.stringify(rawProp) : toCamelCase(rawProp);
    entries.push(`${prop}: ${JSON.stringify(rawVal)}`);
  }

  return `style={{ ${entries.join(', ')} }}`;
}

function convertSvgAttributeName(name: string): string {
  const mapped = SVG_ATTR_MAP[name];

  if (mapped) return mapped;

  if (name.startsWith('data-') || name.startsWith('aria-')) return name;

  if (name.includes('-')) return toCamelCase(name);

  if (name.includes(':')) {
    return name.replace(/:([a-z])/gi, (_, char: string) => char.toUpperCase());
  }

  return name;
}

export function svgBodyToJsx(body: string): string {
  const withoutComments = body.replace(/<!--[\s\S]*?-->/g, '');

  return withoutComments.replace(/<([a-zA-Z][\w:-]*)(\s[^<>]*?)?(\s*\/?)>/g, (_full, tag: string, rawAttrs: string | undefined, closing: string) => {
    if (!rawAttrs) return `<${tag}${closing}>`;

    const convertedAttrs = rawAttrs.replace(
      /\s([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      (_attrMatch, attrName: string, doubleQuoted: string | undefined, singleQuoted: string | undefined) => {
        const value = doubleQuoted ?? singleQuoted ?? '';

        if (attrName === 'style') {
          return ` ${convertStyleAttribute(value)}`;
        }

        return ` ${convertSvgAttributeName(attrName)}=${JSON.stringify(value)}`;
      },
    );

    return `<${tag}${convertedAttrs}${closing}>`;
  });
}
