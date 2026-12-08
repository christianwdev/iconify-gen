export {
  damerauLevenshteinDistance,
  formatIconLocations,
  suggestIconNames,
} from './diagnostics.js';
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
  IconSource,
  IconSourceType,
  InspectedIcon,
  InspectIconsResult,
  InspectIconsTotals,
  RenderMode,
  ResolvedCustomCollection,
  ResolvedIconifyGenOptions,
  SizeMode,
  SvgTransform,
  SvgTransformContext,
  UnusedIconFile,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
