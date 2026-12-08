export {
  createIncrementalSyncer,
  DEFAULT_HEADER,
  defineConfig,
  formatBytes,
  formatInspectList,
  formatInspectStats,
  formatSummary,
  generateIcons,
  inspectIcons,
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
  IconDiskStatus,
  IconFormat,
  IconifyGenOptions,
  IconRef,
  IconSetStats,
  IconSource,
  IconSourceType,
  InspectedIcon,
  InspectIconsResult,
  InspectIconsTotals,
  RenderMode,
  ResolvedIconifyGenOptions,
  SvgTransform,
  SvgTransformContext,
  UnusedIconFile,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
