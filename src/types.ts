export type IconFormat = 'tsx' | 'jsx';

export type IconFramework = 'react' | 'preact' | 'solid' | 'vue' | 'svelte';

export type RenderMode = 'jsx' | 'raw';

export type IconSource = 'local' | 'fetch' | 'custom';

export type SvgTransformContext = {
  set: string;
  name: string;
  source: IconSource;
};

export type SvgTransform = (svg: string, ctx: SvgTransformContext) => string | Promise<string>;

export type SizeMode = 'square' | 'aspect';

export type DefaultSvgProps = Record<string, string | number | boolean>;

export type CustomCollectionConfig =
  | string
  | {
      dir: string;
      currentColor?: boolean;
    };

export type ResolvedCustomCollection = {
  dir: string;
  currentColor: boolean;
};

export type IconLocation = {
  file: string;
  line: number;
};

export type IconRef = {
  set: string;
  name: string;
  locations?: IconLocation[];
};

export type BarrelStatus = 'written' | 'unchanged' | 'removed';

export type IconifyGenOptions = {
  cwd?: string;
  src?: string | string[];
  outDir?: string;
  prefix?: string;
  format?: IconFormat;
  framework?: IconFramework;
  renderMode?: RenderMode;
  check?: boolean;
  fetch?: boolean;
  customCollections?: Record<string, CustomCollectionConfig>;
  currentColor?: boolean;
  defaultProps?: DefaultSvgProps;
  scale?: number;
  sizeMode?: SizeMode;
  forwardRef?: boolean;
  include?: string[];
  barrel?: boolean | string;
  ignore?: string[];
  header?: string;
  dts?: boolean | string;
  transformSvg?: SvgTransform;
};

export type ResolvedIconifyGenOptions = {
  cwd: string;
  srcDirs: string[];
  outDir: string;
  prefix: string;
  format: IconFormat;
  framework: IconFramework;
  renderMode: RenderMode;
  check: boolean;
  fetch: boolean;
  customCollections: Record<string, ResolvedCustomCollection>;
  currentColor: boolean;
  defaultProps: DefaultSvgProps;
  scale: number;
  sizeMode: SizeMode;
  forwardRef: boolean;
  include: IconRef[];
  barrel: string | null;
  ignore: Set<string>;
  header: string;
  dts: string | null;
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
  barrel?: BarrelStatus;
  dtsPath?: string;
  dtsWritten?: boolean;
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
