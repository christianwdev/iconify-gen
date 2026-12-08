const SVG_ATTR_MAP: Record<string, string> = {
  class: 'className',
  crossorigin: 'crossOrigin',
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

const TAG_REGEX = /<([a-zA-Z][\w:-]*)(\s[^<>]*?)?(\s*\/?)>/g;
const ATTR_REGEX = /\s([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const URL_REF_REGEX = /url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g;
const STYLE_TAG_REGEX = /<style(\s[^<>]*?)?>([\s\S]*?)<\/style>/gi;
const COMMENT_REGEX = /<!--[\s\S]*?-->/g;
const CSS_PAINT_DECL_REGEX = /(^|[;{\s])(fill|stroke)(\s*:\s*)([^;{}]+)/gi;
const HEX_COLOR_REGEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC_COLOR_REGEX = /^(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch|color)\([^)]*\)$/i;
const NAMED_COLOR_REGEX = /^[a-z]+$/i;
const IMPORTANT_SUFFIX_REGEX = /\s+!important$/i;
const PRESERVED_PAINT_KEYWORDS = new Set([
  'none',
  'transparent',
  'inherit',
  'currentcolor',
  'initial',
  'unset',
  'revert',
  'revert-layer',
  'context-fill',
  'context-stroke',
  'freeze',
  'remove',
]);

export type SvgToJsxOptions = {
  scopeIds?: boolean;
  idVar?: string;
};

export type SvgToJsxResult = {
  jsx: string;
  hasIds: boolean;
  ids: string[];
};

function toCamelCase(input: string): string {
  return input.replace(/-([a-z0-9])/gi, (_, char: string) => char.toUpperCase());
}

function escapeTemplateLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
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

export function extractSvgIds(body: string): string[] {
  if (!body.includes('id')) return [];

  const withoutComments = body.includes('<!--') ? body.replace(/<!--[\s\S]*?-->/g, '') : body;
  const withoutStyleContent =
    withoutComments.includes('<style') || withoutComments.includes('<STYLE')
      ? withoutComments.replace(STYLE_TAG_REGEX, (_full, attrs: string | undefined) => `<style${attrs ?? ''}></style>`)
      : withoutComments;
  const ids = new Set<string>();

  TAG_REGEX.lastIndex = 0;

  let tagMatch: RegExpExecArray | null;

  while ((tagMatch = TAG_REGEX.exec(withoutStyleContent))) {
    const rawAttrs = tagMatch[2];

    if (!rawAttrs) continue;

    ATTR_REGEX.lastIndex = 0;

    let attrMatch: RegExpExecArray | null;

    while ((attrMatch = ATTR_REGEX.exec(rawAttrs))) {
      const attrName = attrMatch[1];
      const value = attrMatch[2] ?? attrMatch[3] ?? '';

      if (attrName === 'id' && value.length > 0) {
        ids.add(value);
      }
    }
  }

  return [...ids];
}

function rewriteUrlRefsToTemplate(
  value: string,
  definedIds: Set<string>,
  idVar: string,
): { template: string; changed: boolean } {
  URL_REF_REGEX.lastIndex = 0;

  let changed = false;
  let lastIndex = 0;
  let out = '';
  let match: RegExpExecArray | null;

  while ((match = URL_REF_REGEX.exec(value))) {
    const refId = match[2] ?? '';

    if (!definedIds.has(refId)) continue;

    changed = true;
    out += escapeTemplateLiteral(value.slice(lastIndex, match.index));
    out += `url(#\${${idVar}}-${escapeTemplateLiteral(refId)})`;
    lastIndex = match.index + match[0].length;
  }

  if (!changed) return { template: '', changed: false };

  out += escapeTemplateLiteral(value.slice(lastIndex));

  return { template: `\`${out}\``, changed: true };
}

function convertStyleAttribute(rawStyle: string, definedIds: Set<string>, idVar: string): string {
  const entries: string[] = [];

  for (const declaration of rawStyle.split(';')) {
    const colon = declaration.indexOf(':');

    if (colon === -1) continue;

    const rawProp = declaration.slice(0, colon).trim();
    const rawVal = declaration.slice(colon + 1).trim();

    if (!rawProp || !rawVal) continue;

    const prop = rawProp.startsWith('--') ? JSON.stringify(rawProp) : toCamelCase(rawProp);

    if (definedIds.size > 0 && rawVal.includes('url(')) {
      const rewritten = rewriteUrlRefsToTemplate(rawVal, definedIds, idVar);

      if (rewritten.changed) {
        entries.push(`${prop}: ${rewritten.template}`);
        continue;
      }
    }

    entries.push(`${prop}: ${JSON.stringify(rawVal)}`);
  }

  if (entries.length === 0) return '';

  return ` style={{ ${entries.join(', ')} }}`;
}

function convertAttributesToJsx(rawAttrs: string, definedIds: Set<string>, idVar: string): string {
  return rawAttrs.replace(
    ATTR_REGEX,
    (_attrMatch, attrName: string, doubleQuoted: string | undefined, singleQuoted: string | undefined) => {
      const value = doubleQuoted ?? singleQuoted ?? '';

      if (attrName === 'style') {
        return convertStyleAttribute(value, definedIds, idVar);
      }

      const jsxAttrName = convertSvgAttributeName(attrName);

      if (definedIds.size > 0) {
        if (attrName === 'id' && definedIds.has(value)) {
          return ` id={\`\${${idVar}}-${escapeTemplateLiteral(value)}\`}`;
        }

        if ((jsxAttrName === 'href' || jsxAttrName === 'xlinkHref') && value.startsWith('#')) {
          const refId = value.slice(1);

          if (definedIds.has(refId)) {
            return ` ${jsxAttrName}={\`#\${${idVar}}-${escapeTemplateLiteral(refId)}\`}`;
          }
        }

        if (value.includes('url(')) {
          const rewritten = rewriteUrlRefsToTemplate(value, definedIds, idVar);

          if (rewritten.changed) {
            return ` ${jsxAttrName}={${rewritten.template}}`;
          }
        }
      }

      return ` ${jsxAttrName}=${JSON.stringify(value)}`;
    },
  );
}

export function convertSvgBodyToJsx(body: string, options: SvgToJsxOptions = {}): SvgToJsxResult {
  const scopeIds = options.scopeIds ?? true;
  const idVar = options.idVar ?? 'id';
  const withoutComments = body.includes('<!--') ? body.replace(/<!--[\s\S]*?-->/g, '') : body;
  const ids = scopeIds ? extractSvgIds(withoutComments) : [];
  const definedIds = new Set(ids);

  const hasStyleTag = withoutComments.includes('<style') || withoutComments.includes('<STYLE');
  const stylePlaceholders: string[] = [];
  const withStylePlaceholders = hasStyleTag
    ? withoutComments.replace(
        STYLE_TAG_REGEX,
        (_full, rawAttrs: string | undefined, cssContent: string) => {
          const convertedAttrs = rawAttrs ? convertAttributesToJsx(rawAttrs, definedIds, idVar) : '';
          let contentExpr = JSON.stringify(cssContent);

          if (definedIds.size > 0 && cssContent.includes('url(')) {
            const rewritten = rewriteUrlRefsToTemplate(cssContent, definedIds, idVar);

            if (rewritten.changed) {
              contentExpr = rewritten.template;
            }
          }

          const placeholder = `__ICONIFY_GEN_STYLE_${stylePlaceholders.length}__`;
          stylePlaceholders.push(`<style${convertedAttrs}>{${contentExpr}}</style>`);

          return placeholder;
        },
      )
    : withoutComments;

  const convertedTags = withStylePlaceholders.replace(
    TAG_REGEX,
    (_full, tag: string, rawAttrs: string | undefined, closing: string) => {
      if (!rawAttrs) return `<${tag}${closing}>`;

      const convertedAttrs = convertAttributesToJsx(rawAttrs, definedIds, idVar);

      return `<${tag}${convertedAttrs}${closing}>`;
    },
  );

  const jsx =
    stylePlaceholders.length === 0
      ? convertedTags
      : convertedTags.replace(/__ICONIFY_GEN_STYLE_(\d+)__/g, (_match, index: string) => {
          return stylePlaceholders[Number(index)] ?? '';
        });

  return {
    jsx,
    hasIds: ids.length > 0,
    ids,
  };
}

export function svgBodyToJsx(body: string, options?: SvgToJsxOptions): string {
  return convertSvgBodyToJsx(body, options).jsx;
}

function scopeUrlRefsForRawTemplate(value: string, definedIds: Set<string>, idVar: string): string {
  URL_REF_REGEX.lastIndex = 0;

  let lastIndex = 0;
  let out = '';
  let match: RegExpExecArray | null;

  while ((match = URL_REF_REGEX.exec(value))) {
    const refId = match[2] ?? '';

    if (!definedIds.has(refId)) continue;

    out += escapeTemplateLiteral(value.slice(lastIndex, match.index));
    out += `url(#\${${idVar}}-${escapeTemplateLiteral(refId)})`;
    lastIndex = match.index + match[0].length;
  }

  out += escapeTemplateLiteral(value.slice(lastIndex));

  return out;
}

export function scopeRawSvgIds(body: string, idVar = 'id'): { htmlExpr: string; hasIds: boolean; ids: string[] } {
  const ids = extractSvgIds(body);

  if (ids.length === 0) {
    return {
      htmlExpr: JSON.stringify(body),
      hasIds: false,
      ids,
    };
  }

  const definedIds = new Set(ids);
  const stylePlaceholders: string[] = [];

  const withStylePlaceholders = body.replace(
    STYLE_TAG_REGEX,
    (_full, rawAttrs: string | undefined, cssContent: string) => {
      const attrsPart = rawAttrs ? escapeTemplateLiteral(rawAttrs) : '';
      const scopedCss = scopeUrlRefsForRawTemplate(cssContent, definedIds, idVar);
      const placeholder = `__ICONIFY_GEN_RAW_STYLE_${stylePlaceholders.length}__`;
      stylePlaceholders.push(`<style${attrsPart}>${scopedCss}</style>`);

      return placeholder;
    },
  );

  let out = '';
  let lastIndex = 0;
  TAG_REGEX.lastIndex = 0;

  let tagMatch: RegExpExecArray | null;

  while ((tagMatch = TAG_REGEX.exec(withStylePlaceholders))) {
    out += escapeTemplateLiteral(withStylePlaceholders.slice(lastIndex, tagMatch.index));

    const tag = tagMatch[1] ?? '';
    const rawAttrs = tagMatch[2];
    const closing = tagMatch[3] ?? '';

    if (!rawAttrs) {
      out += escapeTemplateLiteral(tagMatch[0]);
    } else {
      let attrsOut = '';
      let attrLastIndex = 0;
      ATTR_REGEX.lastIndex = 0;

      let attrMatch: RegExpExecArray | null;

      while ((attrMatch = ATTR_REGEX.exec(rawAttrs))) {
        attrsOut += escapeTemplateLiteral(rawAttrs.slice(attrLastIndex, attrMatch.index));

        const attrName = attrMatch[1] ?? '';
        const quote = attrMatch[2] !== undefined ? '"' : "'";
        const value = attrMatch[2] ?? attrMatch[3] ?? '';

        if (attrName === 'id' && definedIds.has(value)) {
          attrsOut += ` id=${quote}\${${idVar}}-${escapeTemplateLiteral(value)}${quote}`;
        } else if ((attrName === 'href' || attrName === 'xlink:href') && value.startsWith('#') && definedIds.has(value.slice(1))) {
          attrsOut += ` ${escapeTemplateLiteral(attrName)}=${quote}#\${${idVar}}-${escapeTemplateLiteral(value.slice(1))}${quote}`;
        } else if (value.includes('url(')) {
          attrsOut += ` ${escapeTemplateLiteral(attrName)}=${quote}${scopeUrlRefsForRawTemplate(value, definedIds, idVar)}${quote}`;
        } else {
          attrsOut += escapeTemplateLiteral(attrMatch[0]);
        }

        attrLastIndex = attrMatch.index + attrMatch[0].length;
      }

      attrsOut += escapeTemplateLiteral(rawAttrs.slice(attrLastIndex));
      out += `<${escapeTemplateLiteral(tag)}${attrsOut}${escapeTemplateLiteral(closing)}>`;
    }

    lastIndex = tagMatch.index + tagMatch[0].length;
  }

  out += escapeTemplateLiteral(withStylePlaceholders.slice(lastIndex));

  const templateBody =
    stylePlaceholders.length === 0
      ? out
      : out.replace(/__ICONIFY_GEN_RAW_STYLE_(\d+)__/g, (_match, index: string) => {
          return stylePlaceholders[Number(index)] ?? '';
        });

  return {
    htmlExpr: `\`${templateBody}\``,
    hasIds: true,
    ids,
  };
}

function normalizePaintValue(rawValue: string, allowImportant = false): { value: string; changed: boolean } {
  const trimmed = rawValue.trim();

  if (!trimmed) return { value: rawValue, changed: false };

  let importantSuffix = '';
  let colorPart = trimmed;

  if (allowImportant) {
    const importantMatch = IMPORTANT_SUFFIX_REGEX.exec(trimmed);

    if (importantMatch) {
      importantSuffix = importantMatch[0];
      colorPart = trimmed.slice(0, importantMatch.index).trim();
    }
  }

  const lower = colorPart.toLowerCase();

  if (
    !colorPart ||
    PRESERVED_PAINT_KEYWORDS.has(lower) ||
    lower.startsWith('url(') ||
    lower.startsWith('var(')
  ) {
    return { value: rawValue, changed: false };
  }

  if (HEX_COLOR_REGEX.test(colorPart) || FUNC_COLOR_REGEX.test(colorPart) || NAMED_COLOR_REGEX.test(colorPart)) {
    return { value: `currentColor${importantSuffix}`, changed: true };
  }

  return { value: rawValue, changed: false };
}

function normalizeInlineStylePaint(rawStyle: string): string {
  return rawStyle
    .split(';')
    .map(declaration => {
      const colon = declaration.indexOf(':');

      if (colon === -1) return declaration;

      const rawProp = declaration.slice(0, colon);
      const prop = rawProp.trim().toLowerCase();

      if (prop !== 'fill' && prop !== 'stroke') return declaration;

      const rawVal = declaration.slice(colon + 1);
      const leadingSpace = /^\s*/.exec(rawVal)?.[0] ?? '';
      const trailingSpace = /\s*$/.exec(rawVal)?.[0] ?? '';
      const normalized = normalizePaintValue(rawVal, true);

      if (!normalized.changed) return declaration;

      return `${rawProp}:${leadingSpace}${normalized.value}${trailingSpace}`;
    })
    .join(';');
}

function normalizeCssPaint(cssContent: string): string {
  return cssContent.replace(
    CSS_PAINT_DECL_REGEX,
    (full, prefix: string, prop: string, colon: string, rawVal: string) => {
      const trailingSpace = /\s*$/.exec(rawVal)?.[0] ?? '';
      const normalized = normalizePaintValue(rawVal, true);

      if (!normalized.changed) return full;

      return `${prefix}${prop}${colon}${normalized.value}${trailingSpace}`;
    },
  );
}

export function normalizeSvgCurrentColor(body: string): string {
  const commentPlaceholders: string[] = [];
  const withoutComments = body.includes('<!--')
    ? body.replace(COMMENT_REGEX, match => {
        const placeholder = `__ICONIFY_GEN_CC_COMMENT_${commentPlaceholders.length}__`;
        commentPlaceholders.push(match);

        return placeholder;
      })
    : body;

  const stylePlaceholders: string[] = [];
  const hasStyleTag = withoutComments.includes('<style') || withoutComments.includes('<STYLE');
  const withoutStyles = hasStyleTag
    ? withoutComments.replace(STYLE_TAG_REGEX, (_full, rawAttrs: string | undefined, cssContent: string) => {
        const placeholder = `__ICONIFY_GEN_CC_STYLE_${stylePlaceholders.length}__`;
        stylePlaceholders.push(`<style${rawAttrs ?? ''}>${normalizeCssPaint(cssContent)}</style>`);

        return placeholder;
      })
    : withoutComments;

  const normalizedTags = withoutStyles.replace(
    TAG_REGEX,
    (_full, tag: string, rawAttrs: string | undefined, closing: string) => {
      if (!rawAttrs) return `<${tag}${closing}>`;

      const normalizedAttrs = rawAttrs.replace(
        ATTR_REGEX,
        (attrMatch, attrName: string, doubleQuoted: string | undefined, singleQuoted: string | undefined) => {
          const quote = doubleQuoted !== undefined ? '"' : "'";
          const value = doubleQuoted ?? singleQuoted ?? '';

          if (attrName === 'fill' || attrName === 'stroke') {
            const normalized = normalizePaintValue(value);

            return normalized.changed ? ` ${attrName}=${quote}${normalized.value}${quote}` : attrMatch;
          }

          if (attrName === 'style') {
            const normalized = normalizeInlineStylePaint(value);

            return normalized !== value ? ` style=${quote}${normalized}${quote}` : attrMatch;
          }

          return attrMatch;
        },
      );

      return `<${tag}${normalizedAttrs}${closing}>`;
    },
  );

  const restoredStyles =
    stylePlaceholders.length === 0
      ? normalizedTags
      : normalizedTags.replace(/__ICONIFY_GEN_CC_STYLE_(\d+)__/g, (_match, index: string) => {
          return stylePlaceholders[Number(index)] ?? '';
        });

  return commentPlaceholders.length === 0
    ? restoredStyles
    : restoredStyles.replace(/__ICONIFY_GEN_CC_COMMENT_(\d+)__/g, (_match, index: string) => {
        return commentPlaceholders[Number(index)] ?? '';
      });
}
