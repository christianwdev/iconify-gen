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
export {
  detectProjectSetup,
  formatInitSummary,
  initProject,
  parseJsonc,
  updateTsConfigPaths,
} from './init.js';
export type {
  ConfigWriteResult,
  DetectedFramework,
  DetectedProject,
  InitProjectOptions,
  InitProjectResult,
  PackageManager,
  TsConfigUpdateResult,
} from './init.js';
export { renderDtsFile, renderIconFile, toComponentName } from './render.js';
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
  RenderMode,
  ResolvedIconifyGenOptions,
  WatchIconsHandle,
  WatchIconsOptions,
} from './types.js';
