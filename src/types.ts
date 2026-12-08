export type IconFormat = 'tsx' | 'jsx';

export type RenderMode = 'jsx' | 'raw';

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
  customCollections?: Record<string, CustomCollectionConfig>;
  currentColor?: boolean;
  defaultProps?: DefaultSvgProps;
  scale?: number;
  sizeMode?: SizeMode;
  forwardRef?: boolean;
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
  customCollections: Record<string, ResolvedCustomCollection>;
  currentColor: boolean;
  defaultProps: DefaultSvgProps;
  scale: number;
  sizeMode: SizeMode;
  forwardRef: boolean;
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
