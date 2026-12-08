export {
  createIncrementalSyncer,
  DEFAULT_HEADER,
  formatSummary,
  generateIcons,
  loadConfig,
  resolveOptions,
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
  normalizeSvgCurrentColor,
  scopeRawSvgIds,
  svgBodyToJsx,
} from './svgToJsx.js';
export type { SvgToJsxOptions, SvgToJsxResult } from './svgToJsx.js';
export type {
  CustomCollectionConfig,
  DefaultSvgProps,
  GenerateIconsResult,
  IconFormat,
  IconifyGenOptions,
  IconRef,
  RenderMode,
  ResolvedCustomCollection,
  ResolvedIconifyGenOptions,
  SizeMode,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
