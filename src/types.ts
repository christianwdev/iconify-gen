export type IconFormat = 'tsx' | 'jsx';

export type RenderMode = 'jsx' | 'raw';

export type IconSource = 'local' | 'fetch' | 'custom';

export type SvgTransformContext = {
  set: string;
  name: string;
  source: IconSource;
};

export type SvgTransform = (svg: string, ctx: SvgTransformContext) => string | Promise<string>;

export type IconRef = {
  set: string;
  name: string;
};

export type IconifyGenOptions = {
  cwd?: string;
  src?: string | string[];
  outDir?: string;
  prefix?: string;
  format?: IconFormat;
  renderMode?: RenderMode;
  check?: boolean;
  fetch?: boolean;
  customCollections?: Record<string, string>;
  ignore?: string[];
  header?: string;
  transformSvg?: SvgTransform;
};

export type ResolvedIconifyGenOptions = {
  cwd: string;
  srcDirs: string[];
  outDir: string;
  prefix: string;
  format: IconFormat;
  renderMode: RenderMode;
  check: boolean;
  fetch: boolean;
  customCollections: Record<string, string>;
  ignore: Set<string>;
  header: string;
  transformSvg?: SvgTransform;
};

export type GenerateIconsResult = {
  written: number;
  unchanged: number;
  pruned: number;
  fetched: number;
  total: number;
  outOfDate: boolean;
  icons: IconRef[];
};

export type IconSourceType = 'local' | 'custom' | 'remote';

export type IconDiskStatus = 'synced' | 'missing' | 'out-of-date';

export type InspectedIcon = {
  set: string;
  name: string;
  id: string;
  source: IconSourceType;
  status: IconDiskStatus;
  file: string;
  bytes: number;
  importedBy: string[];
};

export type IconSetStats = {
  set: string;
  source: IconSourceType;
  count: number;
  bytes: number;
  synced: number;
  missing: number;
  outOfDate: number;
};

export type UnusedIconFile = {
  file: string;
  bytes: number;
};

export type InspectIconsTotals = {
  icons: number;
  sets: number;
  bytes: number;
  synced: number;
  missing: number;
  outOfDate: number;
  unused: number;
  unusedBytes: number;
  outOfSync: number;
};

export type InspectIconsResult = {
  outDir: string;
  prefix: string;
  format: IconFormat;
  icons: InspectedIcon[];
  sets: IconSetStats[];
  unused: UnusedIconFile[];
  largest: InspectedIcon[];
  totals: InspectIconsTotals;
  outOfSync: boolean;
};

export type WatchIconsOptions = IconifyGenOptions & {
  debounceMs?: number;
  onSync?: (result: GenerateIconsResult) => void;
  onError?: (error: unknown) => void;
};

export type WatchIconsHandle = {
  close: () => void;
};
