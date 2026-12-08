import type { IconFramework } from './types.js';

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
  framework?: IconFramework;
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

function formatStaticAttr({
  attrName,
  value,
  framework,
}: {
  attrName: string;
  value: string;
  framework: IconFramework;
}): string {
  return framework === 'vue' || framework === 'svelte'
    ? ` ${attrName}="${value.replace(/"/g, '&quot;')}"`
    : ` ${attrName}=${JSON.stringify(value)}`;
}

function formatDynamicAttr({
  attrName,
  expr,
  framework,
}: {
  attrName: string;
  expr: string;
  framework: IconFramework;
}): string {
  return framework === 'vue' ? ` :${attrName}="${expr.replace(/"/g, '\\u0022')}"` : ` ${attrName}={${expr}}`;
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

function convertStyleAttribute({
  rawStyle,
  definedIds,
  idVar,
}: {
  rawStyle: string;
  definedIds: Set<string>;
  idVar: string;
}): string {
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

function convertAttributesToJsx({
  rawAttrs,
  definedIds,
  idVar,
  framework,
}: {
  rawAttrs: string;
  definedIds: Set<string>;
  idVar: string;
  framework: IconFramework;
}): string {
  const nativeAttrs = framework !== 'react' && framework !== 'preact';

  return rawAttrs.replace(
    ATTR_REGEX,
    (_attrMatch, attrName: string, doubleQuoted: string | undefined, singleQuoted: string | undefined) => {
      const value = doubleQuoted ?? singleQuoted ?? '';

      if (attrName === 'style') {
        if (!nativeAttrs) {
          return convertStyleAttribute({ rawStyle: value, definedIds, idVar });
        }

        if (definedIds.size > 0 && value.includes('url(')) {
          const rewritten = rewriteUrlRefsToTemplate(value, definedIds, idVar);

          if (rewritten.changed) {
            return formatDynamicAttr({ attrName: 'style', expr: rewritten.template, framework });
          }
        }

        return formatStaticAttr({ attrName: 'style', value, framework });
      }

      const outAttrName = nativeAttrs ? attrName : convertSvgAttributeName(attrName);

      if (definedIds.size > 0) {
        if (attrName === 'id' && definedIds.has(value)) {
          return formatDynamicAttr({
            attrName: outAttrName,
            expr: `\`\${${idVar}}-${escapeTemplateLiteral(value)}\``,
            framework,
          });
        }

        if ((attrName === 'href' || attrName === 'xlink:href') && value.startsWith('#')) {
          const refId = value.slice(1);

          if (definedIds.has(refId)) {
            return formatDynamicAttr({
              attrName: outAttrName,
              expr: `\`#\${${idVar}}-${escapeTemplateLiteral(refId)}\``,
              framework,
            });
          }
        }

        if (value.includes('url(')) {
          const rewritten = rewriteUrlRefsToTemplate(value, definedIds, idVar);

          if (rewritten.changed) {
            return formatDynamicAttr({ attrName: outAttrName, expr: rewritten.template, framework });
          }
        }
      }

      return formatStaticAttr({ attrName: outAttrName, value, framework });
    },
  );
}

export function convertSvgBodyToJsx(body: string, options: SvgToJsxOptions = {}): SvgToJsxResult {
  const scopeIds = options.scopeIds ?? true;
  const idVar = options.idVar ?? 'id';
  const framework = options.framework ?? 'react';
  const withoutComments = body.includes('<!--') ? body.replace(/<!--[\s\S]*?-->/g, '') : body;
  const ids = scopeIds ? extractSvgIds(withoutComments) : [];
  const definedIds = new Set(ids);

  const hasStyleTag = withoutComments.includes('<style') || withoutComments.includes('<STYLE');
  const stylePlaceholders: string[] = [];
  const withStylePlaceholders = hasStyleTag
    ? withoutComments.replace(
        STYLE_TAG_REGEX,
        (_full, rawAttrs: string | undefined, cssContent: string) => {
          const convertedAttrs = rawAttrs
            ? convertAttributesToJsx({ rawAttrs, definedIds, idVar, framework })
            : '';
          const rewritten =
            definedIds.size > 0 && cssContent.includes('url(')
              ? rewriteUrlRefsToTemplate(cssContent, definedIds, idVar)
              : { template: '', changed: false };
          const contentExpr = rewritten.changed ? rewritten.template : JSON.stringify(cssContent);
          const placeholder = `__ICONIFY_GEN_STYLE_${stylePlaceholders.length}__`;
          const styleNode =
            framework === 'vue'
              ? `<component :is="'style'"${convertedAttrs}>{{ ${contentExpr} }}</component>`
              : framework === 'svelte'
                ? `{@html ${
                    rewritten.changed
                      ? `\`<style${escapeTemplateLiteral(rawAttrs ?? '')}>${scopeUrlRefsForRawTemplate({ value: cssContent, definedIds, idVar })}</style>\``
                      : JSON.stringify(`<style${rawAttrs ?? ''}>${cssContent}</style>`)
                  }}`
                : `<style${convertedAttrs}>{${contentExpr}}</style>`;
          stylePlaceholders.push(styleNode);

          return placeholder;
        },
      )
    : withoutComments;

  const convertedTags = withStylePlaceholders.replace(
    TAG_REGEX,
    (_full, tag: string, rawAttrs: string | undefined, closing: string) => {
      if (!rawAttrs) return `<${tag}${closing}>`;

      const convertedAttrs = convertAttributesToJsx({ rawAttrs, definedIds, idVar, framework });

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

function scopeUrlRefsForRawTemplate({
  value,
  definedIds,
  idVar,
}: {
  value: string;
  definedIds: Set<string>;
  idVar: string;
}): string {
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
      const scopedCss = scopeUrlRefsForRawTemplate({ value: cssContent, definedIds, idVar });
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
          attrsOut += ` ${escapeTemplateLiteral(attrName)}=${quote}${scopeUrlRefsForRawTemplate({ value, definedIds, idVar })}${quote}`;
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

function normalizePaintValue({
  rawValue,
  allowImportant = false,
}: {
  rawValue: string;
  allowImportant?: boolean;
}): string | null {
  const trimmed = rawValue.trim();
  const important = allowImportant ? (IMPORTANT_SUFFIX_REGEX.exec(trimmed)?.[0] ?? '') : '';
  const color = important ? trimmed.slice(0, -important.length).trim() : trimmed;
  const lower = color.toLowerCase();

  if (!color || PRESERVED_PAINT_KEYWORDS.has(lower) || lower.startsWith('url(') || lower.startsWith('var(')) {
    return null;
  }

  return HEX_COLOR_REGEX.test(color) || FUNC_COLOR_REGEX.test(color) || NAMED_COLOR_REGEX.test(color)
    ? `currentColor${important}`
    : null;
}

function normalizeCssPaint(cssContent: string): string {
  return cssContent.replace(
    CSS_PAINT_DECL_REGEX,
    (full, prefix: string, prop: string, colon: string, rawVal: string) => {
      const next = normalizePaintValue({ rawValue: rawVal, allowImportant: true });

      return next ? `${prefix}${prop}${colon}${next}${/\s*$/.exec(rawVal)?.[0] ?? ''}` : full;
    },
  );
}

export function normalizeSvgCurrentColor(body: string): string {
  const placeholders: string[] = [];
  const stash = (value: string) => `__ICONIFY_GEN_CC_${placeholders.push(value) - 1}__`;

  let work = body.includes('<!--') ? body.replace(COMMENT_REGEX, stash) : body;

  if (work.includes('<style') || work.includes('<STYLE')) {
    work = work.replace(STYLE_TAG_REGEX, (_full, attrs: string | undefined, css: string) =>
      stash(`<style${attrs ?? ''}>${normalizeCssPaint(css)}</style>`),
    );
  }

  work = work.replace(TAG_REGEX, (full, tag: string, rawAttrs: string | undefined, closing: string) => {
    if (!rawAttrs) return full;

    const attrs = rawAttrs.replace(
      ATTR_REGEX,
      (attrMatch, name: string, dq: string | undefined, sq: string | undefined) => {
        const quote = dq !== undefined ? '"' : "'";
        const value = dq ?? sq ?? '';

        if (name === 'fill' || name === 'stroke') {
          const next = normalizePaintValue({ rawValue: value });

          return next ? ` ${name}=${quote}${next}${quote}` : attrMatch;
        }

        if (name === 'style') {
          const next = normalizeCssPaint(value);

          return next !== value ? ` style=${quote}${next}${quote}` : attrMatch;
        }

        return attrMatch;
      },
    );

    return `<${tag}${attrs}${closing}>`;
  });

  return placeholders.length === 0
    ? work
    : work.replace(/__ICONIFY_GEN_CC_(\d+)__/g, (_match, index: string) => placeholders[Number(index)] ?? '');
}
