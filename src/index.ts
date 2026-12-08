export {
  createIncrementalSyncer,
  DEFAULT_HEADER,
  DEFAULT_HTML_HEADER,
  formatSummary,
  generateIcons,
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
  IconFormat,
  IconFramework,
  IconifyGenOptions,
  IconRef,
  RenderMode,
  ResolvedIconifyGenOptions,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
