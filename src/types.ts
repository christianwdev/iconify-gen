export type IconFormat = 'tsx' | 'jsx';

export type RenderMode = 'jsx' | 'raw';

export type IconRef = {
  set: string;
  name: string;
};

export type BarrelStatus = 'written' | 'unchanged' | 'removed';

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
  include?: string[];
  barrel?: boolean | string;
  ignore?: string[];
  header?: string;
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
  include: IconRef[];
  barrel: string | null;
  ignore: Set<string>;
  header: string;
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
};

export type WatchIconsOptions = IconifyGenOptions & {
  debounceMs?: number;
  onSync?: (result: GenerateIconsResult) => void;
  onError?: (error: unknown) => void;
};

export type WatchIconsHandle = {
  close: () => void;
};
