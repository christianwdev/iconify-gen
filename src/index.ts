export {
  damerauLevenshteinDistance,
  formatIconLocations,
  suggestIconNames,
} from './diagnostics.js';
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
  IconDiskStatus,
  IconFormat,
  IconifyGenOptions,
  IconLocation,
  IconRef,
  IconSetStats,
  IconSourceType,
  InspectedIcon,
  InspectIconsResult,
  InspectIconsTotals,
  RenderMode,
  ResolvedCustomCollection,
  ResolvedIconifyGenOptions,
  SizeMode,
  UnusedIconFile,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
