export {
  createIncrementalSyncer,
  DEFAULT_HEADER,
  defineConfig,
  formatSummary,
  generateIcons,
  loadConfig,
  loadConfigAsync,
  resolveOptions,
  resolveOptionsAsync,
  watchIcons,
} from './generator.js';
export type { IncrementalIconSyncer } from './generator.js';
export { renderIconFile, toComponentName } from './render.js';
export {
  extractIconRefsFromSource,
  scanFileForIcons,
  scanIconImports,
  scanIconImportsAsync,
  stripJsComments,
} from './scan.js';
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
  IconSource,
  RenderMode,
  ResolvedIconifyGenOptions,
  SvgTransform,
  SvgTransformContext,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
