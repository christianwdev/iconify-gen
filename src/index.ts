export {
  createIncrementalSyncer,
  DEFAULT_HEADER,
  DEFAULT_HTML_HEADER,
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
export {
  getDefaultHeader,
  getIconFileExtension,
  ICON_FRAMEWORKS,
  isIconFramework,
  renderIconFile,
  toComponentName,
} from './render.js';
export {
  extractIconRefsFromSource,
  extractSfcScriptContent,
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
  IconFramework,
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
