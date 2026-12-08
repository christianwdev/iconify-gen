export {
  DEFAULT_HEADER,
  formatSummary,
  generateIcons,
  loadConfig,
  resolveOptions,
  watchIcons,
} from './generator.js';
export { renderIconFile, toComponentName } from './render.js';
export { scanIconImports, stripJsComments } from './scan.js';
export {
  convertSvgBodyToJsx,
  extractSvgIds,
  scopeRawSvgIds,
  svgBodyToJsx,
} from './svgToJsx.js';
export type { SvgToJsxOptions, SvgToJsxResult } from './svgToJsx.js';
export type {
  GenerateIconsResult,
  IconFormat,
  IconifyGenOptions,
  IconRef,
  RenderMode,
  ResolvedIconifyGenOptions,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
