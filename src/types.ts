export type IconFormat = 'tsx' | 'jsx';

export type RenderMode = 'jsx' | 'raw';

export type IconLocation = {
  file: string;
  line: number;
};

export type IconRef = {
  set: string;
  name: string;
  locations?: IconLocation[];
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

export type WatchIconsOptions = IconifyGenOptions & {
  debounceMs?: number;
  onSync?: (result: GenerateIconsResult) => void;
  onError?: (error: unknown) => void;
};

export type WatchIconsHandle = {
  close: () => void;
};
