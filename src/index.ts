export {
  createIncrementalSyncer,
  DEFAULT_HEADER,
  formatBytes,
  formatInspectList,
  formatInspectStats,
  formatSummary,
  generateIcons,
  inspectIcons,
  loadConfig,
  parseIconRef,
  resolveOptions,
  watchIcons,
} from './generator.js';
export type { IncrementalIconSyncer } from './generator.js';
export { renderBarrelFile, renderIconFile, toComponentName } from './render.js';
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
  BarrelStatus,
  GenerateIconsResult,
  IconDiskStatus,
  IconFormat,
  IconifyGenOptions,
  IconRef,
  IconSetStats,
  IconSourceType,
  InspectedIcon,
  InspectIconsResult,
  InspectIconsTotals,
  RenderMode,
  ResolvedIconifyGenOptions,
  UnusedIconFile,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
