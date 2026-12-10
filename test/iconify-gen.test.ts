import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  convertSvgBodyToJsx,
  createIncrementalSyncer,
  damerauLevenshteinDistance,
  DEFAULT_HEADER,
  DEFAULT_HTML_HEADER,
  defineConfig,
  detectProjectSetup,
  extractIconRefsFromSource,
  formatBytes,
  formatIconLocations,
  formatInspectList,
  formatInitSummary,
  formatInspectStats,
  formatSummary,
  generateIcons,
  initProject,
  inspectIcons,
  loadConfig,
  loadConfigAsync,
  normalizeSvgCurrentColor,
  parseIconRef,
  parseJsonc,
  renderBarrelFile,
  renderDtsFile,
  renderIconFile,
  resolveOptions,
  resolveOptionsAsync,
  scanFileForIcons,
  scanIconImports,
  scanIconImportsAsync,
  suggestIconNames,
  svgBodyToJsx,
  toComponentName,
  updateTsConfigPaths,
  watchIcons,
} from '../src/index.js';
import type { InspectIconsResult } from '../src/index.js';
import { withIconifyGen } from '../src/next.js';
import { iconifyGen } from '../src/vite.js';

const tempDirs: string[] = [];
const originalFetch = globalThis.fetch;
const NEXT_WATCHER_KEY = Symbol.for('iconify-gen.next.watcher');

type GlobalWithNextWatcher = typeof globalThis & {
  [NEXT_WATCHER_KEY]?: { close: () => void };
};

function clearNextWatcher(): void {
  const globalRef = globalThis as GlobalWithNextWatcher;
  globalRef[NEXT_WATCHER_KEY]?.close();
  delete globalRef[NEXT_WATCHER_KEY];
}

function createTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'iconify-gen-test-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'src'), { recursive: true });

  return dir;
}

function assertValidTsx(source: string, fileName = 'Icon.tsx', jsx: ts.JsxEmit = ts.JsxEmit.ReactJSX): void {
  const result = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      jsx,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      strict: true,
    },
  });

  assert.deepEqual(
    result.diagnostics?.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')) ?? [],
    [],
    `Expected valid TSX for ${fileName}:\n${source}`,
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearNextWatcher();

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe('toComponentName', () => {
  it('converts kebab and snake case to PascalCase', () => {
    assert.equal(toComponentName('home'), 'Home');
    assert.equal(toComponentName('arrow-left-bold'), 'ArrowLeftBold');
    assert.equal(toComponentName('account_box'), 'AccountBox');
  });

  it('prefixes digit-leading and reserved JS identifiers', () => {
    assert.equal(toComponentName('24-hours'), 'Icon24Hours');
    assert.equal(toComponentName('3d-rotation'), 'Icon3dRotation');
    assert.equal(toComponentName('default'), 'IconDefault');
    assert.equal(toComponentName('switch'), 'IconSwitch');
    assert.equal(toComponentName('delete'), 'IconDelete');
    assert.equal(toComponentName('export'), 'IconExport');
    assert.equal(toComponentName('function'), 'IconFunction');
    assert.equal(toComponentName('import'), 'IconImport');
    assert.equal(toComponentName('null'), 'IconNull');
  });
});

describe('svgBodyToJsx & SVG id scoping', () => {
  it('converts SVG attributes and inline styles to valid JSX without hooks when no ids exist', () => {
    const input =
      '<!-- comment --><path class="a" fill-rule="evenodd" stroke-width="2" xlink:href="#x" data-id="1" style="opacity: 0.5; stroke-linecap: round"/>';

    const { jsx, hasIds, ids } = convertSvgBodyToJsx(input);

    assert.equal(hasIds, false);
    assert.deepEqual(ids, []);
    assert.equal(svgBodyToJsx(input), jsx);
    assert.equal(jsx.includes('<!--'), false);
    assert.ok(jsx.includes('className="a"'));
    assert.ok(jsx.includes('fillRule="evenodd"'));
    assert.ok(jsx.includes('strokeWidth="2"'));
    assert.ok(jsx.includes('xlinkHref="#x"'));
    assert.ok(jsx.includes('data-id="1"'));
    assert.ok(jsx.includes('style={{ opacity: "0.5", strokeLinecap: "round" }}'));
  });

  it('scopes defined SVG ids across id, url(#...), href, xlink:href, inline style, and <style> tags', () => {
    const input = `
      <!-- <linearGradient id="ignoredCommentId"/> -->
      <style>.bg{fill:url(#grad-main);}</style>
      <defs>
        <linearGradient id="grad-main" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#ff0000"/>
          <stop offset="100%" stop-color="#0000ff"/>
        </linearGradient>
        <clipPath id="clip_0">
          <rect width="24" height="24"/>
        </clipPath>
        <mask id="mask-1">
          <circle cx="12" cy="12" r="10" fill="#fff"/>
        </mask>
        <path id="shape1" d="M2 2h20v20H2z"/>
      </defs>
      <g clip-path="url(#clip_0)" mask="url('#mask-1')">
        <path class="bg" fill="url(#grad-main)" style="stroke: url(#grad-main); opacity: 0.9" d="M0 0h24v24H0z"/>
        <use href="#shape1" x="1"/>
        <use xlink:href="#shape1" x="2"/>
        <use href="#external-ref" x="3"/>
      </g>
    `;

    const result = convertSvgBodyToJsx(input);

    assert.equal(result.hasIds, true);
    assert.deepEqual(result.ids, ['grad-main', 'clip_0', 'mask-1', 'shape1']);
    assert.equal(result.jsx.includes('ignoredCommentId'), false);
    assert.ok(result.jsx.includes('id={`${id}-grad-main`}'));
    assert.ok(result.jsx.includes('id={`${id}-clip_0`}'));
    assert.ok(result.jsx.includes('id={`${id}-mask-1`}'));
    assert.ok(result.jsx.includes('id={`${id}-shape1`}'));
    assert.ok(result.jsx.includes('clipPath={`url(#${id}-clip_0)`}'));
    assert.ok(result.jsx.includes('mask={`url(#${id}-mask-1)`}'));
    assert.ok(result.jsx.includes('fill={`url(#${id}-grad-main)`}'));
    assert.ok(result.jsx.includes('style={{ stroke: `url(#${id}-grad-main)`, opacity: "0.9" }}'));
    assert.ok(result.jsx.includes('href={`#${id}-shape1`}'));
    assert.ok(result.jsx.includes('xlinkHref={`#${id}-shape1`}'));
    assert.ok(result.jsx.includes('href="#external-ref"'));
    assert.ok(result.jsx.includes('<style>{`.bg{fill:url(#${id}-grad-main);}`}</style>'));

    const renderedTsx = renderIconFile({
      ref: { set: 'brand', name: 'complex-grad' },
      body: input,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      header: '/* test */',
    });

    assert.ok(renderedTsx.includes("import { useId, type SVGProps } from 'react';"));
    assert.ok(renderedTsx.includes('const id = useId();'));
    assertValidTsx(renderedTsx, 'complex-grad.tsx');

    const renderedJsx = renderIconFile({
      ref: { set: 'brand', name: 'complex-grad' },
      body: input,
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'jsx',
      header: '/* test */',
    });

    assert.ok(renderedJsx.includes("import { useId } from 'react';"));
    assert.equal(renderedJsx.includes('SVGProps'), false);
    assert.ok(renderedJsx.includes('const id = useId();'));
    assertValidTsx(renderedJsx, 'complex-grad.jsx');

    const renderedRaw = renderIconFile({
      ref: { set: 'brand', name: 'complex-grad' },
      body: input,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'raw',
      header: '/* test */',
    });

    assert.ok(renderedRaw.includes("import { useId, type SVGProps } from 'react';"));
    assert.ok(renderedRaw.includes('const id = useId();'));
    assert.ok(renderedRaw.includes('id="${id}-grad-main"'));
    assert.ok(renderedRaw.includes('url(#${id}-grad-main)'));
    assert.ok(renderedRaw.includes('href="#${id}-shape1"'));
    assert.ok(renderedRaw.includes('xlink:href="#${id}-shape1"'));
    assertValidTsx(renderedRaw, 'complex-grad-raw.tsx');
  });

  it('keeps plain icons without ids zero-hook in both tsx and jsx formats', () => {
    const plainTsx = renderIconFile({
      ref: { set: 'mdi', name: 'home' },
      body: '<path fill="currentColor" d="M10 20v-6h4v6h5v-8h3L12 3L2 12h3v8z"/>',
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      header: '/* test */',
    });

    assert.equal(plainTsx.includes('useId'), false);
    assert.ok(plainTsx.includes("import type { SVGProps } from 'react';"));
    assertValidTsx(plainTsx, 'home.tsx');

    const plainJsx = renderIconFile({
      ref: { set: 'mdi', name: 'home' },
      body: '<path fill="currentColor" d="M10 20v-6h4v6h5v-8h3L12 3L2 12h3v8z"/>',
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'jsx',
      header: '/* test */',
    });

    assert.equal(plainJsx.includes('useId'), false);
    assert.equal(plainJsx.includes('import '), false);
    assertValidTsx(plainJsx, 'home.jsx');
  });
});

describe('scanIconImports', () => {
  it('matches static, re-export, and dynamic imports while ignoring comments and tracking file:line locations', () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');

    writeFileSync(
      appFile,
      `
        // import IgnoredLine from '~icons/mdi/close';
        /* import IgnoredBlock from '~icons/mdi/delete'; */
        import HomeIcon from '~icons/mdi/home';
        export { default as CheckIcon } from '~icons/mdi/check.tsx';
        const lazy = () => import('~icons/mdi/bell.jsx');
        import BrandMark from '~icons/brand/my_logo';
      `,
    );

    const refs = scanIconImports({
      srcDirs: [join(root, 'src')],
      outDir: join(root, 'src', 'icons'),
      prefix: '~icons',
      ignore: new Set(['node_modules']),
    });

    assert.deepEqual(refs, [
      { set: 'brand', name: 'my_logo', locations: [{ file: appFile, line: 7 }] },
      { set: 'mdi', name: 'bell', locations: [{ file: appFile, line: 6 }] },
      { set: 'mdi', name: 'check', locations: [{ file: appFile, line: 5 }] },
      { set: 'mdi', name: 'home', locations: [{ file: appFile, line: 4 }] },
    ]);
  });

  it('tracks accurate 1-based line numbers across multiline imports, comments, CRLF, and multiple files', async () => {
    const root = createTempProject();
    const fileA = join(root, 'src', 'A.tsx');
    const fileB = join(root, 'src', 'B.tsx');
    const plainFile = join(root, 'src', 'Plain.ts');

    writeFileSync(
      fileA,
      [
        "import './globals.css';",
        "import React from 'react';",
        '/*',
        " * import Ignored from '~icons/mdi/ignored';",
        ' */',
        "import HomeA from '~icons/mdi/home';",
        'import {',
        '  default as BellIcon,',
        "} from '~icons/mdi/bell';",
        "const lazyHome = () => import(\r\n  '~icons/mdi/home'\r\n);",
      ].join('\r\n'),
    );

    writeFileSync(fileB, "\n\nimport HomeB from '~icons/mdi/home';\n");
    writeFileSync(plainFile, 'export const value = 123;\n');

    // extractIconRefsFromSource without filePath stays backwards-compatible (no locations field)
    assert.deepEqual(extractIconRefsFromSource("import Home from '~icons/mdi/home';\n", '~icons'), [
      { set: 'mdi', name: 'home' },
    ]);

    // scanFileForIcons tracks file:line for matching files and returns [] for non-matching files
    assert.deepEqual(await scanFileForIcons({ filePath: plainFile, prefix: '~icons' }), []);
    assert.deepEqual(await scanFileForIcons({ filePath: fileA, prefix: '~icons' }), [
      {
        set: 'mdi',
        name: 'home',
        locations: [
          { file: fileA, line: 6 },
          { file: fileA, line: 11 },
        ],
      },
      {
        set: 'mdi',
        name: 'bell',
        locations: [{ file: fileA, line: 9 }],
      },
    ]);

    const opts = {
      srcDirs: [join(root, 'src')],
      outDir: join(root, 'src', 'icons'),
      prefix: '~icons',
      ignore: new Set(['node_modules']),
    };

    const expected = [
      { set: 'mdi', name: 'bell', locations: [{ file: fileA, line: 9 }] },
      {
        set: 'mdi',
        name: 'home',
        locations: [
          { file: fileA, line: 6 },
          { file: fileA, line: 11 },
          { file: fileB, line: 3 },
        ],
      },
    ];

    assert.deepEqual(scanIconImports(opts), expected);
    assert.deepEqual(await scanIconImportsAsync(opts), expected);
  });
});

describe('generateIcons', () => {
  it('generates typed .tsx components, supports --check, and prunes even when zero imports remain', async () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');
    const customFile = join(root, 'src', 'icons', 'custom.tsx');

    mkdirSync(join(root, 'src', 'icons'), { recursive: true });
    writeFileSync(customFile, 'export const Custom = () => null;\n');

    writeFileSync(
      appFile,
      `
        import HomeIcon from '~icons/mdi/home';
        import CheckIcon from '~icons/mdi/check';
      `,
    );

    const checkBefore = await generateIcons({ cwd: root, check: true });
    assert.equal(checkBefore.written, 2);
    assert.equal(checkBefore.unchanged, 0);
    assert.equal(checkBefore.pruned, 0);
    assert.equal(checkBefore.fetched, 0);
    assert.equal(checkBefore.outOfDate, true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);

    const first = await generateIcons({ cwd: root });
    assert.equal(first.written, 2);
    assert.equal(first.unchanged, 0);
    assert.equal(first.pruned, 0);
    assert.equal(first.fetched, 0);
    assert.equal(first.outOfDate, true);

    const homeSource = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(homeSource.includes("import type { SVGProps } from 'react';"));
    assert.equal(homeSource.includes('useId'), false);
    assert.ok(homeSource.includes('export default function Home(props: SVGProps<SVGSVGElement>)'));
    assert.equal(homeSource.includes('dangerouslySetInnerHTML'), false);
    assert.ok(homeSource.includes('Home.displayName = "mdi:home";'));
    assertValidTsx(homeSource, 'home.tsx');

    const second = await generateIcons({ cwd: root });
    assert.equal(second.written, 0);
    assert.equal(second.unchanged, 2);
    assert.equal(second.pruned, 0);
    assert.equal(second.outOfDate, false);

    writeFileSync(appFile, 'export const Empty = () => null;\n');

    const prunedAll = await generateIcons({ cwd: root });
    assert.equal(prunedAll.written, 0);
    assert.equal(prunedAll.unchanged, 0);
    assert.equal(prunedAll.pruned, 2);
    assert.equal(prunedAll.total, 0);
    assert.equal(prunedAll.outOfDate, true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi')), false);
    assert.equal(existsSync(customFile), true);
  });

  it('stress-tests real MDI reserved-name icons and emits valid TSX', async () => {
    const root = createTempProject();
    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import DeleteIcon from '~icons/mdi/delete';
        import ExportIcon from '~icons/mdi/export';
        import FunctionIcon from '~icons/mdi/function';
        import ImportIcon from '~icons/mdi/import';
        import NullIcon from '~icons/mdi/null';
        import SwitchIcon from '~icons/mdi/switch';
      `,
    );

    const result = await generateIcons({ cwd: root });
    assert.equal(result.written, 6);

    for (const [icon, expectedComponent] of [
      ['delete', 'IconDelete'],
      ['export', 'IconExport'],
      ['function', 'IconFunction'],
      ['import', 'IconImport'],
      ['null', 'IconNull'],
      ['switch', 'IconSwitch'],
    ] as const) {
      const source = readFileSync(join(root, 'src', 'icons', 'mdi', `${icon}.tsx`), 'utf8');
      assert.ok(source.includes(`export default function ${expectedComponent}(props: SVGProps<SVGSVGElement>)`));
      assert.ok(source.includes(`${expectedComponent}.displayName = "mdi:${icon}";`));
      assertValidTsx(source, `${icon}.tsx`);
    }
  });

  it('supports jsx format, raw renderMode, and custom prefix', async () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.jsx'), "import Home from '@icons/mdi/home.jsx';\n");

    const result = await generateIcons({
      cwd: root,
      prefix: '@icons',
      format: 'jsx',
      renderMode: 'raw',
    });

    assert.equal(result.written, 1);
    const source = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.jsx'), 'utf8');
    assert.ok(source.includes('export default function Home(props)'));
    assert.ok(source.includes('dangerouslySetInnerHTML'));
    assert.equal(source.includes('useId'), false);
  });

  it('throws a clear error with file:line and fuzzy suggestions for unknown icons or missing icon sets when fetch is disabled', async () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.tsx'), "import Bad from '~icons/mdi/definitely-not-a-real-icon-xyz';\n");

    await assert.rejects(
      () => generateIcons({ cwd: root }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Unknown icon "mdi:definitely-not-a-real-icon-xyz" in "@iconify-json/mdi"'));
        assert.ok(error.message.includes('(imported at src/App.tsx:1)'));
        assert.equal(error.message.includes('Did you mean:'), false);
        return true;
      },
    );

    // Typo in installed @iconify-json/mdi produces relative file:line and top 3 fuzzy suggestions
    writeFileSync(
      join(root, 'src', 'App.tsx'),
      [
        "import React from 'react';",
        "import Home from '~icons/mdi/home';",
        "import Typo from '~icons/mdi/home-outlin';",
      ].join('\n'),
    );

    await assert.rejects(
      () => generateIcons({ cwd: root }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Unknown icon "mdi:home-outlin" in "@iconify-json/mdi"'));
        assert.ok(error.message.includes('(imported at src/App.tsx:3)'));
        assert.ok(error.message.includes('Did you mean: home-outline'));
        return true;
      },
    );

    // Alias typo in @iconify-json/mdi suggests matching alias from collection.aliases
    writeFileSync(join(root, 'src', 'App.tsx'), "\nimport Pass from '~icons/mdi/1passwrod';\n");

    await assert.rejects(
      () => generateIcons({ cwd: root }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Unknown icon "mdi:1passwrod" in "@iconify-json/mdi"'));
        assert.ok(error.message.includes('(imported at src/App.tsx:2)'));
        assert.ok(error.message.includes('Did you mean: 1password'));
        return true;
      },
    );

    // Missing icon set shows nested relative file:line
    mkdirSync(join(root, 'src', 'components'), { recursive: true });
    writeFileSync(join(root, 'src', 'App.tsx'), 'export const Ok = () => null;\n');
    writeFileSync(
      join(root, 'src', 'components', 'Nav.tsx'),
      "\n\n\nimport Missing from '~icons/not-installed-set/foo';\n",
    );

    await assert.rejects(
      () => generateIcons({ cwd: root }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Missing icon set "@iconify-json/not-installed-set"'));
        assert.ok(error.message.includes('(imported at src/components/Nav.tsx:4)'));
        return true;
      },
    );
  });
});

describe('Iconify API fetch fallback', () => {
  it('batches missing icons per set, prioritizes local @iconify-json/*, and stays offline on subsequent runs', async () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');

    writeFileSync(
      appFile,
      `
        import Home from '~icons/mdi/home';
        import Star from '~icons/lucide/star';
        import Sparkle from '~icons/lucide/24-sparkle';
        import Flame from '~icons/tabler/flame';
      `,
    );

    const requestedUrls: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url.startsWith('https://api.iconify.design/lucide.json?icons=')) {
        return new Response(
          JSON.stringify({
            prefix: 'lucide',
            width: 24,
            height: 24,
            icons: {
              star: { body: '<path fill="none" stroke="currentColor" d="M12 2l3 7h7l-5.5 4 2 7L12 16l-6.5 4 2-7L2 9h7z"/>' },
              '24-sparkle': {
                body: '<defs><linearGradient id="g1"><stop offset="0%" stop-color="#fff"/><stop offset="100%" stop-color="#000"/></linearGradient></defs><circle cx="12" cy="12" r="8" fill="url(#g1)"/>',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://api.iconify.design/tabler.json?icons=flame') {
        return new Response(
          JSON.stringify({
            prefix: 'tabler',
            width: 24,
            height: 24,
            icons: {
              flame: { body: '<path d="M12 3c2 4 6 6 6 11a6 6 0 1 1-12 0c0-5 4-7 6-11z"/>' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404, statusText: 'Not Found' });
    }) as typeof fetch;

    const first = await generateIcons({ cwd: root, fetch: true });

    assert.equal(first.written, 4);
    assert.equal(first.fetched, 3);
    assert.equal(first.unchanged, 0);
    assert.equal(first.pruned, 0);
    assert.equal(first.total, 4);
    assert.ok(formatSummary(first).includes('(3 fetched)'));

    // Local @iconify-json/mdi must NOT trigger any network request, and lucide icons must be batched in one request.
    assert.deepEqual(requestedUrls, [
      'https://api.iconify.design/lucide.json?icons=24-sparkle,star',
      'https://api.iconify.design/tabler.json?icons=flame',
    ]);

    const sparkleSource = readFileSync(join(root, 'src', 'icons', 'lucide', '24-sparkle.tsx'), 'utf8');
    assert.ok(sparkleSource.includes("import { useId, type SVGProps } from 'react';"));
    assert.ok(sparkleSource.includes('export default function Icon24Sparkle(props: SVGProps<SVGSVGElement>)'));
    assert.ok(sparkleSource.includes('id={`${id}-g1`}'));
    assert.ok(sparkleSource.includes('fill={`url(#${id}-g1)`}'));
    assertValidTsx(sparkleSource, '24-sparkle.tsx');

    const starSource = readFileSync(join(root, 'src', 'icons', 'lucide', 'star.tsx'), 'utf8');
    assert.equal(starSource.includes('useId'), false);
    assertValidTsx(starSource, 'star.tsx');

    // Subsequent runs MUST stay 100% offline even if fetch throws!
    globalThis.fetch = (async () => {
      throw new Error('Network should not be called on subsequent runs');
    }) as typeof fetch;

    const second = await generateIcons({ cwd: root, fetch: true });
    assert.equal(second.written, 0);
    assert.equal(second.fetched, 0);
    assert.equal(second.unchanged, 4);
    assert.equal(second.outOfDate, false);

    // Offline CI --check without --fetch also succeeds once icons are written on disk!
    const offlineCheck = await generateIcons({ cwd: root, check: true, fetch: false });
    assert.equal(offlineCheck.written, 0);
    assert.equal(offlineCheck.unchanged, 4);
    assert.equal(offlineCheck.outOfDate, false);
  });

  it('throws clear errors with file:line when fetched icon or icon set does not exist', async () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.tsx'), "\n\nimport Nope from '~icons/ghostset/missing-icon';\n");

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ prefix: 'ghostset', icons: {}, not_found: ['missing-icon'] }), {
        status: 200,
      })) as typeof fetch;

    await assert.rejects(
      () => generateIcons({ cwd: root, fetch: true }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Unknown icon "ghostset:missing-icon" in Iconify set "ghostset"'));
        assert.ok(error.message.includes('(imported at src/App.tsx:3)'));
        return true;
      },
    );

    globalThis.fetch = (async () => new Response('Not Found', { status: 404, statusText: 'Not Found' })) as typeof fetch;

    await assert.rejects(
      () => generateIcons({ cwd: root, fetch: true }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Failed to fetch icon set "ghostset" from Iconify API (404'));
        assert.ok(error.message.includes('(imported at src/App.tsx:3)'));
        return true;
      },
    );
  });

  it('chunks large sets cleanly when icons query exceeds URL budget', async () => {
    const root = createTempProject();
    const iconNames = Array.from({ length: 25 }, (_, i) => `very-long-icon-name-number-${String(i).padStart(2, '0')}`);

    writeFileSync(
      join(root, 'src', 'App.tsx'),
      iconNames.map((name, i) => `import I${i} from '~icons/huge-set/${name}';`).join('\n'),
    );

    const requestedUrls: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requestedUrls.push(url.toString());
      const requested = (url.searchParams.get('icons') ?? '').split(',').filter(Boolean);
      const icons: Record<string, { body: string }> = {};

      for (const name of requested) {
        icons[name] = { body: `<path d="M0 0h24v24H0z" data-icon="${name}"/>` };
      }

      return new Response(JSON.stringify({ prefix: 'huge-set', width: 24, height: 24, icons }), { status: 200 });
    }) as typeof fetch;

    const result = await generateIcons({ cwd: root, fetch: true });
    assert.equal(result.written, 25);
    assert.equal(result.fetched, 25);
    assert.ok(requestedUrls.length >= 2, `Expected chunked fetch requests, got ${requestedUrls.length}`);
  });
});

describe('customCollections', () => {
  it('scans, converts with useId scoping, supports config file, and prunes local custom SVG icons', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'src', 'assets', 'svg');
    mkdirSync(svgDir, { recursive: true });

    writeFileSync(
      join(svgDir, 'logo.svg'),
      `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <defs>
    <linearGradient id="brandGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#6366f1"/>
    </linearGradient>
    <clipPath id="badgeClip">
      <rect width="32" height="32" rx="6"/>
    </clipPath>
  </defs>
  <g clip-path="url(#badgeClip)">
    <rect width="32" height="32" fill="url(#brandGrad)"/>
  </g>
</svg>`,
    );

    // SVG using width/height without viewBox and root stroke attributes
    writeFileSync(
      join(svgDir, '24-mark.svg'),
      `<svg xmlns="http://www.w3.org/2000/svg" width="48px" height="48px" fill="none" stroke="currentColor" stroke-width="2">
  <circle cx="24" cy="24" r="20"/>
</svg>`,
    );

    writeFileSync(
      join(root, 'iconify-gen.config.json'),
      JSON.stringify({
        customCollections: {
          brand: './src/assets/svg',
        },
      }),
    );

    const appFile = join(root, 'src', 'App.tsx');
    writeFileSync(
      appFile,
      `
        import BrandLogo from '~icons/brand/logo';
        import Mark from '~icons/brand/24-mark';
      `,
    );

    const first = await generateIcons({ cwd: root });
    assert.equal(first.written, 2);
    assert.equal(first.pruned, 0);

    const logoSource = readFileSync(join(root, 'src', 'icons', 'brand', 'logo.tsx'), 'utf8');
    assert.ok(logoSource.includes("import { useId, type SVGProps } from 'react';"));
    assert.ok(logoSource.includes('const id = useId();'));
    assert.ok(logoSource.includes('viewBox="0 0 32 32"'));
    assert.ok(logoSource.includes('id={`${id}-brandGrad`}'));
    assert.ok(logoSource.includes('id={`${id}-badgeClip`}'));
    assert.ok(logoSource.includes('clipPath={`url(#${id}-badgeClip)`}'));
    assert.ok(logoSource.includes('fill={`url(#${id}-brandGrad)`}'));
    assert.ok(logoSource.includes('Logo.displayName = "brand:logo";'));
    assertValidTsx(logoSource, 'logo.tsx');

    const markSource = readFileSync(join(root, 'src', 'icons', 'brand', '24-mark.tsx'), 'utf8');
    assert.equal(markSource.includes('useId'), false);
    assert.ok(markSource.includes('export default function Icon24Mark(props: SVGProps<SVGSVGElement>)'));
    assert.ok(markSource.includes('viewBox="0 0 48 48"'));
    assert.ok(markSource.includes('strokeWidth="2"'));
    assertValidTsx(markSource, '24-mark.tsx');

    // Prune unused custom icon cleanly
    writeFileSync(appFile, "import BrandLogo from '~icons/brand/logo';\n");
    const afterPrune = await generateIcons({ cwd: root });
    assert.equal(afterPrune.written, 0);
    assert.equal(afterPrune.unchanged, 1);
    assert.equal(afterPrune.pruned, 1);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', '24-mark.tsx')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'logo.tsx')), true);
  });

  it('throws clear errors with file:line and fuzzy suggestions for missing or invalid custom SVG files', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'assets');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(join(svgDir, 'broken.svg'), 'not valid svg');
    writeFileSync(join(svgDir, 'logo.svg'), '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
    writeFileSync(join(svgDir, 'logo-dark.svg'), '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
    writeFileSync(join(svgDir, 'logo-light.svg'), '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
    writeFileSync(join(svgDir, 'logo-notes.txt'), 'not an svg');

    writeFileSync(join(root, 'src', 'App.tsx'), "\nimport Missing from '~icons/brand/missing';\n");
    await assert.rejects(
      () => generateIcons({ cwd: root, customCollections: { brand: './assets' } }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Unknown custom icon "brand:missing"'));
        assert.ok(error.message.includes('imported at src/App.tsx:2'));
        assert.equal(error.message.includes('Did you mean:'), false);
        return true;
      },
    );

    writeFileSync(join(root, 'src', 'App.tsx'), "\n\nimport LogoTypo from '~icons/brand/log';\n");
    await assert.rejects(
      () => generateIcons({ cwd: root, customCollections: { brand: './assets' } }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Unknown custom icon "brand:log"'));
        assert.ok(error.message.includes('imported at src/App.tsx:3'));
        assert.ok(error.message.includes('Did you mean: logo, logo-dark, logo-light?'));
        assert.equal(error.message.includes('logo-notes'), false);
        return true;
      },
    );

    writeFileSync(join(root, 'src', 'App.tsx'), "\nimport Broken from '~icons/brand/broken';\n");
    await assert.rejects(
      () => generateIcons({ cwd: root, customCollections: { brand: './assets' } }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Invalid SVG file'));
        assert.ok(error.message.includes('(imported at src/App.tsx:2)'));
        return true;
      },
    );
  });
});

describe('framework integrations & CLI', () => {
  it('Vite plugin generates on buildStart (including fetch and customCollections) and handles file watcher updates', async () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');
    const svgDir = join(root, 'assets');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(join(svgDir, 'badge.svg'), '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');

    writeFileSync(
      appFile,
      `
        import Home from '~icons/mdi/home';
        import Badge from '~icons/brand/badge';
        import Remote from '~icons/lucide/zap';
      `,
    );

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          prefix: 'lucide',
          width: 24,
          height: 24,
          icons: { zap: { body: '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>' } },
        }),
        { status: 200 },
      )) as typeof fetch;

    const plugin = iconifyGen({
      cwd: root,
      log: false,
      fetch: true,
      customCollections: { brand: './assets' },
    });

    await plugin.buildStart();

    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'badge.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'lucide', 'zap.tsx')), true);

    const listeners = new Map<string, (file: string) => void>();
    const addedDirs: string[] = [];

    plugin.configureServer({
      watcher: {
        on(event, listener) {
          listeners.set(event, listener);
        },
        add(paths) {
          addedDirs.push(...(Array.isArray(paths) ? paths : [paths]));
        },
      },
    });

    assert.deepEqual(addedDirs, [resolve(root, 'assets')]);

    writeFileSync(appFile, "import Bell from '~icons/mdi/bell';\n");
    listeners.get('change')?.(appFile);

    // Wait briefly for async watcher sync to complete
    await new Promise(r => setTimeout(r, 50));

    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);
  });

  it('Next.js wrapper syncs icons asynchronously on build phase (including fetch & customCollections) and preserves config', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'svg');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(join(svgDir, 'mark.svg'), '<svg viewBox="0 0 20 20"><rect width="20" height="20"/></svg>');

    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import Home from '~icons/mdi/home';
        import Mark from '~icons/brand/mark';
        import Sun from '~icons/lucide/sun';
      `,
    );

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          prefix: 'lucide',
          width: 24,
          height: 24,
          icons: { sun: { body: '<circle cx="12" cy="12" r="5"/>' } },
        }),
        { status: 200 },
      )) as typeof fetch;

    const wrapped = withIconifyGen(
      { reactStrictMode: true },
      { cwd: root, watchInDev: false, log: false, fetch: true, customCollections: { brand: './svg' } },
    );
    const config = await wrapped('phase-production-build', {});

    assert.deepEqual(config, { reactStrictMode: true });
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'mark.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'lucide', 'sun.tsx')), true);
  });

  it('Next.js wrapper accepts typed NextConfig interfaces without index signatures and preserves return types', async () => {
    interface StrictNextConfig {
      reactStrictMode?: boolean;
      images?: { unoptimized?: boolean };
    }

    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

    const typedConfig: StrictNextConfig = {
      reactStrictMode: true,
      images: { unoptimized: true },
    };

    const wrappedObj = withIconifyGen(typedConfig, { cwd: root, watchInDev: false, log: false });
    const resolvedObj: StrictNextConfig = await wrappedObj('phase-production-build', {});
    assert.deepEqual(resolvedObj, typedConfig);

    const wrappedFn = withIconifyGen(async () => typedConfig, { cwd: root, watchInDev: false, log: false });
    const resolvedFn: StrictNextConfig = await wrappedFn('phase-production-build', {});
    assert.deepEqual(resolvedFn, typedConfig);
  });

  it('Next.js wrapper only starts watcher in phase-development-server and skips next typegen and phase-production-server', async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalArgv = [...process.argv];
    const globalRef = globalThis as GlobalWithNextWatcher;

    try {
      // 1. phase-development-server runs sync and starts watcher when watchInDev is true
      {
        const root = createTempProject();
        writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");
        const wrapped = withIconifyGen({ reactStrictMode: true }, { cwd: root, watchInDev: true, log: false });

        await wrapped('phase-development-server', {});

        assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
        assert.ok(globalRef[NEXT_WATCHER_KEY], 'Expected watcher to start in phase-development-server');
        clearNextWatcher();
      }

      // 2. Non-dev phase does NOT start watcher even when NODE_ENV=development
      {
        const root = createTempProject();
        writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");
        process.env.NODE_ENV = 'development';
        const wrapped = withIconifyGen({ reactStrictMode: true }, { cwd: root, watchInDev: true, log: false });

        await wrapped('phase-production-build', {});

        assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
        assert.equal(globalRef[NEXT_WATCHER_KEY], undefined);
      }

      // 3. next typegen does NOT mutate icons or start watcher (even with NODE_ENV=development & dev phase)
      {
        const root = createTempProject();
        writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");
        process.env.NODE_ENV = 'development';
        process.argv = [...originalArgv, 'typegen'];
        const wrapped = withIconifyGen({ reactStrictMode: true }, { cwd: root, watchInDev: true, log: false });

        await wrapped('phase-development-server', {});
        await wrapped('phase-production-build', {});

        assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);
        assert.equal(globalRef[NEXT_WATCHER_KEY], undefined);
        process.argv = [...originalArgv];
      }

      // 4. phase-production-server (next start) does NOT mutate icons or start watcher
      {
        const root = createTempProject();
        writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");
        process.env.NODE_ENV = 'development';
        const wrapped = withIconifyGen({ reactStrictMode: true }, { cwd: root, watchInDev: true, log: false });

        await wrapped('phase-production-server', {});

        assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);
        assert.equal(globalRef[NEXT_WATCHER_KEY], undefined);
      }
    } finally {
      process.argv = originalArgv;
      if (originalNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
      clearNextWatcher();
    }
  });

  it('supports CommonJS require() for package exports (., ./vite, ./next) in Node', () => {
    if (!existsSync(resolve(process.cwd(), 'dist', 'next.js'))) return;

    const output = execFileSync(
      'node',
      [
        '-e',
        [
          "const main = require('iconify-gen');",
          "const vite = require('iconify-gen/vite');",
          "const next = require('iconify-gen/next');",
          "const direct = require('./dist/next.js');",
          'console.log(JSON.stringify({',
          '  generateIcons: typeof main.generateIcons,',
          '  defineConfig: typeof main.defineConfig,',
          '  loadConfigAsync: typeof main.loadConfigAsync,',
          '  resolveOptionsAsync: typeof main.resolveOptionsAsync,',
          '  inspectIcons: typeof main.inspectIcons,',
          '  iconifyGen: typeof vite.iconifyGen,',
          '  withIconifyGen: typeof next.withIconifyGen,',
          '  directDefault: typeof direct.default,',
          '}));',
        ].join(' '),
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    );

    assert.deepEqual(JSON.parse(output.trim()), {
      generateIcons: 'function',
      defineConfig: 'function',
      loadConfigAsync: 'function',
      resolveOptionsAsync: 'function',
      inspectIcons: 'function',
      iconifyGen: 'function',
      withIconifyGen: 'function',
      directDefault: 'function',
    });
  });

  it('CLI supports --custom and --help flags', () => {
    const cliPath = resolve(process.cwd(), 'dist', 'cli.js');
    if (!existsSync(cliPath)) return;

    const help = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
    assert.ok(help.includes('--fetch'));
    assert.ok(help.includes('--custom'));

    const root = createTempProject();
    mkdirSync(join(root, 'svg'), { recursive: true });
    writeFileSync(join(root, 'svg', 'logo.svg'), '<svg viewBox="0 0 10 10"><path d="M0 0h10v10H0z"/></svg>');
    writeFileSync(join(root, 'src', 'App.tsx'), "import Logo from '~icons/brand/logo';\n");

    const output = execFileSync(process.execPath, [cliPath, '--custom', 'brand=./svg'], {
      cwd: root,
      encoding: 'utf8',
    });

    assert.ok(output.includes('1 written'));
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'logo.tsx')), true);
  });
});

describe('async scanner & incremental syncer', () => {
  it('scanIconImportsAsync matches scanIconImports identically', async () => {
    const root = createTempProject();
    mkdirSync(join(root, 'src', 'nested'), { recursive: true });

    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        // import Ignored from '~icons/mdi/close';
        import Home from '~icons/mdi/home';
        const lazy = () => import('~icons/mdi/bell');
      `,
    );
    writeFileSync(join(root, 'src', 'nested', 'Card.ts'), "export { default as Check } from '~icons/mdi/check.tsx';\n");
    writeFileSync(join(root, 'src', 'plain.ts'), 'export const x = 42;\n');

    const opts = {
      srcDirs: [join(root, 'src')],
      outDir: join(root, 'src', 'icons'),
      prefix: '~icons',
      ignore: new Set(['node_modules']),
    };

    const syncRefs = scanIconImports(opts);
    const asyncRefs = await scanIconImportsAsync(opts);
    assert.deepEqual(asyncRefs, syncRefs);
  });

  it('handles shared refcounts, single-file edits, deletions, folder deletions, custom SVGs, and error recovery', async () => {
    const root = createTempProject();
    const featureDir = join(root, 'src', 'feature');
    const svgDir = join(root, 'assets');
    mkdirSync(featureDir, { recursive: true });
    mkdirSync(svgDir, { recursive: true });

    const fileA = join(root, 'src', 'A.tsx');
    const fileB = join(featureDir, 'B.tsx');
    const cssFile = join(root, 'src', 'styles.css');
    const logoSvg = join(svgDir, 'logo.svg');

    writeFileSync(logoSvg, '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="4"/></svg>');
    writeFileSync(
      fileA,
      `
        import Home from '~icons/mdi/home';
        import Logo from '~icons/brand/logo';
      `,
    );
    writeFileSync(
      fileB,
      `
        import Home from '~icons/mdi/home';
        import Bell from '~icons/mdi/bell';
      `,
    );
    writeFileSync(cssFile, '.btn { color: red; }\n');

    const syncer = createIncrementalSyncer({ cwd: root, customCollections: { brand: './assets' } });

    const init = await syncer.fullSync();
    assert.equal(init.written, 3);
    assert.equal(init.total, 3);

    // Non-source file edit is a fast no-op
    const cssRes = await syncer.syncPaths([cssFile]);
    assert.equal(cssRes.written, 0);
    assert.equal(cssRes.pruned, 0);
    assert.equal(cssRes.total, 3);

    // Unrelated edit inside a tracked source file is a fast no-op
    writeFileSync(
      fileA,
      `
        import Home from '~icons/mdi/home';
        import Logo from '~icons/brand/logo';
        export const label = 'updated';
      `,
    );
    const noopRes = await syncer.syncPaths([fileA]);
    assert.equal(noopRes.written, 0);
    assert.equal(noopRes.pruned, 0);
    assert.equal(noopRes.total, 3);

    // Removing shared icon (mdi/home) from A does NOT prune it because B still references it
    writeFileSync(
      fileA,
      `
        import Logo from '~icons/brand/logo';
        import Check from '~icons/mdi/check';
      `,
    );
    const addRes = await syncer.syncPaths([fileA]);
    assert.equal(addRes.written, 1);
    assert.equal(addRes.pruned, 0);
    assert.equal(addRes.total, 4);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.tsx')), true);

    // Editing a referenced custom SVG regenerates only that custom icon
    writeFileSync(logoSvg, '<svg viewBox="0 0 16 16"><rect width="16" height="16"/></svg>');
    const svgRes = await syncer.syncPaths([logoSvg]);
    assert.equal(svgRes.written, 1);
    assert.equal(svgRes.pruned, 0);
    assert.ok(readFileSync(join(root, 'src', 'icons', 'brand', 'logo.tsx'), 'utf8').includes('<rect'));

    // Deleting an entire directory containing tracked fileB reconciles and prunes both mdi/home and mdi/bell
    rmSync(featureDir, { recursive: true, force: true });
    const dirDelRes = await syncer.syncPaths([featureDir]);
    assert.equal(dirDelRes.pruned, 2);
    assert.equal(dirDelRes.total, 2);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.tsx')), true);

    // Error recovery: invalid icon throws with file:line and fuzzy suggestion, then fixing fileA recovers cleanly on next sync
    writeFileSync(fileA, "\n\nimport Bad from '~icons/mdi/home-outlin';\n");
    await assert.rejects(
      () => syncer.syncPaths([fileA]),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('Unknown icon "mdi:home-outlin"'));
        assert.ok(error.message.includes('(imported at src/A.tsx:3)'));
        assert.ok(error.message.includes('Did you mean: home-outline'));
        return true;
      },
    );

    writeFileSync(fileA, "import Check from '~icons/mdi/check';\n");
    const recovered = await syncer.syncPaths([fileA]);
    assert.equal(recovered.pruned, 1); // brand/logo pruned
    assert.equal(recovered.total, 1);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'logo.tsx')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.tsx')), true);
  });
});

describe('JS/TS config files, defineConfig, live reload & transformSvg', () => {
  it('defineConfig returns the exact config object with full option typing', () => {
    const config = defineConfig({
      src: 'src',
      outDir: 'src/icons',
      prefix: '~icons',
      format: 'tsx',
      renderMode: 'jsx',
      transformSvg: (svg, ctx) => `${svg}<!-- ${ctx.set}:${ctx.name}:${ctx.source} -->`,
    });

    assert.equal(config.prefix, '~icons');
    assert.equal(typeof config.transformSvg, 'function');
  });

  it('resolves configs in priority order (.ts > .mts > .mjs > .js > .cjs > .json > package.json) while keeping loadConfig sync-compatible', async () => {
    const root = createTempProject();

    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'test-app', iconifyGen: { prefix: '~pkg' } }),
    );
    assert.equal(loadConfig(root).prefix, '~pkg');
    assert.equal((await loadConfigAsync(root)).prefix, '~pkg');

    writeFileSync(join(root, 'iconify-gen.config.json'), JSON.stringify({ prefix: '~json' }));
    assert.equal(loadConfig(root).prefix, '~json');
    assert.equal((await loadConfigAsync(root)).prefix, '~json');

    writeFileSync(join(root, 'iconify-gen.config.cjs'), "module.exports = { prefix: '~cjs' };\n");
    assert.equal(loadConfig(root).prefix, '~json'); // sync loadConfig stays JSON/package.json compatible
    assert.equal((await loadConfigAsync(root)).prefix, '~cjs');

    writeFileSync(join(root, 'iconify-gen.config.js'), "export default { prefix: '~js' };\n");
    assert.equal((await loadConfigAsync(root)).prefix, '~js');

    writeFileSync(join(root, 'iconify-gen.config.mjs'), "export default { prefix: '~mjs' };\n");
    assert.equal((await loadConfigAsync(root)).prefix, '~mjs');

    writeFileSync(
      join(root, 'iconify-gen.config.mts'),
      "const prefix: string = '~mts';\nexport default { prefix };\n",
    );
    assert.equal((await loadConfigAsync(root)).prefix, '~mts');

    writeFileSync(
      join(root, 'iconify-gen.config.ts'),
      "const prefix: string = '~ts';\nexport default { prefix };\n",
    );
    assert.equal((await loadConfigAsync(root)).prefix, '~ts');
  });

  it('loads .mjs and .ts configs (including defineConfig & async function exports) and generates icons in both Bun and Node', async () => {
    const root = createTempProject();
    const indexModuleUrl = pathToFileURL(resolve(process.cwd(), 'src', 'index.ts')).href;

    writeFileSync(
      join(root, 'iconify-gen.config.ts'),
      `
        import { defineConfig } from ${JSON.stringify(indexModuleUrl)};

        const header: string = '/* ts-config */';

        export default defineConfig({
          prefix: '~ts-icons',
          header,
          transformSvg(svg: string, ctx) {
            return svg.replace('<path ', \`<path data-ctx="\${ctx.set}:\${ctx.name}:\${ctx.source}" \`);
          },
        });
      `,
    );
    writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~ts-icons/mdi/home';\n");

    const resolved = await resolveOptionsAsync({ cwd: root });
    assert.equal(resolved.prefix, '~ts-icons');
    assert.equal(resolved.header, '/* ts-config */');
    assert.equal(typeof resolved.transformSvg, 'function');

    const result = await generateIcons({ cwd: root });
    assert.equal(result.written, 1);

    const homeTsx = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(homeTsx.startsWith('/* ts-config */'));
    assert.ok(homeTsx.includes('data-ctx="mdi:home:local"'));
    assertValidTsx(homeTsx, 'home.tsx');

    // Async factory export in .mjs config
    rmSync(join(root, 'iconify-gen.config.ts'));
    writeFileSync(
      join(root, 'iconify-gen.config.mjs'),
      `
        export default async () => ({
          prefix: '~mjs-icons',
          header: '/* mjs-factory */',
        });
      `,
    );
    writeFileSync(join(root, 'src', 'App.tsx'), "import Check from '~mjs-icons/mdi/check';\n");

    const mjsResult = await generateIcons({ cwd: root });
    assert.equal(mjsResult.written, 1);
    assert.ok(readFileSync(join(root, 'src', 'icons', 'mdi', 'check.tsx'), 'utf8').startsWith('/* mjs-factory */'));

    // Verify Node runtime executes CLI with .mjs (all Node versions) and .ts (Node >= 22.18 / 23.6+ default strip-types)
    const distCliPath = resolve(process.cwd(), 'dist', 'cli.js');
    const distIndexUrl = pathToFileURL(resolve(process.cwd(), 'dist', 'index.js')).href;

    if (existsSync(distCliPath)) {
      const nodeMjsRoot = createTempProject();
      writeFileSync(
        join(nodeMjsRoot, 'iconify-gen.config.mjs'),
        `
          import { defineConfig } from ${JSON.stringify(distIndexUrl)};
          export default defineConfig({
            transformSvg(svg) {
              return svg.replace('<path ', '<path data-runtime="node-mjs" ');
            },
          });
        `,
      );
      writeFileSync(join(nodeMjsRoot, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

      const mjsCliOut = execFileSync('node', [distCliPath], { cwd: nodeMjsRoot, encoding: 'utf8' });
      assert.ok(mjsCliOut.includes('1 written'));
      assert.ok(readFileSync(join(nodeMjsRoot, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8').includes('data-runtime="node-mjs"'));

      const nodeVersion = execFileSync('node', ['-p', 'process.versions.node'], { encoding: 'utf8' }).trim();
      const [nodeMajorStr, nodeMinorStr] = nodeVersion.split('.');
      const nodeMajor = Number(nodeMajorStr);
      const nodeMinor = Number(nodeMinorStr);
      const nodeHasDefaultTs =
        nodeMajor >= 24 || (nodeMajor === 23 && nodeMinor >= 6) || (nodeMajor === 22 && nodeMinor >= 18);

      const nodeTsRoot = createTempProject();
      writeFileSync(
        join(nodeTsRoot, 'iconify-gen.config.ts'),
        `
          import { defineConfig } from ${JSON.stringify(distIndexUrl)};
          const tag: string = 'node-ts';
          export default defineConfig({
            transformSvg(svg: string) {
              return svg.replace('<path ', \`<path data-runtime="\${tag}" \`);
            },
          });
        `,
      );
      writeFileSync(join(nodeTsRoot, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

      const assertTsUnsupportedError = (error: unknown): boolean => {
        const stderr = (error as { stderr?: string })?.stderr ?? '';
        assert.match(stderr, /Cannot load TypeScript config "iconify-gen\.config\.ts" on Node/);
        assert.match(stderr, /Node >= 22\.6/);
        return true;
      };

      if (nodeHasDefaultTs) {
        const tsCliOut = execFileSync('node', [distCliPath], { cwd: nodeTsRoot, encoding: 'utf8' });
        assert.ok(tsCliOut.includes('1 written'));
        assert.ok(readFileSync(join(nodeTsRoot, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8').includes('data-runtime="node-ts"'));

        // Verify clear error message when Node strip-types is disabled
        assert.throws(
          () => {
            execFileSync(
              'node',
              [
                '--no-experimental-strip-types',
                '-e',
                `import(${JSON.stringify(distIndexUrl)}).then(m => m.loadConfigAsync(${JSON.stringify(nodeTsRoot)})).catch(e => { console.error(e.message); process.exit(2); })`,
              ],
              { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
            );
          },
          assertTsUnsupportedError,
        );
      } else {
        // On older Node versions (e.g. Node 20), running CLI with a .ts config reports the clear upgrade error directly
        assert.throws(
          () => {
            execFileSync('node', [distCliPath], {
              cwd: nodeTsRoot,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            });
          },
          assertTsUnsupportedError,
        );
      }
    }
  });

  it('reloads edited .mjs, .ts, and .cjs configs live via createIncrementalSyncer and watchIcons', async () => {
    // 1. createIncrementalSyncer cache-busting across .ts, .mjs, and .cjs
    for (const ext of ['ts', 'mjs', 'cjs'] as const) {
      const root = createTempProject();
      const configPath = join(root, `iconify-gen.config.${ext}`);
      const makeConfig = (color: string) =>
        ext === 'cjs'
          ? `module.exports = { transformSvg: (svg) => svg.replaceAll('currentColor', '${color}') };\n`
          : ext === 'ts'
            ? `const color: string = '${color}';\nexport default { transformSvg: (svg: string): string => svg.replaceAll('currentColor', color) };\n`
            : `export default { transformSvg: (svg) => svg.replaceAll('currentColor', '${color}') };\n`;

      writeFileSync(configPath, makeConfig('#111111'));
      writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

      const syncer = createIncrementalSyncer({ cwd: root });
      const first = await syncer.fullSync();
      assert.equal(first.written, 1);

      const iconPath = join(root, 'src', 'icons', 'mdi', 'home.tsx');
      assert.ok(readFileSync(iconPath, 'utf8').includes('fill="#111111"'));

      // Overwrite with same byte length within the same millisecond to prove cache-busting works reliably
      writeFileSync(configPath, makeConfig('#222222'));
      const reloaded = await syncer.syncPaths([configPath]);
      assert.equal(reloaded.written, 1);
      assert.ok(readFileSync(iconPath, 'utf8').includes('fill="#222222"'));
    }

    // 2. watchIcons detects live edits to iconify-gen.config.mjs on disk and regenerates automatically
    const watchRoot = createTempProject();
    const watchConfigPath = join(watchRoot, 'iconify-gen.config.mjs');
    const watchIconPath = join(watchRoot, 'src', 'icons', 'mdi', 'home.tsx');

    writeFileSync(
      watchConfigPath,
      "export default { transformSvg: (svg) => svg.replaceAll('currentColor', '#aaaaaa') };\n",
    );
    writeFileSync(join(watchRoot, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

    let resolveInitial!: () => void;
    let resolveReload!: () => void;
    const initialDone = new Promise<void>(r => {
      resolveInitial = r;
    });
    const reloadDone = new Promise<void>(r => {
      resolveReload = r;
    });
    let syncCount = 0;
    const errors: unknown[] = [];

    const handle = watchIcons({
      cwd: watchRoot,
      debounceMs: 25,
      onSync: () => {
        syncCount += 1;
        if (syncCount === 1) {
          resolveInitial();
        } else if (existsSync(watchIconPath) && readFileSync(watchIconPath, 'utf8').includes('fill="#bbbbbb"')) {
          resolveReload();
        }
      },
      onError: err => errors.push(err),
    });

    try {
      await Promise.race([
        initialDone,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for initial watch sync')), 3000)),
      ]);
      assert.ok(readFileSync(watchIconPath, 'utf8').includes('fill="#aaaaaa"'));

      writeFileSync(
        watchConfigPath,
        "export default { transformSvg: (svg) => svg.replaceAll('currentColor', '#bbbbbb') };\n",
      );

      await Promise.race([
        reloadDone,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out waiting for config reload sync')), 3000)),
      ]);
      assert.deepEqual(errors, []);
      assert.ok(readFileSync(watchIconPath, 'utf8').includes('fill="#bbbbbb"'));
    } finally {
      handle.close();
    }
  });

  it('runs sync and async transformSvg hooks across local, fetch, and custom sources before JSX conversion and ID scoping', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'svg');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(
      join(svgDir, 'badge.svg'),
      '<svg viewBox="0 0 24 24"><title>Drop Me</title><path fill="#000" d="M2 2h20v20H2z"/></svg>',
    );
    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import Home from '~icons/mdi/home';
        import Spark from '~icons/remote-set/spark';
        import Badge from '~icons/brand/badge';
      `,
    );

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          prefix: 'remote-set',
          width: 24,
          height: 24,
          icons: {
            spark: { body: '<path stroke-width="2" fill="#000" d="M12 2L14 10L22 12L14 14L12 22L10 14L2 12L10 10Z"/>' },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;

    const seen: Array<{ set: string; name: string; source: string }> = [];

    const res = await generateIcons({
      cwd: root,
      fetch: true,
      customCollections: { brand: './svg' },
      async transformSvg(svg, ctx) {
        await Promise.resolve();
        seen.push(ctx);
        const stripped = svg.replace(/<title>[\s\S]*?<\/title>/g, '');
        const recolored = stripped.replaceAll('fill="#000"', 'fill="currentColor"');

        if (ctx.source === 'custom') {
          return `<defs><linearGradient id="accent"><stop offset="0%"/></linearGradient></defs>${recolored.replace('<path ', '<path fill="url(#accent)" stroke-linecap="round" ')}`;
        }

        return recolored.replace('<path ', `<path data-source="${ctx.source}" vector-effect="non-scaling-stroke" `);
      },
    });

    assert.equal(res.written, 3);
    assert.equal(res.fetched, 1);

    seen.sort((a, b) => `${a.set}:${a.name}`.localeCompare(`${b.set}:${b.name}`));
    assert.deepEqual(seen, [
      { set: 'brand', name: 'badge', source: 'custom' },
      { set: 'mdi', name: 'home', source: 'local' },
      { set: 'remote-set', name: 'spark', source: 'fetch' },
    ]);

    const homeOut = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(homeOut.includes('data-source="local"'));
    assert.ok(homeOut.includes('vectorEffect="non-scaling-stroke"'));
    assertValidTsx(homeOut, 'home.tsx');

    const sparkOut = readFileSync(join(root, 'src', 'icons', 'remote-set', 'spark.tsx'), 'utf8');
    assert.ok(sparkOut.includes('data-source="fetch"'));
    assert.ok(sparkOut.includes('fill="currentColor"'));
    assert.ok(sparkOut.includes('strokeWidth="2"'));
    assertValidTsx(sparkOut, 'spark.tsx');

    const badgeOut = readFileSync(join(root, 'src', 'icons', 'brand', 'badge.tsx'), 'utf8');
    assert.equal(badgeOut.includes('Drop Me'), false);
    assert.ok(badgeOut.includes('strokeLinecap="round"'));
    assert.ok(badgeOut.includes('const id = useId();'));
    assert.ok(badgeOut.includes('id={`${id}-accent`}'));
    assert.ok(badgeOut.includes('fill={`url(#${id}-accent)`}'));
    assertValidTsx(badgeOut, 'badge.tsx');

    // Sync transformSvg in raw renderMode + non-string validation
    const rawRoot = createTempProject();
    writeFileSync(join(rawRoot, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

    await generateIcons({
      cwd: rawRoot,
      renderMode: 'raw',
      transformSvg: svg => svg.replace('currentColor', '#123456'),
    });
    const rawHome = readFileSync(join(rawRoot, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(rawHome.includes('#123456'));
    assert.ok(rawHome.includes('dangerouslySetInnerHTML'));
    assertValidTsx(rawHome, 'home-raw.tsx');

    await assert.rejects(
      () =>
        generateIcons({
          cwd: rawRoot,
          transformSvg: (() => undefined) as unknown as (svg: string) => string,
        }),
      /transformSvg for "mdi:home" must return a string/,
    );
  });
});

describe('defaultProps', () => {
  it('emits default attributes before {...props} in both jsx and raw render modes without duplicating base attrs', () => {
    const jsxOut = renderIconFile({
      ref: { set: 'mdi', name: 'home' },
      body: '<path fill="currentColor" d="M10 20v-6h4v6h5v-8h3L12 3L2 12h3v8z"/>',
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      header: '/* test */',
      defaultProps: {
        'aria-hidden': true,
        focusable: false,
        className: 'icon',
        tabIndex: -1,
      },
    });

    assert.ok(jsxOut.includes('aria-hidden={true} focusable={false} className="icon" tabIndex={-1} {...props}'));
    assert.ok(jsxOut.indexOf('aria-hidden={true}') < jsxOut.indexOf('{...props}'));
    assertValidTsx(jsxOut, 'home-default-props.tsx');

    const rawOut = renderIconFile({
      ref: { set: 'mdi', name: 'home' },
      body: '<path fill="currentColor" d="M10 20v-6h4v6h5v-8h3L12 3L2 12h3v8z"/>',
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'raw',
      header: '/* test */',
      defaultProps: {
        'aria-hidden': true,
        focusable: false,
        width: 24,
      },
    });

    assert.ok(rawOut.includes('width={24}'));
    assert.equal(rawOut.includes('width="1em"'), false);
    assert.ok(rawOut.includes('aria-hidden={true}'));
    assert.ok(rawOut.includes('focusable={false}'));
    assert.ok(rawOut.indexOf('focusable={false}') < rawOut.indexOf('{...props}'));
    assertValidTsx(rawOut, 'home-default-props-raw.tsx');
  });

  it('loads defaultProps from iconify-gen.config.json and package.json#iconifyGen and merges programmatic overrides', async () => {
    // 1. iconify-gen.config.json
    const root1 = createTempProject();
    writeFileSync(join(root1, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");
    writeFileSync(
      join(root1, 'iconify-gen.config.json'),
      JSON.stringify({
        defaultProps: {
          'aria-hidden': true,
          focusable: false,
          className: 'cfg-icon',
        },
      }),
    );

    await generateIcons({ cwd: root1, defaultProps: { className: 'override-icon' } });
    const src1 = readFileSync(join(root1, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(src1.includes('aria-hidden={true} focusable={false} className="override-icon" {...props}'));
    assertValidTsx(src1, 'home-config.tsx');

    // 2. package.json#iconifyGen
    const root2 = createTempProject();
    writeFileSync(join(root2, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");
    writeFileSync(
      join(root2, 'package.json'),
      JSON.stringify({
        name: 'pkg-test',
        iconifyGen: {
          defaultProps: {
            role: 'img',
            'aria-hidden': true,
          },
        },
      }),
    );

    await generateIcons({ cwd: root2 });
    const src2 = readFileSync(join(root2, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(src2.includes('role="img" aria-hidden={true} {...props}'));
    assertValidTsx(src2, 'home-pkg.tsx');
  });

  it('rejects invalid or disallowed defaultProps attribute names', () => {
    assert.throws(
      () =>
        renderIconFile({
          ref: { set: 'mdi', name: 'home' },
          body: '<path d="M0 0"/>',
          viewBox: '0 0 24 24',
          format: 'tsx',
          renderMode: 'jsx',
          header: '/* test */',
          defaultProps: { 'bad attr': 'x' },
        }),
      /Invalid defaultProps attribute name/,
    );

    assert.throws(
      () =>
        renderIconFile({
          ref: { set: 'mdi', name: 'home' },
          body: '<path d="M0 0"/>',
          viewBox: '0 0 24 24',
          format: 'tsx',
          renderMode: 'jsx',
          header: '/* test */',
          defaultProps: { dangerouslySetInnerHTML: 'nope' },
        }),
      /Invalid defaultProps attribute name/,
    );
  });
});

describe('diagnostics & fuzzy suggestions', () => {
  it('computes Damerau-Levenshtein distance including adjacent transpositions and maxDistance cutoffs', () => {
    assert.equal(damerauLevenshteinDistance({ a: 'home', b: 'home', maxDistance: 3 }), 0);
    assert.equal(damerauLevenshteinDistance({ a: 'hmoe', b: 'home', maxDistance: 3 }), 1);
    assert.equal(damerauLevenshteinDistance({ a: 'hom', b: 'home', maxDistance: 3 }), 1);
    assert.equal(damerauLevenshteinDistance({ a: 'home-outlin', b: 'home-outline', maxDistance: 3 }), 1);
    assert.ok(damerauLevenshteinDistance({ a: 'abc', b: 'abcdefghij', maxDistance: 2 }) > 2);
  });

  it('ranks typos, prefix matches, and token swaps accurately and returns empty for unrelated names', () => {
    const candidates = [
      'home',
      'home-outline',
      'home-variant',
      'home-circle',
      'arrow-left',
      'arrow-right',
      'bell',
      'check',
    ];

    assert.deepEqual(suggestIconNames({ query: 'hom', candidates }), ['home', 'home-circle', 'home-outline']);
    assert.deepEqual(suggestIconNames({ query: 'hmoe', candidates }), ['home']);
    assert.deepEqual(suggestIconNames({ query: 'home-out', candidates }), ['home-outline', 'home']);
    assert.deepEqual(suggestIconNames({ query: 'left-arrow', candidates }), ['arrow-left']);
    assert.deepEqual(suggestIconNames({ query: 'arow-left', candidates }), ['arrow-left']);
    assert.deepEqual(suggestIconNames({ query: 'totally-unrelated-xyz', candidates }), []);
  });

  it('formats relative file:line locations and truncates beyond maxDisplay', () => {
    const cwd = resolve('/repo');
    const locations = [
      { file: resolve('/repo/src/A.tsx'), line: 2 },
      { file: resolve('/repo/src/components/B.tsx'), line: 10 },
      { file: resolve('/repo/src/C.tsx'), line: 4 },
      { file: resolve('/repo/src/D.tsx'), line: 8 },
      { file: resolve('/repo/src/E.tsx'), line: 12 },
    ];

    assert.equal(formatIconLocations({ locations: undefined, cwd }), '');
    assert.equal(formatIconLocations({ locations: [], cwd }), '');
    assert.equal(formatIconLocations({ locations: locations.slice(0, 1), cwd }), 'src/A.tsx:2');
    assert.equal(
      formatIconLocations({ locations, cwd, maxDisplay: 3 }),
      'src/A.tsx:2, src/components/B.tsx:10, src/C.tsx:4, +2 more',
    );
  });

  it('reports multiple import locations when an unknown icon is imported in several files', async () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'A.tsx'), "\nimport BadA from '~icons/mdi/hmoe';\n");
    writeFileSync(join(root, 'src', 'B.tsx'), "\n\n\nimport BadB from '~icons/mdi/hmoe';\n");

    await assert.rejects(
      () => generateIcons({ cwd: root }),
      error => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes('(imported at src/A.tsx:2, src/B.tsx:4)'));
        assert.ok(error.message.includes('Did you mean: home'));
        return true;
      },
    );
  });
});

describe('scale and sizeMode (aspect-ratio sizing)', () => {
  it('preserves 1em x 1em by default, scales square dimensions, and computes aspect ratio in aspect mode', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'assets');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(
      join(svgDir, 'wide-logo.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 32"><rect width="120" height="32" fill="currentColor"/></svg>',
    );
    writeFileSync(
      join(svgDir, 'tall-mark.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 24"><rect width="12" height="24" fill="currentColor"/></svg>',
    );
    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import WideLogo from '~icons/brand/wide-logo';
        import TallMark from '~icons/brand/tall-mark';
        import Home from '~icons/mdi/home';
      `,
    );

    // 1. Default behavior: backwards-compatible 1em x 1em
    await generateIcons({ cwd: root, customCollections: { brand: './assets' } });
    const wideDefault = readFileSync(join(root, 'src', 'icons', 'brand', 'wide-logo.tsx'), 'utf8');
    assert.ok(wideDefault.includes('width="1em" height="1em" viewBox="0 0 120 32"'));
    assertValidTsx(wideDefault, 'wide-default.tsx');

    // 2. scale: 1.25 with default square sizeMode
    await generateIcons({ cwd: root, customCollections: { brand: './assets' }, scale: 1.25 });
    const wideScaledSquare = readFileSync(join(root, 'src', 'icons', 'brand', 'wide-logo.tsx'), 'utf8');
    const homeScaledSquare = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(wideScaledSquare.includes('width="1.25em" height="1.25em" viewBox="0 0 120 32"'));
    assert.ok(homeScaledSquare.includes('width="1.25em" height="1.25em" viewBox="0 0 24 24"'));
    assertValidTsx(wideScaledSquare, 'wide-scaled-square.tsx');

    // 3. sizeMode: 'aspect' (default scale = 1)
    await generateIcons({ cwd: root, customCollections: { brand: './assets' }, sizeMode: 'aspect' });
    const wideAspect = readFileSync(join(root, 'src', 'icons', 'brand', 'wide-logo.tsx'), 'utf8');
    const tallAspect = readFileSync(join(root, 'src', 'icons', 'brand', 'tall-mark.tsx'), 'utf8');
    const homeAspect = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(wideAspect.includes('width="3.75em" height="1em" viewBox="0 0 120 32"'));
    assert.ok(tallAspect.includes('width="0.5em" height="1em" viewBox="0 0 12 24"'));
    assert.ok(homeAspect.includes('width="1em" height="1em" viewBox="0 0 24 24"'));
    assertValidTsx(wideAspect, 'wide-aspect.tsx');
    assertValidTsx(tallAspect, 'tall-aspect.tsx');

    // 4. sizeMode: 'aspect' + scale: 1.25 via config file
    writeFileSync(
      join(root, 'iconify-gen.config.json'),
      JSON.stringify({
        scale: 1.25,
        sizeMode: 'aspect',
        customCollections: { brand: './assets' },
      }),
    );
    await generateIcons({ cwd: root });
    const wideAspectScaled = readFileSync(join(root, 'src', 'icons', 'brand', 'wide-logo.tsx'), 'utf8');
    const homeAspectScaled = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(wideAspectScaled.includes('width="4.69em" height="1.25em" viewBox="0 0 120 32"'));
    assert.ok(homeAspectScaled.includes('width="1.25em" height="1.25em" viewBox="0 0 24 24"'));
    assertValidTsx(wideAspectScaled, 'wide-aspect-scaled.tsx');
  });

  it('rejects invalid non-positive or non-finite scale values', async () => {
    const root = createTempProject();
    await assert.rejects(() => generateIcons({ cwd: root, scale: 0 }), /Invalid scale/);
    await assert.rejects(() => generateIcons({ cwd: root, scale: -2 }), /Invalid scale/);
    await assert.rejects(() => generateIcons({ cwd: root, scale: Number.NaN }), /Invalid scale/);
  });
});

describe('currentColor normalization for customCollections', () => {
  it('replaces hardcoded hex, rgb/hsl, and named fill/stroke colors while preserving keywords and url(#...)', () => {
    const input = `
      <!-- <path fill="#000"/> -->
      <style>
        .ink { fill: #231f20; stroke: rgb(17, 24, 39); fill-opacity: 0.8; stroke-width: 2; }
        .keep { fill: none; stroke: url(#grad1); }
        .imp { fill: black !important; }
      </style>
      <defs>
        <linearGradient id="grad1">
          <stop offset="0%" stop-color="#38bdf8"/>
          <stop offset="100%" stop-color="#6366f1"/>
        </linearGradient>
      </defs>
      <path fill="#000" stroke="#111827" d="M0 0h10"/>
      <path fill="#fff8" stroke="#12345678" d="M0 1h10"/>
      <path fill="rgb(0, 0, 0)" stroke="rgba(10, 20, 30, 0.5)" d="M0 2h10"/>
      <path fill="hsl(210, 50%, 40%)" stroke="rebeccapurple" d="M0 3h10"/>
      <path fill='black' stroke='DarkSlateGray' d="M0 4h10"/>
      <path style="fill: #333; stroke: navy; stroke-width: 1.5; fill-opacity: 0.7" d="M0 5h10"/>
      <path fill="none" stroke="transparent" d="M0 6h10"/>
      <path fill="inherit" stroke="currentColor" d="M0 7h10"/>
      <path fill="url(#grad1)" stroke="var(--brand-stroke)" d="M0 8h10"/>
      <animate attributeName="opacity" from="0" to="1" fill="freeze"/>
    `;

    const normalized = normalizeSvgCurrentColor(input);

    // Comment preserved untouched
    assert.ok(normalized.includes('<!-- <path fill="#000"/> -->'));
    // <style> declarations normalized while keeping non-color rules & preserved values
    assert.ok(normalized.includes('.ink { fill: currentColor; stroke: currentColor; fill-opacity: 0.8; stroke-width: 2; }'));
    assert.ok(normalized.includes('.keep { fill: none; stroke: url(#grad1); }'));
    assert.ok(normalized.includes('.imp { fill: currentColor !important; }'));
    // Gradient stops preserved
    assert.ok(normalized.includes('stop-color="#38bdf8"'));
    assert.ok(normalized.includes('stop-color="#6366f1"'));
    // Hex, rgb, rgba, hsl, named colors replaced
    assert.ok(normalized.includes('<path fill="currentColor" stroke="currentColor" d="M0 0h10"/>'));
    assert.ok(normalized.includes('<path fill="currentColor" stroke="currentColor" d="M0 1h10"/>'));
    assert.ok(normalized.includes('<path fill="currentColor" stroke="currentColor" d="M0 2h10"/>'));
    assert.ok(normalized.includes('<path fill="currentColor" stroke="currentColor" d="M0 3h10"/>'));
    assert.ok(normalized.includes(`<path fill='currentColor' stroke='currentColor' d="M0 4h10"/>`));
    assert.ok(normalized.includes('style="fill: currentColor; stroke: currentColor; stroke-width: 1.5; fill-opacity: 0.7"'));
    // Preserved values untouched
    assert.ok(normalized.includes('<path fill="none" stroke="transparent" d="M0 6h10"/>'));
    assert.ok(normalized.includes('<path fill="inherit" stroke="currentColor" d="M0 7h10"/>'));
    assert.ok(normalized.includes('<path fill="url(#grad1)" stroke="var(--brand-stroke)" d="M0 8h10"/>'));
    assert.ok(normalized.includes('<animate attributeName="opacity" from="0" to="1" fill="freeze"/>'));
  });

  it('supports per-collection object config, top-level currentColor default with opt-out, useId compatibility, and Vite watcher', async () => {
    const root = createTempProject();
    const monoDir = join(root, 'assets', 'mono');
    const colorDir = join(root, 'assets', 'color');
    mkdirSync(monoDir, { recursive: true });
    mkdirSync(colorDir, { recursive: true });

    // Includes root fill="#111", inner hardcoded stroke, and a gradient url(#g1)
    writeFileSync(
      join(monoDir, 'glyph.svg'),
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#111111">
        <defs><linearGradient id="g1"><stop offset="0%" stop-color="#0ea5e9"/></linearGradient></defs>
        <path stroke="rgb(15, 23, 42)" fill="none" d="M2 2h20v20H2z"/>
        <circle cx="12" cy="12" r="5" fill="url(#g1)"/>
      </svg>`,
    );
    writeFileSync(
      join(colorDir, 'badge.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#ef4444"/></svg>',
    );

    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import Glyph from '~icons/mono/glyph';
        import Badge from '~icons/color/badge';
      `,
    );

    // 1. Per-collection object config via iconify-gen.config.json
    writeFileSync(
      join(root, 'iconify-gen.config.json'),
      JSON.stringify({
        customCollections: {
          mono: { dir: './assets/mono', currentColor: true },
          color: './assets/color',
        },
      }),
    );

    await generateIcons({ cwd: root });

    const glyphSource = readFileSync(join(root, 'src', 'icons', 'mono', 'glyph.tsx'), 'utf8');
    const badgeSource = readFileSync(join(root, 'src', 'icons', 'color', 'badge.tsx'), 'utf8');

    assert.ok(glyphSource.includes('fill="currentColor"'));
    assert.ok(glyphSource.includes('stroke="currentColor"'));
    assert.ok(glyphSource.includes('fill="none"'));
    assert.ok(glyphSource.includes('fill={`url(#${id}-g1)`}'));
    assert.ok(glyphSource.includes('stopColor="#0ea5e9"'));
    assert.equal(glyphSource.includes('#111111'), false);
    assert.equal(glyphSource.includes('rgb(15, 23, 42)'), false);
    assertValidTsx(glyphSource, 'glyph.tsx');

    // Non-normalized collection preserves its hex color
    assert.ok(badgeSource.includes('fill="#ef4444"'));
    assertValidTsx(badgeSource, 'badge.tsx');

    // 2. Top-level currentColor: true applies to string entries, while explicit currentColor: false opts out
    await generateIcons({
      cwd: root,
      currentColor: true,
      customCollections: {
        mono: './assets/mono',
        color: { dir: './assets/color', currentColor: false },
      },
    });

    const glyphTopLevel = readFileSync(join(root, 'src', 'icons', 'mono', 'glyph.tsx'), 'utf8');
    const badgeOptOut = readFileSync(join(root, 'src', 'icons', 'color', 'badge.tsx'), 'utf8');
    assert.ok(glyphTopLevel.includes('fill="currentColor"'));
    assert.ok(badgeOptOut.includes('fill="#ef4444"'));

    // 3. Vite plugin configureServer watches resolved dirs from object customCollections
    const plugin = iconifyGen({
      cwd: root,
      log: false,
      customCollections: {
        mono: { dir: './assets/mono', currentColor: true },
      },
    });
    const addedDirs: string[] = [];
    plugin.configureServer({
      watcher: {
        on() {},
        add(paths) {
          addedDirs.push(...(Array.isArray(paths) ? paths : [paths]));
        },
      },
    });
    assert.ok(addedDirs.includes(resolve(root, 'assets', 'mono')));
  });
});

describe('React 18 forwardRef option', () => {
  it('wraps tsx and jsx components in forwardRef across jsx/raw modes while preserving displayName, defaultProps, and useId', () => {
    const plainBody = '<path fill="currentColor" d="M10 20v-6h4v6h5v-8h3L12 3L2 12h3v8z"/>';
    const gradBody =
      '<defs><linearGradient id="g"><stop offset="0%" stop-color="#fff"/></linearGradient></defs><rect width="24" height="24" fill="url(#g)"/>';

    // 1. TSX + JSX + plain (no useId)
    const tsxPlain = renderIconFile({
      ref: { set: 'mdi', name: 'home' },
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      header: '/* test */',
      forwardRef: true,
      defaultProps: { 'aria-hidden': true },
    });
    assert.ok(tsxPlain.includes("import { forwardRef, type SVGProps } from 'react';"));
    assert.equal(tsxPlain.includes('useId'), false);
    assert.ok(tsxPlain.includes('const Home = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>((props, ref) => {'));
    assert.ok(tsxPlain.includes('aria-hidden={true} {...props} ref={ref}>'));
    assert.ok(tsxPlain.includes('Home.displayName = "mdi:home";'));
    assert.ok(tsxPlain.includes('export default Home;'));
    assertValidTsx(tsxPlain, 'home-forward-ref.tsx');

    // 2. TSX + JSX + SVG IDs (forwardRef + useId)
    const tsxIds = renderIconFile({
      ref: { set: 'brand', name: '24-grad' },
      body: gradBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      header: '/* test */',
      forwardRef: true,
    });
    assert.ok(tsxIds.includes("import { forwardRef, useId, type SVGProps } from 'react';"));
    assert.ok(tsxIds.includes('const Icon24Grad = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>((props, ref) => {'));
    assert.ok(tsxIds.includes('const id = useId();'));
    assert.ok(tsxIds.includes('ref={ref}'));
    assert.ok(tsxIds.includes('Icon24Grad.displayName = "brand:24-grad";'));
    assert.ok(tsxIds.includes('export default Icon24Grad;'));
    assertValidTsx(tsxIds, '24-grad-forward-ref.tsx');

    // 3. JSX + JSX + plain (no TS generics)
    const jsxPlain = renderIconFile({
      ref: { set: 'mdi', name: 'home' },
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'jsx',
      header: '/* test */',
      forwardRef: true,
    });
    assert.ok(jsxPlain.includes("import { forwardRef } from 'react';"));
    assert.equal(jsxPlain.includes('SVGProps'), false);
    assert.ok(jsxPlain.includes('const Home = forwardRef((props, ref) => {'));
    assert.ok(jsxPlain.includes('{...props} ref={ref}>'));
    assert.ok(jsxPlain.includes('Home.displayName = "mdi:home";'));
    assert.ok(jsxPlain.includes('export default Home;'));
    assertValidTsx(jsxPlain, 'home-forward-ref.jsx');

    // 4. JSX + JSX + SVG IDs
    const jsxIds = renderIconFile({
      ref: { set: 'brand', name: 'logo' },
      body: gradBody,
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'jsx',
      header: '/* test */',
      forwardRef: true,
    });
    assert.ok(jsxIds.includes("import { forwardRef, useId } from 'react';"));
    assert.ok(jsxIds.includes('const id = useId();'));
    assertValidTsx(jsxIds, 'logo-forward-ref.jsx');

    // 5. TSX + raw renderMode + forwardRef + useId
    const tsxRaw = renderIconFile({
      ref: { set: 'brand', name: 'logo' },
      body: gradBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'raw',
      header: '/* test */',
      forwardRef: true,
      defaultProps: { focusable: false },
    });
    assert.ok(tsxRaw.includes("import { forwardRef, useId, type SVGProps } from 'react';"));
    assert.ok(tsxRaw.includes('focusable={false}'));
    assert.ok(tsxRaw.includes('{...props}'));
    assert.ok(tsxRaw.includes('ref={ref}'));
    assert.ok(tsxRaw.includes('dangerouslySetInnerHTML='));
    assert.ok(tsxRaw.includes('Logo.displayName = "brand:logo";'));
    assert.ok(tsxRaw.includes('export default Logo;'));
    assertValidTsx(tsxRaw, 'logo-raw-forward-ref.tsx');
  });

  it('supports forwardRef via generateIcons config and CLI flags (--forward-ref, --scale, --size-mode, --current-color)', async () => {
    const cliPath = resolve(process.cwd(), 'dist', 'cli.js');
    if (!existsSync(cliPath)) return;

    const help = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
    assert.ok(help.includes('--forward-ref'));
    assert.ok(help.includes('--scale'));
    assert.ok(help.includes('--size-mode'));
    assert.ok(help.includes('--current-color'));

    const root = createTempProject();
    mkdirSync(join(root, 'svg'), { recursive: true });
    writeFileSync(
      join(root, 'svg', 'wordmark.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 32"><path fill="#000000" d="M0 0h120v32H0z"/></svg>',
    );
    writeFileSync(join(root, 'src', 'App.tsx'), "import Wordmark from '~icons/brand/wordmark';\n");

    const output = execFileSync(
      process.execPath,
      [cliPath, '--custom', 'brand=./svg', '--current-color', '--size-mode', 'aspect', '--scale', '1.25', '--forward-ref'],
      { cwd: root, encoding: 'utf8' },
    );

    assert.ok(output.includes('1 written'));
    const source = readFileSync(join(root, 'src', 'icons', 'brand', 'wordmark.tsx'), 'utf8');
    assert.ok(source.includes("import { forwardRef, type SVGProps } from 'react';"));
    assert.ok(source.includes('width="4.69em" height="1.25em" viewBox="0 0 120 32" {...props} ref={ref}'));
    assert.ok(source.includes('fill="currentColor"'));
    assert.ok(source.includes('Wordmark.displayName = "brand:wordmark";'));
    assert.ok(source.includes('export default Wordmark;'));
    assertValidTsx(source, 'wordmark.tsx');

    // Also verify forwardRef via iconify-gen.config.json
    const rootCfg = createTempProject();
    writeFileSync(join(rootCfg, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");
    writeFileSync(join(rootCfg, 'iconify-gen.config.json'), JSON.stringify({ forwardRef: true }));

    await generateIcons({ cwd: rootCfg });
    const cfgHome = readFileSync(join(rootCfg, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(cfgHome.includes("import { forwardRef, type SVGProps } from 'react';"));
    assert.ok(cfgHome.includes('const Home = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>((props, ref) => {'));
    assertValidTsx(cfgHome, 'home-cfg-forward-ref.tsx');
  });
});

describe('include option & typed barrel', () => {
  it('parseIconRef parses set:name and set/name formats and rejects malformed entries', () => {
    assert.deepEqual(parseIconRef('mdi:home'), { set: 'mdi', name: 'home' });
    assert.deepEqual(parseIconRef('solar/star-linear'), { set: 'solar', name: 'star-linear' });
    assert.deepEqual(parseIconRef('  MDI:Arrow_Left  '), { set: 'mdi', name: 'arrow_left' });

    for (const bad of ['', '   ', 'mdi', 'mdi:', ':home', 'mdi/a/b', 'mdi:a/b', '../mdi/home', 'mdi/..', 'mdi:bad name']) {
      assert.throws(() => parseIconRef(bad), /Invalid include icon/);
    }
  });

  it('merges include with scanned imports across local, custom, and fetched icons and never prunes included icons', async () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');
    const svgDir = join(root, 'assets');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(join(svgDir, 'mark.svg'), '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>');

    writeFileSync(
      appFile,
      `
        import Home from '~icons/mdi/home';
        import Check from '~icons/mdi/check';
      `,
    );

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          prefix: 'solar',
          width: 24,
          height: 24,
          icons: {
            'star-linear': { body: '<path fill="currentColor" d="M12 2l3 7h7l-5.5 4 2 7L12 16l-6.5 4 2-7L2 9h7z"/>' },
          },
        }),
        { status: 200 },
      )) as typeof fetch;

    const first = await generateIcons({
      cwd: root,
      fetch: true,
      customCollections: { brand: './assets' },
      include: ['mdi:home', 'mdi/bell', 'solar/star-linear', 'brand:mark', 'MDI:HOME'],
    });

    assert.equal(first.written, 5);
    assert.equal(first.fetched, 1);
    assert.equal(first.pruned, 0);
    assert.equal(first.total, 5);
    assert.deepEqual(
      first.icons.map(({ set, name }) => ({ set, name })),
      [
        { set: 'brand', name: 'mark' },
        { set: 'mdi', name: 'bell' },
        { set: 'mdi', name: 'check' },
        { set: 'mdi', name: 'home' },
        { set: 'solar', name: 'star-linear' },
      ],
    );

    // Remove ALL static imports from source: only mdi:check (not in include) should be pruned!
    writeFileSync(appFile, 'export const Empty = () => null;\n');

    const afterRemove = await generateIcons({
      cwd: root,
      fetch: false,
      customCollections: { brand: './assets' },
      include: ['mdi:home', 'mdi/bell', 'solar/star-linear', 'brand:mark'],
    });

    assert.equal(afterRemove.written, 0);
    assert.equal(afterRemove.unchanged, 4);
    assert.equal(afterRemove.pruned, 1);
    assert.equal(afterRemove.total, 4);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.tsx')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'solar', 'star-linear.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'mark.tsx')), true);
  });

  it('validates malformed include entries and config file options', async () => {
    const root = createTempProject();

    await assert.rejects(
      () => generateIcons({ cwd: root, include: ['mdi:home', 'malformed-entry'] }),
      /Invalid include icon "malformed-entry"/,
    );

    await assert.rejects(
      () => generateIcons({ cwd: root, barrel: '   ' }),
      /Invalid "barrel" option/,
    );

    writeFileSync(join(root, 'iconify-gen.config.json'), JSON.stringify({ include: 'mdi:home' }));
    await assert.rejects(() => generateIcons({ cwd: root }), /Invalid "include" option in config/);

    writeFileSync(join(root, 'iconify-gen.config.json'), JSON.stringify({ barrel: 123 }));
    await assert.rejects(() => generateIcons({ cwd: root }), /Invalid "barrel" option in config/);
  });

  it('emits a strictly typed TS barrel and plain JS barrel, handles collisions, --check, and zero-icon removal', async () => {
    const root = createTempProject();
    writeFileSync(
      join(root, 'iconify-gen.config.json'),
      JSON.stringify({
        include: ['mdi:home', 'mdi/arrow-left', 'mdi:delete'],
        barrel: true,
      }),
    );

    const checkInitial = await generateIcons({ cwd: root, check: true });
    assert.equal(checkInitial.written, 3);
    assert.equal(checkInitial.barrel, 'written');
    assert.equal(checkInitial.outOfDate, true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'index.ts')), false);

    const generated = await generateIcons({ cwd: root });
    assert.equal(generated.written, 3);
    assert.equal(generated.barrel, 'written');
    assert.equal(generated.outOfDate, true);
    assert.ok(formatSummary(generated).includes('barrel updated'));

    const barrelPath = join(root, 'src', 'icons', 'index.ts');
    const barrelSource = readFileSync(barrelPath, 'utf8');
    assert.ok(barrelSource.startsWith(DEFAULT_HEADER));
    assert.ok(barrelSource.includes("import MdiArrowLeft from './mdi/arrow-left';"));
    assert.ok(barrelSource.includes("import MdiDelete from './mdi/delete';"));
    assert.ok(barrelSource.includes("import MdiHome from './mdi/home';"));
    assert.ok(barrelSource.includes('export { MdiArrowLeft, MdiDelete, MdiHome };'));
    assert.ok(barrelSource.includes("'mdi:arrow-left': MdiArrowLeft,"));
    assert.ok(barrelSource.includes("'mdi:delete': MdiDelete,"));
    assert.ok(barrelSource.includes("'mdi:home': MdiHome,"));
    assert.ok(barrelSource.includes('} as const;'));
    assert.ok(barrelSource.includes('export type IconName = keyof typeof icons;'));
    assert.ok(barrelSource.includes('export function getIcon<K extends IconName>(name: K): (typeof icons)[K]'));
    assertValidTsx(barrelSource, 'index.ts');

    // Full TypeScript semantic typecheck against generated icons + barrel
    const reactStubPath = join(root, 'react-stub.d.ts');
    const validConsumerPath = join(root, 'src', 'valid-consumer.ts');
    const invalidConsumerPath = join(root, 'src', 'invalid-consumer.ts');
    writeFileSync(
      reactStubPath,
      [
        "declare module 'react' {",
        '  export type SVGProps<T> = Record<string, unknown>;',
        '  export function useId(): string;',
        '}',
        'declare namespace JSX {',
        '  interface IntrinsicElements { [elemName: string]: unknown; }',
        '}',
      ].join('\n'),
    );
    writeFileSync(
      validConsumerPath,
      [
        "import { getIcon, icons, MdiHome, type IconName } from './icons';",
        "const name: IconName = 'mdi:home';",
        'export const A = icons[name];',
        "export const B = getIcon('mdi:arrow-left');",
        'export const C = MdiHome;',
      ].join('\n'),
    );
    writeFileSync(
      invalidConsumerPath,
      [
        "import { getIcon, type IconName } from './icons';",
        "export const badName: IconName = 'mdi:not-generated';",
        "export const badCall = getIcon('mdi:not-generated');",
      ].join('\n'),
    );

    const compilerOptions: ts.CompilerOptions = {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
    };

    const validProgram = ts.createProgram([reactStubPath, barrelPath, validConsumerPath], compilerOptions);
    const validDiagnostics = ts
      .getPreEmitDiagnostics(validProgram)
      .filter(d => d.file && (resolve(d.file.fileName) === resolve(barrelPath) || resolve(d.file.fileName) === resolve(validConsumerPath)))
      .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    assert.deepEqual(validDiagnostics, [], `Expected barrel and valid consumer to typecheck cleanly`);

    const invalidProgram = ts.createProgram([reactStubPath, barrelPath, invalidConsumerPath], compilerOptions);
    const invalidDiagnostics = ts
      .getPreEmitDiagnostics(invalidProgram)
      .filter(d => d.file && resolve(d.file.fileName) === resolve(invalidConsumerPath))
      .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    assert.equal(invalidDiagnostics.length, 2, 'Expected invalid IconName usage to fail typechecking');

    // Clean up temporary consumer test files before remaining assertions
    rmSync(reactStubPath);
    rmSync(validConsumerPath);
    rmSync(invalidConsumerPath);

    // Clean second run & --check
    const checkClean = await generateIcons({ cwd: root, check: true });
    assert.equal(checkClean.written, 0);
    assert.equal(checkClean.unchanged, 3);
    assert.equal(checkClean.barrel, 'unchanged');
    assert.equal(checkClean.outOfDate, false);

    // Modifying the barrel makes --check fail without modifying disk
    writeFileSync(barrelPath, `${DEFAULT_HEADER}\nexport const icons = {} as const;\n`);
    const checkStaleBarrel = await generateIcons({ cwd: root, check: true });
    assert.equal(checkStaleBarrel.written, 0);
    assert.equal(checkStaleBarrel.unchanged, 3);
    assert.equal(checkStaleBarrel.pruned, 0);
    assert.equal(checkStaleBarrel.barrel, 'written');
    assert.equal(checkStaleBarrel.outOfDate, true);

    // Syncing restores barrel
    const restored = await generateIcons({ cwd: root });
    assert.equal(restored.written, 0);
    assert.equal(restored.barrel, 'written');
    assert.equal(restored.outOfDate, true);

    // Zero icons remain: --check flags stale barrel without deleting, normal run deletes barrel cleanly
    const checkZero = await generateIcons({ cwd: root, include: [], barrel: true, check: true });
    assert.equal(checkZero.pruned, 3);
    assert.equal(checkZero.barrel, 'removed');
    assert.equal(checkZero.outOfDate, true);
    assert.equal(existsSync(barrelPath), true);

    const prunedZero = await generateIcons({ cwd: root, include: [], barrel: true });
    assert.equal(prunedZero.pruned, 3);
    assert.equal(prunedZero.total, 0);
    assert.equal(prunedZero.barrel, 'removed');
    assert.equal(prunedZero.outOfDate, true);
    assert.ok(formatSummary(prunedZero).includes('barrel removed'));
    assert.equal(existsSync(barrelPath), false);

    // Re-running at zero icons is a clean no-op
    const zeroAgain = await generateIcons({ cwd: root, include: [], barrel: true, check: true });
    assert.equal(zeroAgain.outOfDate, false);
    assert.equal(zeroAgain.barrel, 'unchanged');

    // JSX format emits <outDir>/index.js without TS syntax
    const jsResult = await generateIcons({
      cwd: root,
      format: 'jsx',
      include: ['mdi:home'],
      barrel: true,
    });
    assert.equal(jsResult.written, 1);
    assert.equal(jsResult.barrel, 'written');
    const jsBarrelPath = join(root, 'src', 'icons', 'index.js');
    assert.equal(existsSync(jsBarrelPath), true);
    const jsBarrelSource = readFileSync(jsBarrelPath, 'utf8');
    assert.ok(jsBarrelSource.startsWith(DEFAULT_HEADER));
    assert.equal(jsBarrelSource.includes('as const'), false);
    assert.equal(jsBarrelSource.includes('export type'), false);
    assert.ok(jsBarrelSource.includes('export function getIcon(name)'));
    assertValidTsx(jsBarrelSource, 'index.js');

    // Identifier collision disambiguation & digit-leading sets in renderBarrelFile
    const collided = renderBarrelFile({
      refs: [
        { set: '3d', name: '24-hours' },
        { set: 'foo-bar', name: 'baz' },
        { set: 'foo', name: 'bar-baz' },
        { set: 'icon', name: 'name' },
      ],
      outDir: join(root, 'src', 'icons'),
      barrelPath: join(root, 'src', 'icons', 'index.ts'),
      format: 'tsx',
      header: DEFAULT_HEADER,
    });
    assert.ok(collided.includes("import Icon3d24Hours from './3d/24-hours';"));
    assert.ok(collided.includes("import FooBarBaz from './foo/bar-baz';"));
    assert.ok(collided.includes("import FooBarBaz_2 from './foo-bar/baz';"));
    assert.ok(collided.includes("import IconName_2 from './icon/name';"));
    assertValidTsx(collided, 'collided.ts');
  });

  it('never treats a .tsx barrel inside outDir as an unused icon component and supports barrels outside outDir', async () => {
    const root = createTempProject();

    // Case 1: .tsx barrel inside outDir (would match .tsx pruning filter if not protected!)
    const insideResult = await generateIcons({
      cwd: root,
      include: ['mdi:home'],
      barrel: 'src/icons/index.tsx',
    });
    assert.equal(insideResult.written, 1);
    assert.equal(insideResult.pruned, 0);
    assert.equal(insideResult.barrel, 'written');

    const tsxBarrelPath = join(root, 'src', 'icons', 'index.tsx');
    assert.equal(existsSync(tsxBarrelPath), true);

    const secondInside = await generateIcons({
      cwd: root,
      include: ['mdi:home'],
      barrel: 'src/icons/index.tsx',
      check: true,
    });
    assert.equal(secondInside.pruned, 0);
    assert.equal(secondInside.barrel, 'unchanged');
    assert.equal(secondInside.outOfDate, false);
    assert.equal(existsSync(tsxBarrelPath), true);

    // Case 2: barrel outside outDir (inside src/) uses relative POSIX imports and isn't scanned
    const outsideResult = await generateIcons({
      cwd: root,
      include: ['mdi:home', 'mdi:bell'],
      barrel: 'src/lib/icon-registry.ts',
    });
    assert.equal(outsideResult.barrel, 'written');
    const outsideBarrel = readFileSync(join(root, 'src', 'lib', 'icon-registry.ts'), 'utf8');
    assert.ok(outsideBarrel.includes("import MdiBell from '../icons/mdi/bell';"));
    assert.ok(outsideBarrel.includes("import MdiHome from '../icons/mdi/home';"));
    assertValidTsx(outsideBarrel, 'icon-registry.ts');
  });

  it('createIncrementalSyncer preserves included icons, updates barrel on add/remove, refreshes included custom SVGs, and removes barrel at zero icons', async () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');
    const svgDir = join(root, 'assets');
    mkdirSync(svgDir, { recursive: true });
    const brandSvg = join(svgDir, 'badge.svg');
    writeFileSync(brandSvg, '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>');

    writeFileSync(
      appFile,
      `
        import Home from '~icons/mdi/home';
        import Check from '~icons/mdi/check';
      `,
    );

    const barrelPath = join(root, 'src', 'icons', 'index.ts');
    const syncer = createIncrementalSyncer({
      cwd: root,
      customCollections: { brand: './assets' },
      include: ['mdi:home', 'brand:badge'],
      barrel: true,
    });

    const init = await syncer.fullSync();
    assert.equal(init.written, 3);
    assert.equal(init.total, 3);
    assert.equal(init.barrel, 'written');
    assert.equal(existsSync(barrelPath), true);
    let barrelSrc = readFileSync(barrelPath, 'utf8');
    assert.ok(barrelSrc.includes("'brand:badge': BrandBadge,"));
    assert.ok(barrelSrc.includes("'mdi:check': MdiCheck,"));
    assert.ok(barrelSrc.includes("'mdi:home': MdiHome,"));

    // Removing mdi:home (which is in include) and mdi:check (not in include) while adding mdi:bell:
    // mdi:home must NOT be pruned, mdi:check MUST be pruned, mdi:bell MUST be added, and barrel MUST update!
    writeFileSync(appFile, "import Bell from '~icons/mdi/bell';\n");
    const editRes = await syncer.syncPaths([appFile]);
    assert.equal(editRes.written, 1);
    assert.equal(editRes.pruned, 1);
    assert.equal(editRes.total, 3);
    assert.equal(editRes.barrel, 'written');
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.tsx')), false);

    barrelSrc = readFileSync(barrelPath, 'utf8');
    assert.ok(barrelSrc.includes("'brand:badge': BrandBadge,"));
    assert.ok(barrelSrc.includes("'mdi:bell': MdiBell,"));
    assert.ok(barrelSrc.includes("'mdi:home': MdiHome,"));
    assert.equal(barrelSrc.includes('mdi:check'), false);
    assertValidTsx(barrelSrc, 'index.ts');

    // Editing included custom SVG (not imported in any source file) still refreshes its component!
    writeFileSync(brandSvg, '<svg viewBox="0 0 16 16"><rect width="16" height="16"/></svg>');
    const svgEditRes = await syncer.syncPaths([brandSvg]);
    assert.equal(svgEditRes.written, 1);
    assert.equal(svgEditRes.pruned, 0);
    assert.ok(readFileSync(join(root, 'src', 'icons', 'brand', 'badge.tsx'), 'utf8').includes('<rect'));

    // Removing all source imports still preserves included icons and barrel
    writeFileSync(appFile, 'export const Empty = () => null;\n');
    const clearSrcRes = await syncer.syncPaths([appFile]);
    assert.equal(clearSrcRes.pruned, 1); // mdi:bell pruned
    assert.equal(clearSrcRes.total, 2); // brand:badge + mdi:home remain
    assert.equal(clearSrcRes.barrel, 'written');
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'badge.tsx')), true);
    assert.equal(existsSync(barrelPath), true);

    // Syncer with no include removes barrel cleanly when the last source icon is removed
    const root2 = createTempProject();
    const app2 = join(root2, 'src', 'App.tsx');
    const barrel2 = join(root2, 'src', 'lib', 'barrel.ts');
    writeFileSync(app2, "import Home from '~icons/mdi/home';\n");

    const syncer2 = createIncrementalSyncer({ cwd: root2, barrel: 'src/lib/barrel.ts' });
    const init2 = await syncer2.fullSync();
    assert.equal(init2.written, 1);
    assert.equal(init2.barrel, 'written');
    assert.equal(existsSync(barrel2), true);

    // Watch events targeting the barrel file itself are ignored as a no-op
    const barrelEventRes = await syncer2.syncPaths([barrel2]);
    assert.equal(barrelEventRes.written, 0);
    assert.equal(barrelEventRes.pruned, 0);
    assert.equal(barrelEventRes.outOfDate, false);

    // Removing the last icon removes the barrel too
    writeFileSync(app2, 'export const Empty = () => null;\n');
    const removeLastRes = await syncer2.syncPaths([app2]);
    assert.equal(removeLastRes.pruned, 1);
    assert.equal(removeLastRes.total, 0);
    assert.equal(removeLastRes.barrel, 'removed');
    assert.equal(removeLastRes.outOfDate, true);
    assert.equal(existsSync(barrel2), false);
  });
});

describe('inspectIcons & CLI inspection (list / --stats / --json)', () => {
  it('inspects local, custom, and remote icons, tracks importers, statuses, unused files, and stats', async () => {
    const root = createTempProject();
    const nestedDir = join(root, 'src', 'components');
    const svgDir = join(root, 'assets', 'svg');
    mkdirSync(nestedDir, { recursive: true });
    mkdirSync(svgDir, { recursive: true });

    const logoSvgPath = join(svgDir, 'logo.svg');
    writeFileSync(
      logoSvgPath,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
        <defs><linearGradient id="g"><stop offset="0%" stop-color="#000"/><stop offset="100%" stop-color="#fff"/></linearGradient></defs>
        <rect width="32" height="32" fill="url(#g)"/>
        <circle cx="16" cy="16" r="10" fill="#38bdf8"/>
      </svg>`,
    );

    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import Home from '~icons/mdi/home';
        import Check from '~icons/mdi/check';
        import Logo from '~icons/brand/logo';
        import Star from '~icons/lucide/star';
      `,
    );

    writeFileSync(
      join(nestedDir, 'Nav.tsx'),
      `
        import Home from '~icons/mdi/home';
        import Logo from '~icons/brand/logo';
      `,
    );

    // Hand-written file in outDir (must NOT be flagged as unused)
    mkdirSync(join(root, 'src', 'icons'), { recursive: true });
    writeFileSync(join(root, 'src', 'icons', 'custom-helper.tsx'), 'export const Helper = () => null;\n');

    // Before generating: all icons should be missing, 0 bytes, offline (no fetch)
    globalThis.fetch = (async () => {
      throw new Error('inspectIcons must never call fetch()');
    }) as typeof fetch;

    const before = await inspectIcons({
      cwd: root,
      customCollections: { brand: './assets/svg' },
    });

    assert.equal(before.outDir, 'src/icons');
    assert.equal(before.prefix, '~icons');
    assert.equal(before.format, 'tsx');
    assert.equal(before.outOfSync, true);
    assert.equal(before.totals.icons, 4);
    assert.equal(before.totals.sets, 3);
    assert.equal(before.totals.bytes, 0);
    assert.equal(before.totals.missing, 4);
    assert.equal(before.totals.synced, 0);
    assert.equal(before.totals.outOfDate, 0);
    assert.equal(before.totals.unused, 0);
    assert.equal(before.totals.outOfSync, 4);
    assert.deepEqual(before.largest, []);

    const byIdBefore = new Map(before.icons.map(icon => [icon.id, icon]));
    assert.equal(byIdBefore.get('brand:logo')?.source, 'custom');
    assert.equal(byIdBefore.get('mdi:home')?.source, 'local');
    assert.equal(byIdBefore.get('lucide:star')?.source, 'remote');
    assert.deepEqual(byIdBefore.get('mdi:home')?.importedBy, ['src/App.tsx', 'src/components/Nav.tsx']);
    assert.deepEqual(byIdBefore.get('brand:logo')?.importedBy, ['src/App.tsx', 'src/components/Nav.tsx']);
    assert.deepEqual(byIdBefore.get('mdi:check')?.importedBy, ['src/App.tsx']);

    // Now generate all icons (mocking fetch only for generateIcons)
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          prefix: 'lucide',
          width: 24,
          height: 24,
          icons: {
            star: { body: '<path fill="none" stroke="currentColor" d="M12 2l3 7h7l-5.5 4 2 7L12 16l-6.5 4 2-7L2 9h7z"/>' },
          },
        }),
        { status: 200 },
      )) as typeof fetch;

    await generateIcons({
      cwd: root,
      fetch: true,
      customCollections: { brand: './assets/svg' },
    });

    // inspectIcons must remain 100% offline even with remote icons on disk
    globalThis.fetch = (async () => {
      throw new Error('inspectIcons must stay offline');
    }) as typeof fetch;

    const synced = await inspectIcons({
      cwd: root,
      customCollections: { brand: './assets/svg' },
    });

    assert.equal(synced.outOfSync, false);
    assert.equal(synced.totals.icons, 4);
    assert.equal(synced.totals.synced, 4);
    assert.equal(synced.totals.missing, 0);
    assert.equal(synced.totals.outOfDate, 0);
    assert.equal(synced.totals.unused, 0);
    assert.equal(synced.totals.outOfSync, 0);
    assert.ok(synced.totals.bytes > 0);
    assert.equal(synced.largest.length, 4);
    assert.ok(synced.largest[0]!.bytes >= synced.largest[1]!.bytes);

    assert.deepEqual(
      synced.sets.map(s => ({ set: s.set, source: s.source, count: s.count, synced: s.synced })),
      [
        { set: 'brand', source: 'custom', count: 1, synced: 1 },
        { set: 'lucide', source: 'remote', count: 1, synced: 1 },
        { set: 'mdi', source: 'local', count: 2, synced: 2 },
      ],
    );

    // Introduce drift:
    // 1. Modify custom SVG so brand:logo becomes out-of-date
    writeFileSync(logoSvgPath, '<svg viewBox="0 0 32 32"><rect width="32" height="32"/></svg>');
    // 2. Corrupt generated local icon so mdi:check becomes out-of-date
    writeFileSync(join(root, 'src', 'icons', 'mdi', 'check.tsx'), `${DEFAULT_HEADER}\nexport default function Check() { return null; }\n`);
    // 3. Add an unused generated icon file
    const unusedPath = join(root, 'src', 'icons', 'mdi', 'bell.tsx');
    const unusedContent = `${DEFAULT_HEADER}\nexport default function Bell() { return null; }\n`;
    writeFileSync(unusedPath, unusedContent);
    // 4. Add a new missing icon import
    writeFileSync(join(nestedDir, 'Nav.tsx'), "import Home from '~icons/mdi/home';\nimport Logo from '~icons/brand/logo';\nimport Alert from '~icons/mdi/alert';\n");

    const drifted = await inspectIcons({
      cwd: root,
      customCollections: { brand: './assets/svg' },
    });

    assert.equal(drifted.outOfSync, true);
    assert.equal(drifted.totals.icons, 5);
    assert.equal(drifted.totals.synced, 2); // mdi:home, lucide:star
    assert.equal(drifted.totals.missing, 1); // mdi:alert
    assert.equal(drifted.totals.outOfDate, 2); // brand:logo, mdi:check
    assert.equal(drifted.totals.unused, 1); // src/icons/mdi/bell.tsx
    assert.equal(drifted.totals.unusedBytes, Buffer.byteLength(unusedContent, 'utf8'));
    assert.equal(drifted.totals.outOfSync, 4);
    assert.deepEqual(drifted.unused, [
      { file: 'src/icons/mdi/bell.tsx', bytes: Buffer.byteLength(unusedContent, 'utf8') },
    ]);

    const byIdDrifted = new Map(drifted.icons.map(icon => [icon.id, icon]));
    assert.equal(byIdDrifted.get('brand:logo')?.status, 'out-of-date');
    assert.equal(byIdDrifted.get('mdi:check')?.status, 'out-of-date');
    assert.equal(byIdDrifted.get('mdi:alert')?.status, 'missing');
    assert.equal(byIdDrifted.get('mdi:alert')?.bytes, 0);
    assert.equal(byIdDrifted.get('mdi:home')?.status, 'synced');
    assert.equal(byIdDrifted.get('lucide:star')?.status, 'synced');

    // Formatting helpers
    assert.equal(formatBytes(512), '512 B');
    assert.equal(formatBytes(2048), '2.0 KB');
    assert.equal(formatBytes(1024 * 1024 * 1.5), '1.50 MB');

    const listOutput = formatInspectList(drifted);
    assert.ok(listOutput.includes('brand (custom'));
    assert.ok(listOutput.includes('mdi (local'));
    assert.ok(listOutput.includes('lucide (remote'));
    assert.ok(listOutput.includes('out-of-date'));
    assert.ok(listOutput.includes('missing'));
    assert.ok(listOutput.includes('Unused generated files (1'));
    assert.ok(listOutput.includes('src/icons/mdi/bell.tsx'));
    assert.equal(listOutput.includes('src/components/Nav.tsx'), false);

    const listWithFiles = formatInspectList(drifted, { showFiles: true });
    assert.ok(listWithFiles.includes('src/App.tsx'));
    assert.ok(listWithFiles.includes('src/components/Nav.tsx'));

    const statsOutput = formatInspectStats(drifted);
    assert.ok(statsOutput.includes('iconify-gen stats'));
    assert.ok(statsOutput.includes('By icon set:'));
    assert.ok(statsOutput.includes('Largest icons:'));
    assert.ok(statsOutput.includes('4 out of sync'));
    assert.ok(statsOutput.includes('src/icons/mdi/bell.tsx'));
  });

  it('caps largest icons at 5 and handles empty projects cleanly', async () => {
    const root = createTempProject();

    const empty = await inspectIcons({ cwd: root });
    assert.equal(empty.outOfSync, false);
    assert.equal(empty.totals.icons, 0);
    assert.equal(empty.totals.sets, 0);
    assert.equal(empty.totals.bytes, 0);
    assert.equal(formatInspectList(empty), 'No icon imports found.');
    assert.equal(formatInspectStats(empty), 'No icon imports found.');

    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import I1 from '~icons/mdi/home';
        import I2 from '~icons/mdi/check';
        import I3 from '~icons/mdi/bell';
        import I4 from '~icons/mdi/account';
        import I5 from '~icons/mdi/cog';
        import I6 from '~icons/mdi/star';
        import I7 from '~icons/mdi/heart';
      `,
    );

    await generateIcons({ cwd: root });
    const inspected = await inspectIcons({ cwd: root });
    assert.equal(inspected.totals.icons, 7);
    assert.equal(inspected.largest.length, 5);

    for (let i = 1; i < inspected.largest.length; i += 1) {
      assert.ok(inspected.largest[i - 1]!.bytes >= inspected.largest[i]!.bytes);
    }
  });

  it('CLI supports list, list --files, list --stats, --stats, list --json, and --check', async () => {
    const cliPath = resolve(process.cwd(), 'dist', 'cli.js');
    if (!existsSync(cliPath)) return;

    const help = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
    assert.ok(help.includes('iconify-gen list'));
    assert.ok(help.includes('--stats'));
    assert.ok(help.includes('--files'));
    assert.ok(help.includes('--json'));

    const root = createTempProject();
    mkdirSync(join(root, 'src', 'pages'), { recursive: true });
    mkdirSync(join(root, 'svg'), { recursive: true });

    writeFileSync(join(root, 'svg', 'mark.svg'), '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>');
    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import Home from '~icons/mdi/home';
        import Mark from '~icons/brand/mark';
      `,
    );
    writeFileSync(join(root, 'src', 'pages', 'About.tsx'), "import Home from '~icons/mdi/home';\n");

    // Before generating: list --check exits 1
    const checkBefore = spawnSync(
      process.execPath,
      [cliPath, 'list', '--check', '--custom', 'brand=./svg'],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(checkBefore.status, 1);
    assert.ok(checkBefore.stdout.includes('missing'));

    // Generate via default CLI command (backwards-compatible)
    const genOut = execFileSync(process.execPath, [cliPath, '--custom', 'brand=./svg'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.ok(genOut.includes('2 written'));

    // iconify-gen list
    const listOut = execFileSync(process.execPath, [cliPath, 'list', '--custom', 'brand=./svg'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.ok(listOut.includes('brand (custom'));
    assert.ok(listOut.includes('mdi (local'));
    assert.ok(listOut.includes('2 files'));
    assert.ok(listOut.includes('all synced'));
    assert.equal(listOut.includes('src/pages/About.tsx'), false);

    // iconify-gen list --files
    const listFilesOut = execFileSync(
      process.execPath,
      [cliPath, 'list', '--files', '--custom', 'brand=./svg'],
      { cwd: root, encoding: 'utf8' },
    );
    assert.ok(listFilesOut.includes('src/App.tsx'));
    assert.ok(listFilesOut.includes('src/pages/About.tsx'));

    // iconify-gen list --stats AND iconify-gen --stats
    const listStatsOut = execFileSync(
      process.execPath,
      [cliPath, 'list', '--stats', '--custom', 'brand=./svg'],
      { cwd: root, encoding: 'utf8' },
    );
    const rootStatsOut = execFileSync(process.execPath, [cliPath, '--stats', '--custom', 'brand=./svg'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(listStatsOut, rootStatsOut);
    assert.ok(listStatsOut.includes('iconify-gen stats'));
    assert.ok(listStatsOut.includes('By icon set:'));
    assert.ok(listStatsOut.includes('Largest icons:'));

    // iconify-gen list --json AND iconify-gen --stats --json
    const listJsonRaw = execFileSync(
      process.execPath,
      [cliPath, 'list', '--json', '--custom', 'brand=./svg'],
      { cwd: root, encoding: 'utf8' },
    );
    const parsedJson = JSON.parse(listJsonRaw) as InspectIconsResult;
    assert.equal(parsedJson.outOfSync, false);
    assert.equal(parsedJson.totals.icons, 2);
    assert.equal(parsedJson.totals.sets, 2);
    assert.deepEqual(
      parsedJson.icons.map(i => ({ id: i.id, source: i.source, status: i.status, importedBy: i.importedBy })),
      [
        { id: 'brand:mark', source: 'custom', status: 'synced', importedBy: ['src/App.tsx'] },
        { id: 'mdi:home', source: 'local', status: 'synced', importedBy: ['src/App.tsx', 'src/pages/About.tsx'] },
      ],
    );

    const statsJsonRaw = execFileSync(
      process.execPath,
      [cliPath, '--stats', '--json', '--custom', 'brand=./svg'],
      { cwd: root, encoding: 'utf8' },
    );
    assert.deepEqual(JSON.parse(statsJsonRaw), parsedJson);

    // list --check exits 0 once synced
    const checkAfter = spawnSync(
      process.execPath,
      [cliPath, 'list', '--check', '--custom', 'brand=./svg'],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(checkAfter.status, 0);

    // Invalid invocations fail cleanly
    const unknownCmd = spawnSync(process.execPath, [cliPath, 'bogus'], { cwd: root, encoding: 'utf8' });
    assert.equal(unknownCmd.status, 1);
    assert.ok(unknownCmd.stderr.includes('Unknown command "bogus"'));

    const filesWithoutList = spawnSync(process.execPath, [cliPath, '--files'], { cwd: root, encoding: 'utf8' });
    assert.equal(filesWithoutList.status, 1);
    assert.ok(filesWithoutList.stderr.includes('--files'));

    const listWithWatch = spawnSync(process.execPath, [cliPath, 'list', '--watch'], { cwd: root, encoding: 'utf8' });
    assert.equal(listWithWatch.status, 1);
    assert.ok(listWithWatch.stderr.includes('--watch'));
  });
});

describe('ambient TypeScript declarations (dts)', () => {
  function typecheckWithReactStub(root: string, files: string[]): string[] {
    const reactStubPath = join(root, 'react-stub.d.ts');
    writeFileSync(
      reactStubPath,
      `
declare global {
  interface SVGSVGElement {}
}
declare module 'react' {
  export type SVGProps<T> = {
    className?: string;
    width?: number | string;
    height?: number | string;
    'aria-hidden'?: boolean;
  };
  export type ComponentType<P = {}> = (props: P) => unknown;
}
`,
    );

    const program = ts.createProgram([reactStubPath, ...files], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      isolatedModules: true,
      verbatimModuleSyntax: true,
      skipLibCheck: true,
      types: [],
    });

    const diagnostics = ts.getPreEmitDiagnostics(program);

    return diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  }

  it('generates valid ambient .d.ts declarations for used icons, custom SVGs, and wildcard fallback', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'assets', 'svg');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(join(svgDir, 'logo.svg'), '<svg viewBox="0 0 24 24"><rect width="24" height="24"/></svg>');
    writeFileSync(join(svgDir, 'badge-star.svg'), '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>');
    writeFileSync(join(svgDir, 'README.md'), 'not an svg');

    writeFileSync(
      join(root, 'src', 'App.tsx'),
      `
        import Home from '~icons/mdi/home';
        import Logo from '~icons/brand/logo';
      `,
    );

    const result = await generateIcons({
      cwd: root,
      dts: true,
      customCollections: { brand: './assets/svg' },
    });

    const expectedDtsPath = join(root, 'src', 'icons', 'iconify-gen.d.ts');
    assert.equal(result.dtsPath, expectedDtsPath);
    assert.equal(result.dtsWritten, true);
    assert.equal(result.outOfDate, true);
    assert.equal(existsSync(expectedDtsPath), true);

    const dtsSource = readFileSync(expectedDtsPath, 'utf8');
    assert.ok(dtsSource.startsWith(DEFAULT_HEADER));
    assert.ok(dtsSource.includes("declare module '~icons/brand/badge-star'"));
    assert.ok(dtsSource.includes("declare module '~icons/brand/logo'"));
    assert.ok(dtsSource.includes("declare module '~icons/mdi/home'"));
    assert.ok(dtsSource.includes("declare module '~icons/*'"));
    assert.ok(dtsSource.includes('ComponentType<SVGProps<SVGSVGElement>>'));
    assert.ok(formatSummary(result).includes('d.ts updated'));

    // Validate with TypeScript compiler: exact used, exact unimported custom SVG, and wildcard fallback
    const consumerValid = join(root, 'src', 'consumer-valid.ts');
    writeFileSync(
      consumerValid,
      `
import type { ComponentType, SVGProps } from 'react';
import HomeIcon from '~icons/mdi/home';
import BadgeStarIcon from '~icons/brand/badge-star';
import FutureIcon from '~icons/mdi/not-generated-yet';

const a: ComponentType<SVGProps<SVGSVGElement>> = HomeIcon;
const b: ComponentType<SVGProps<SVGSVGElement>> = BadgeStarIcon;
const c: ComponentType<SVGProps<SVGSVGElement>> = FutureIcon;

a({ className: 'h-4 w-4', 'aria-hidden': true });
b({ width: 24, height: 24 });
c({ className: 'pending' });
`,
    );

    const validErrors = typecheckWithReactStub(root, [expectedDtsPath, consumerValid]);
    assert.deepEqual(validErrors, []);

    // Verify types are actually strict (not any) by checking an invalid prop fails typecheck
    const consumerInvalid = join(root, 'src', 'consumer-invalid.ts');
    writeFileSync(
      consumerInvalid,
      `
import FutureIcon from '~icons/mdi/not-generated-yet';
FutureIcon({ definitelyInvalidProp: 123 });
`,
    );

    const invalidErrors = typecheckWithReactStub(root, [expectedDtsPath, consumerInvalid]);
    assert.ok(invalidErrors.length > 0, 'Expected invalid SVG prop to fail TypeScript typecheck');
  });

  it('supports custom dts path, --check drift detection, and never prunes .d.ts files', async () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');
    const customDtsPath = join(root, 'src', 'types', 'icons.d.ts');

    writeFileSync(appFile, "import Home from '@icons/mdi/home';\n");

    // Check fails before generation without writing files
    const checkBefore = await generateIcons({
      cwd: root,
      prefix: '@icons',
      dts: 'src/types/icons.d.ts',
      check: true,
    });
    assert.equal(checkBefore.outOfDate, true);
    assert.equal(checkBefore.dtsWritten, true);
    assert.equal(existsSync(customDtsPath), false);

    // Generate icons + dts
    const gen = await generateIcons({
      cwd: root,
      prefix: '@icons',
      dts: 'src/types/icons.d.ts',
    });
    assert.equal(gen.written, 1);
    assert.equal(gen.dtsWritten, true);
    assert.equal(gen.dtsPath, customDtsPath);
    assert.ok(readFileSync(customDtsPath, 'utf8').includes("declare module '@icons/mdi/home'"));
    assert.ok(readFileSync(customDtsPath, 'utf8').includes("declare module '@icons/*'"));

    // Check passes when everything is up to date
    const checkClean = await generateIcons({
      cwd: root,
      prefix: '@icons',
      dts: 'src/types/icons.d.ts',
      check: true,
    });
    assert.equal(checkClean.outOfDate, false);
    assert.equal(checkClean.dtsWritten, false);

    // Tamper with .d.ts -> check fails even though icon files are unchanged
    writeFileSync(customDtsPath, '// stale\n');
    const checkStale = await generateIcons({
      cwd: root,
      prefix: '@icons',
      dts: 'src/types/icons.d.ts',
      check: true,
    });
    assert.equal(checkStale.written, 0);
    assert.equal(checkStale.pruned, 0);
    assert.equal(checkStale.dtsWritten, true);
    assert.equal(checkStale.outOfDate, true);
    assert.equal(readFileSync(customDtsPath, 'utf8'), '// stale\n');

    // Also test default in-outDir dts is never pruned even when 0 icons remain
    const defaultDtsPath = join(root, 'src', 'icons', 'iconify-gen.d.ts');
    await generateIcons({ cwd: root, prefix: '@icons', dts: true });
    assert.equal(existsSync(defaultDtsPath), true);

    writeFileSync(appFile, 'export const Empty = () => null;\n');
    const pruned = await generateIcons({ cwd: root, prefix: '@icons', dts: true });
    assert.equal(pruned.pruned, 1);
    assert.equal(pruned.total, 0);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);
    assert.equal(existsSync(defaultDtsPath), true);
    const updatedDts = readFileSync(defaultDtsPath, 'utf8');
    assert.equal(updatedDts.includes("declare module '@icons/mdi/home'"), false);
    assert.ok(updatedDts.includes("declare module '@icons/*'"));
  });

  it('updates .d.ts incrementally in createIncrementalSyncer and ignores self-events', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'svg');
    mkdirSync(svgDir, { recursive: true });
    const appFile = join(root, 'src', 'App.tsx');
    const dtsPath = join(root, 'src', 'iconify-gen.d.ts');

    writeFileSync(appFile, "import Home from '~icons/mdi/home';\n");

    const syncer = createIncrementalSyncer({
      cwd: root,
      dts: 'src/iconify-gen.d.ts',
      customCollections: { brand: './svg' },
    });

    const first = await syncer.fullSync();
    assert.equal(first.dtsWritten, true);
    assert.equal(first.dtsPath, dtsPath);
    assert.ok(readFileSync(dtsPath, 'utf8').includes("declare module '~icons/mdi/home'"));

    // Event for the generated dts file itself is ignored
    const selfRes = await syncer.syncPaths([dtsPath]);
    assert.equal(selfRes.dtsWritten, false);
    assert.equal(selfRes.outOfDate, false);

    // Adding a custom SVG updates dts even before any source file imports it
    const newSvg = join(svgDir, 'spark.svg');
    writeFileSync(newSvg, '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>');
    const svgRes = await syncer.syncPaths([newSvg]);
    assert.equal(svgRes.written, 0);
    assert.equal(svgRes.dtsWritten, true);
    assert.ok(readFileSync(dtsPath, 'utf8').includes("declare module '~icons/brand/spark'"));

    // Adding a new icon import updates dts
    writeFileSync(appFile, "import Home from '~icons/mdi/home';\nimport Check from '~icons/mdi/check';\n");
    const addRes = await syncer.syncPaths([appFile]);
    assert.equal(addRes.written, 1);
    assert.equal(addRes.dtsWritten, true);
    assert.ok(readFileSync(dtsPath, 'utf8').includes("declare module '~icons/mdi/check'"));
  });

  it('renderDtsFile deduplicates and sorts icon declarations deterministically', () => {
    const output = renderDtsFile({
      refs: [
        { set: 'mdi', name: 'home' },
        { set: 'brand', name: 'logo' },
        { set: 'mdi', name: 'home' },
      ],
      prefix: '~icons/',
      header: DEFAULT_HEADER,
    });

    const brandIndex = output.indexOf("declare module '~icons/brand/logo'");
    const mdiIndex = output.indexOf("declare module '~icons/mdi/home'");
    const wildcardIndex = output.indexOf("declare module '~icons/*'");

    assert.ok(brandIndex > 0);
    assert.ok(mdiIndex > brandIndex);
    assert.ok(wildcardIndex > mdiIndex);
    assert.equal(output.split("declare module '~icons/mdi/home'").length - 1, 1);
  });
});

describe('iconify-gen init', () => {
  it('detects Next.js, Vite, icon packages, and package manager accurately', () => {
    const nextRoot = createTempProject();
    rmSync(join(nextRoot, 'src'), { recursive: true, force: true });
    mkdirSync(join(nextRoot, 'app'), { recursive: true });
    writeFileSync(
      join(nextRoot, 'package.json'),
      JSON.stringify({
        dependencies: { next: '15.0.0', react: '19.0.0' },
        devDependencies: { '@iconify-json/lucide': '^1.0.0', '@iconify-json/mdi': '^1.0.0', typescript: '^5.0.0' },
      }),
    );
    writeFileSync(join(nextRoot, 'bun.lock'), '');
    writeFileSync(join(nextRoot, 'tsconfig.json'), '{}\n');

    const nextDetected = detectProjectSetup(nextRoot);
    assert.equal(nextDetected.framework, 'next');
    assert.equal(nextDetected.packageManager, 'bun');
    assert.equal(nextDetected.hasTsConfig, true);
    assert.equal(nextDetected.defaultSrc, 'app');
    assert.deepEqual(nextDetected.iconPackages, ['@iconify-json/lucide', '@iconify-json/mdi']);

    const viteRoot = createTempProject();
    writeFileSync(join(viteRoot, 'package.json'), JSON.stringify({ devDependencies: { vite: '^6.0.0' } }));
    writeFileSync(join(viteRoot, 'pnpm-lock.yaml'), '');

    const viteDetected = detectProjectSetup(viteRoot);
    assert.equal(viteDetected.framework, 'vite');
    assert.equal(viteDetected.packageManager, 'pnpm');
    assert.equal(viteDetected.hasTsConfig, false);
    assert.equal(viteDetected.defaultSrc, 'src');
  });

  it('preserves comments, formatting, and existing paths when updating tsconfig.json', () => {
    const root = createTempProject();
    const tsconfigPath = join(root, 'tsconfig.json');
    const original = `{
  // Keep top-level comment
  "compilerOptions": {
    "target": "ES2022",
    /* Keep block comment */
    "paths": {
      "@/*": ["./src/*"] // keep inline comment
    },
  },
}
`;
    writeFileSync(tsconfigPath, original);

    const first = updateTsConfigPaths({
      tsconfigPath,
      cwd: root,
      prefix: '~icons',
      outDir: 'src/icons',
    });

    assert.equal(first.status, 'updated');
    assert.equal(first.aliasKey, '~icons/*');
    assert.equal(first.aliasTarget, './src/icons/*');

    const updated = readFileSync(tsconfigPath, 'utf8');
    assert.ok(updated.includes('// Keep top-level comment'));
    assert.ok(updated.includes('/* Keep block comment */'));
    assert.ok(updated.includes('// keep inline comment'));

    const parsed = parseJsonc(updated) as { compilerOptions: { paths: Record<string, string[]> } };
    assert.deepEqual(parsed.compilerOptions.paths, {
      '@/*': ['./src/*'],
      '~icons/*': ['./src/icons/*'],
    });

    // Re-running is idempotent and does not clobber
    const second = updateTsConfigPaths({
      tsconfigPath,
      cwd: root,
      prefix: '~icons',
      outDir: 'src/icons',
    });
    assert.equal(second.status, 'unchanged');
    assert.equal(readFileSync(tsconfigPath, 'utf8'), updated);
  });

  it('handles tsconfig.json without paths, without compilerOptions, and with baseUrl', () => {
    // 1. No paths property inside compilerOptions + custom baseUrl
    const root1 = createTempProject();
    const ts1 = join(root1, 'tsconfig.json');
    writeFileSync(ts1, '{\n  "compilerOptions": {\n    "baseUrl": "./src",\n    "strict": true\n  }\n}\n');

    const res1 = updateTsConfigPaths({ tsconfigPath: ts1, cwd: root1, prefix: '~icons', outDir: 'src/icons' });
    assert.equal(res1.status, 'updated');
    assert.equal(res1.aliasTarget, './icons/*');
    const parsed1 = parseJsonc(readFileSync(ts1, 'utf8')) as { compilerOptions: { paths: Record<string, string[]> } };
    assert.deepEqual(parsed1.compilerOptions.paths, { '~icons/*': ['./icons/*'] });

    // 2. Empty object {}
    const root2 = createTempProject();
    const ts2 = join(root2, 'tsconfig.json');
    writeFileSync(ts2, '{}\n');

    const res2 = updateTsConfigPaths({ tsconfigPath: ts2, cwd: root2, prefix: '@icons', outDir: 'app/icons' });
    assert.equal(res2.status, 'updated');
    const parsed2 = parseJsonc(readFileSync(ts2, 'utf8')) as { compilerOptions: { paths: Record<string, string[]> } };
    assert.deepEqual(parsed2.compilerOptions.paths, { '@icons/*': ['./app/icons/*'] });

    // 3. Missing tsconfig.json
    const root3 = createTempProject();
    const res3 = updateTsConfigPaths({
      tsconfigPath: join(root3, 'tsconfig.json'),
      cwd: root3,
      prefix: '~icons',
      outDir: 'src/icons',
    });
    assert.equal(res3.status, 'missing');
  });

  it('initProject is idempotent and formats Next.js / Vite next-step snippets', () => {
    const root = createTempProject();
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { next: '15.0.0' }, devDependencies: { '@iconify-json/mdi': '^1.0.0' } }),
    );
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }, null, 2));

    const first = initProject({ cwd: root, dts: true, yes: true });
    assert.equal(first.configFile.status, 'created');
    assert.equal(first.tsconfig.status, 'updated');

    const configOnDisk = JSON.parse(readFileSync(join(root, 'iconify-gen.config.json'), 'utf8'));
    assert.deepEqual(configOnDisk, {
      src: 'src',
      outDir: 'src/icons',
      prefix: '~icons',
      format: 'tsx',
      dts: true,
    });

    const summary = formatInitSummary(first);
    assert.ok(summary.includes('Next.js'));
    assert.ok(summary.includes('withIconifyGen'));
    assert.ok(summary.includes('@iconify-json/mdi'));

    const configSnapshot = readFileSync(join(root, 'iconify-gen.config.json'), 'utf8');
    const tsconfigSnapshot = readFileSync(join(root, 'tsconfig.json'), 'utf8');

    // Second run is a clean no-op
    const second = initProject({ cwd: root, dts: true, yes: true });
    assert.equal(second.configFile.status, 'exists');
    assert.equal(second.tsconfig.status, 'unchanged');
    assert.equal(readFileSync(join(root, 'iconify-gen.config.json'), 'utf8'), configSnapshot);
    assert.equal(readFileSync(join(root, 'tsconfig.json'), 'utf8'), tsconfigSnapshot);
  });

  it('CLI supports init subcommand and --dts / --dts <path> with --check non-interactively', () => {
    const cliPath = resolve(process.cwd(), 'dist', 'cli.js');
    if (!existsSync(cliPath)) return;

    const help = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
    assert.ok(help.includes('iconify-gen init'));
    assert.ok(help.includes('--dts'));

    const initHelp = execFileSync(process.execPath, [cliPath, 'init', '--help'], { encoding: 'utf8' });
    assert.ok(initHelp.includes('--yes'));
    assert.ok(initHelp.includes('--dts'));

    const root = createTempProject();
    writeFileSync(join(root, 'package.json'), JSON.stringify({ devDependencies: { vite: '^6.0.0' } }));
    writeFileSync(join(root, 'tsconfig.json'), '{\n  "compilerOptions": {\n    "paths": {\n      "@/*": ["./src/*"]\n    }\n  }\n}\n');
    writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

    const initOutput = execFileSync(process.execPath, [cliPath, 'init', '--dts', '--yes'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.ok(initOutput.includes('Vite'));
    assert.ok(initOutput.includes('iconifyGen()'));
    assert.equal(existsSync(join(root, 'iconify-gen.config.json')), true);

    // Re-running init works cleanly
    const reinitOutput = execFileSync(process.execPath, [cliPath, 'init', '--yes'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.ok(reinitOutput.includes('Kept existing iconify-gen.config.json'));

    // Check fails before running generate
    assert.throws(() => {
      execFileSync(process.execPath, [cliPath, '--check'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    });

    // Generate uses dts: true from iconify-gen.config.json
    const genOutput = execFileSync(process.execPath, [cliPath], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.ok(genOutput.includes('1 written'));
    assert.ok(genOutput.includes('d.ts updated'));
    assert.equal(existsSync(join(root, 'src', 'icons', 'iconify-gen.d.ts')), true);

    // Check passes now
    execFileSync(process.execPath, [cliPath, '--check'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Delete .d.ts -> --check must fail
    rmSync(join(root, 'src', 'icons', 'iconify-gen.d.ts'));
    assert.throws(
      () => {
        execFileSync(process.execPath, [cliPath, '--check'], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      },
      (err: unknown) => {
        const stderr = (err as { stderr?: string })?.stderr ?? '';
        return stderr.includes('declarations (.d.ts) missing/stale');
      },
    );

    // Custom --dts <path> flag on CLI
    execFileSync(process.execPath, [cliPath, '--dts', 'src/types/custom-icons.d.ts'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.equal(existsSync(join(root, 'src', 'types', 'custom-icons.d.ts')), true);
  });
});

describe('multi-framework targets', () => {
  const plainBody =
    '<path class="a" fill="currentColor" fill-rule="evenodd" stroke-width="2" style="opacity: 0.5; stroke-linecap: round" d="M10 20v-6h4v6h5v-8h3L12 3L2 12h3v8z"/>';
  const gradientBody = `
    <style>.bg{fill:url(#grad-main);}</style>
    <defs>
      <linearGradient id="grad-main" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#ff0000"/>
        <stop offset="100%" stop-color="#0000ff"/>
      </linearGradient>
      <clipPath id="clip_0"><rect width="24" height="24"/></clipPath>
      <path id="shape1" d="M2 2h20v20H2z"/>
    </defs>
    <g clip-path="url(#clip_0)">
      <path class="bg" fill="url(#grad-main)" style="stroke: url(#grad-main); opacity: 0.9" d="M0 0h24v24H0z"/>
      <use href="#shape1" x="1"/>
      <use xlink:href="#shape1" x="2"/>
    </g>
  `;

  it('renders React (default), Preact, Solid, Vue, and Svelte for both plain and gradient icons', () => {
    const plainRef = { set: 'mdi', name: 'home' };
    const gradRef = { set: 'brand', name: 'grad-badge' };

    // 1. React (default)
    const reactPlain = renderIconFile({
      ref: plainRef,
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'react',
    });
    assert.ok(reactPlain.startsWith(DEFAULT_HEADER));
    assert.ok(reactPlain.includes("import type { SVGProps } from 'react';"));
    assert.equal(reactPlain.includes('useId'), false);
    assert.ok(reactPlain.includes('fillRule="evenodd"'));
    assert.ok(reactPlain.includes('Home.displayName = "mdi:home";'));
    assertValidTsx(reactPlain, 'react-home.tsx');

    const reactGrad = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'react',
    });
    assert.ok(reactGrad.includes("import { useId, type SVGProps } from 'react';"));
    assert.ok(reactGrad.includes('const id = useId();'));
    assert.ok(reactGrad.includes('id={`${id}-grad-main`}'));
    assert.ok(reactGrad.includes('fill={`url(#${id}-grad-main)`}'));
    assertValidTsx(reactGrad, 'react-grad.tsx');

    // 2. Preact
    const preactPlain = renderIconFile({
      ref: plainRef,
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'preact',
    });
    assert.ok(preactPlain.startsWith(DEFAULT_HEADER));
    assert.ok(preactPlain.includes("import type { JSX } from 'preact';"));
    assert.equal(preactPlain.includes('preact/hooks'), false);
    assert.equal(preactPlain.includes('useId'), false);
    assert.ok(preactPlain.includes("export default function Home(props: JSX.IntrinsicElements['svg'])"));
    assert.ok(preactPlain.includes('className="a"'));
    assert.ok(preactPlain.includes('fillRule="evenodd"'));
    assertValidTsx(preactPlain, 'preact-home.tsx');

    const preactGrad = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'preact',
    });
    assert.ok(preactGrad.includes("import type { JSX } from 'preact';"));
    assert.ok(preactGrad.includes("import { useId } from 'preact/hooks';"));
    assert.ok(preactGrad.includes('const id = useId();'));
    assert.ok(preactGrad.includes('id={`${id}-grad-main`}'));
    assert.ok(preactGrad.includes('xlinkHref={`#${id}-shape1`}'));
    assertValidTsx(preactGrad, 'preact-grad.tsx');

    const preactGradJsx = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'jsx',
      framework: 'preact',
    });
    assert.equal(preactGradJsx.includes("from 'preact'"), false);
    assert.ok(preactGradJsx.includes("import { useId } from 'preact/hooks';"));
    assert.ok(preactGradJsx.includes('export default function GradBadge(props)'));
    assertValidTsx(preactGradJsx, 'preact-grad.jsx');

    // 3. Solid
    const solidPlain = renderIconFile({
      ref: plainRef,
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'solid',
    });
    assert.ok(solidPlain.startsWith(DEFAULT_HEADER));
    assert.ok(solidPlain.includes("import type { ComponentProps } from 'solid-js';"));
    assert.equal(solidPlain.includes('createUniqueId'), false);
    assert.ok(solidPlain.includes("export default function Home(props: ComponentProps<'svg'>)"));
    // Solid preserves native SVG attributes
    assert.ok(solidPlain.includes('class="a"'));
    assert.ok(solidPlain.includes('fill-rule="evenodd"'));
    assert.ok(solidPlain.includes('stroke-width="2"'));
    assert.ok(solidPlain.includes('style="opacity: 0.5; stroke-linecap: round"'));
    assertValidTsx(solidPlain, 'solid-home.tsx', ts.JsxEmit.Preserve);

    const solidGrad = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'solid',
    });
    assert.ok(solidGrad.includes("import { createUniqueId, type ComponentProps } from 'solid-js';"));
    assert.ok(solidGrad.includes('const id = createUniqueId();'));
    assert.ok(solidGrad.includes('id={`${id}-grad-main`}'));
    assert.ok(solidGrad.includes('clip-path={`url(#${id}-clip_0)`}'));
    assert.ok(solidGrad.includes('style={`stroke: url(#${id}-grad-main); opacity: 0.9`}'));
    assert.ok(solidGrad.includes('xlink:href={`#${id}-shape1`}'));
    assert.ok(solidGrad.includes('<style>{`.bg{fill:url(#${id}-grad-main);}`}</style>'));
    assertValidTsx(solidGrad, 'solid-grad.tsx', ts.JsxEmit.Preserve);

    const solidRaw = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'raw',
      framework: 'solid',
    });
    assert.ok(solidRaw.includes("import { createUniqueId } from 'solid-js';"));
    assert.ok(solidRaw.includes('innerHTML={`'));
    assert.equal(solidRaw.includes('dangerouslySetInnerHTML'), false);
    assertValidTsx(solidRaw, 'solid-raw.jsx', ts.JsxEmit.Preserve);

    // 4. Vue
    const vuePlain = renderIconFile({
      ref: plainRef,
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'vue',
    });
    assert.ok(vuePlain.startsWith(DEFAULT_HTML_HEADER));
    assert.ok(vuePlain.includes('<script setup lang="ts"></script>'));
    assert.equal(vuePlain.includes('useId'), false);
    assert.ok(vuePlain.includes('<template>'));
    assert.ok(vuePlain.includes('v-bind="$attrs"'));
    assert.ok(vuePlain.includes('fill-rule="evenodd"'));
    assert.ok(vuePlain.includes('style="opacity: 0.5; stroke-linecap: round"'));

    const vuePlainJsx = renderIconFile({
      ref: plainRef,
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'jsx',
      framework: 'vue',
    });
    assert.ok(vuePlainJsx.includes('<script setup></script>'));
    assert.equal(vuePlainJsx.includes('lang="ts"'), false);

    const vueGrad = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'vue',
    });
    assert.ok(vueGrad.startsWith(DEFAULT_HTML_HEADER));
    assert.ok(vueGrad.includes('<script setup lang="ts">'));
    assert.ok(vueGrad.includes("import { useId } from 'vue';"));
    assert.ok(vueGrad.includes('const id = useId();'));
    assert.ok(vueGrad.includes(':id="`${id}-grad-main`"'));
    assert.ok(vueGrad.includes(':clip-path="`url(#${id}-clip_0)`"'));
    assert.ok(vueGrad.includes(':fill="`url(#${id}-grad-main)`"'));
    assert.ok(vueGrad.includes(':style="`stroke: url(#${id}-grad-main); opacity: 0.9`"'));
    assert.ok(vueGrad.includes(':href="`#${id}-shape1`"'));
    assert.ok(vueGrad.includes(':xlink:href="`#${id}-shape1`"'));
    assert.ok(vueGrad.includes('<component :is="\'style\'">{{ `.bg{fill:url(#${id}-grad-main);}` }}</component>'));

    const vueRaw = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'raw',
      framework: 'vue',
    });
    assert.ok(vueRaw.includes("import { useId } from 'vue';"));
    assert.ok(vueRaw.includes('const html = `'));
    assert.ok(vueRaw.includes('v-html="html"'));

    // 5. Svelte
    const sveltePlain = renderIconFile({
      ref: plainRef,
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'svelte',
    });
    assert.ok(sveltePlain.startsWith(DEFAULT_HTML_HEADER));
    assert.ok(sveltePlain.includes('<script lang="ts">'));
    assert.ok(sveltePlain.includes("import type { SVGAttributes } from 'svelte/elements';"));
    assert.ok(sveltePlain.includes('let props: SVGAttributes<SVGSVGElement> = $props();'));
    assert.equal(sveltePlain.includes('$props.id()'), false);
    assert.ok(sveltePlain.includes('{...props}>'));
    assert.ok(sveltePlain.includes('fill-rule="evenodd"'));

    const sveltePlainJsx = renderIconFile({
      ref: plainRef,
      body: plainBody,
      viewBox: '0 0 24 24',
      format: 'jsx',
      renderMode: 'jsx',
      framework: 'svelte',
    });
    assert.ok(sveltePlainJsx.includes('<script>\nlet props = $props();'));
    assert.equal(sveltePlainJsx.includes('SVGAttributes'), false);
    assert.equal(sveltePlainJsx.includes('$props.id()'), false);

    const svelteGrad = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'jsx',
      framework: 'svelte',
    });
    assert.ok(svelteGrad.startsWith(DEFAULT_HTML_HEADER));
    assert.ok(svelteGrad.includes("import type { SVGAttributes } from 'svelte/elements';"));
    assert.ok(svelteGrad.includes('let props: SVGAttributes<SVGSVGElement> = $props();'));
    assert.ok(svelteGrad.includes('const id = $props.id();'));
    assert.ok(svelteGrad.includes('id={`${id}-grad-main`}'));
    assert.ok(svelteGrad.includes('clip-path={`url(#${id}-clip_0)`}'));
    assert.ok(svelteGrad.includes('fill={`url(#${id}-grad-main)`}'));
    assert.ok(svelteGrad.includes('style={`stroke: url(#${id}-grad-main); opacity: 0.9`}'));
    assert.ok(svelteGrad.includes('href={`#${id}-shape1`}'));
    assert.ok(svelteGrad.includes('xlink:href={`#${id}-shape1`}'));
    assert.ok(svelteGrad.includes('{@html `<style>.bg{fill:url(#${id}-grad-main);}</style>`}'));

    const svelteRaw = renderIconFile({
      ref: gradRef,
      body: gradientBody,
      viewBox: '0 0 24 24',
      format: 'tsx',
      renderMode: 'raw',
      framework: 'svelte',
    });
    assert.ok(svelteRaw.includes('const id = $props.id();'));
    assert.ok(svelteRaw.includes('const html = `'));
    assert.ok(svelteRaw.includes('{@html html}'));
  });

  it('scans .vue and .svelte SFC script blocks while ignoring HTML comments, JS comments, and template text', async () => {
    const root = createTempProject();

    writeFileSync(
      join(root, 'src', 'App.vue'),
      `<!-- <script setup lang="ts">import CommentedScript from '~icons/mdi/close';</script> -->
<script lang="ts">
export { default as StarIcon } from '~icons/mdi/star.vue';
</script>
<script setup lang="ts" generic="T extends Record<string, any>">
// import LineCommented from '~icons/mdi/delete';
/* import BlockCommented from '~icons/mdi/export'; */
import HomeIcon from '~icons/mdi/home.vue';
const lazy = () => import('~icons/mdi/bell');
</script>
<template>
  <pre>import NotAScript from '~icons/mdi/alert';</pre>
  <HomeIcon />
</template>
`,
    );

    writeFileSync(
      join(root, 'src', 'Widget.svelte'),
      `<!-- <script>import IgnoredHtml from '~icons/mdi/cancel';</script> -->
<script src="./external.js" />
<script module lang="ts">
import CheckIcon from '~icons/mdi/check.svelte';
</script>
<script lang="ts">
// import IgnoredLine from '~icons/mdi/minus';
import AccountIcon from '~icons/mdi/account';
</script>
<p>import NotInScript from '~icons/mdi/plus';</p>
<AccountIcon />
`,
    );

    const opts = {
      srcDirs: [join(root, 'src')],
      outDir: join(root, 'src', 'icons'),
      prefix: '~icons',
      ignore: new Set(['node_modules']),
    };

    const expected = [
      { set: 'mdi', name: 'account' },
      { set: 'mdi', name: 'bell' },
      { set: 'mdi', name: 'check' },
      { set: 'mdi', name: 'home' },
      { set: 'mdi', name: 'star' },
    ];

    assert.deepEqual(
      scanIconImports(opts).map(({ set, name }) => ({ set, name })),
      expected,
    );
    assert.deepEqual(
      (await scanIconImportsAsync(opts)).map(({ set, name }) => ({ set, name })),
      expected,
    );
  });

  it('generates and prunes .vue and .svelte icon files while preserving custom files and handling framework switches', async () => {
    const root = createTempProject();
    const vueFile = join(root, 'src', 'App.vue');
    const customVue = join(root, 'src', 'icons', 'custom.vue');

    mkdirSync(join(root, 'src', 'icons'), { recursive: true });
    writeFileSync(customVue, '<template><svg /></template>\n');

    writeFileSync(
      join(root, 'iconify-gen.config.json'),
      JSON.stringify({ framework: 'vue' }),
    );
    writeFileSync(
      vueFile,
      `<script setup lang="ts">
import Home from '~icons/mdi/home.vue';
import Check from '~icons/mdi/check.vue';
</script>
<template><Home /><Check /></template>
`,
    );

    const resolvedVue = resolveOptions({ cwd: root });
    assert.equal(resolvedVue.framework, 'vue');
    assert.equal(resolvedVue.header, DEFAULT_HTML_HEADER);

    const first = await generateIcons({ cwd: root });
    assert.equal(first.written, 2);
    assert.equal(first.pruned, 0);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.vue')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.vue')), true);

    const homeVue = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.vue'), 'utf8');
    assert.ok(homeVue.startsWith(DEFAULT_HTML_HEADER));
    assert.ok(homeVue.includes('<script setup lang="ts"></script>'));
    assert.ok(homeVue.includes('v-bind="$attrs"'));

    // Incremental sync on .vue file edits prunes removed .vue icon
    const syncer = createIncrementalSyncer({ cwd: root });
    const full = await syncer.fullSync();
    assert.equal(full.written, 0);
    assert.equal(full.unchanged, 2);

    writeFileSync(
      vueFile,
      `<script setup lang="ts">
import Home from '~icons/mdi/home.vue';
</script>
<template><Home /></template>
`,
    );
    const inc = await syncer.syncPaths([vueFile]);
    assert.equal(inc.pruned, 1);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.vue')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.vue')), true);
    assert.equal(existsSync(customVue), true);

    // Switching target from vue to svelte generates .svelte and prunes old .vue generated icon
    writeFileSync(
      join(root, 'src', 'Page.svelte'),
      `<script lang="ts">
import Bell from '~icons/mdi/bell.svelte';
</script>
<Bell />
`,
    );
    rmSync(vueFile);

    const customSvelte = join(root, 'src', 'icons', 'manual.svelte');
    writeFileSync(customSvelte, '<svg></svg>\n');

    const switched = await generateIcons({ cwd: root, framework: 'svelte' });
    assert.equal(switched.written, 1);
    assert.equal(switched.pruned, 1); // old home.vue pruned
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.vue')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.svelte')), true);
    assert.equal(existsSync(customVue), true);
    assert.equal(existsSync(customSvelte), true);

    const bellSvelte = readFileSync(join(root, 'src', 'icons', 'mdi', 'bell.svelte'), 'utf8');
    assert.ok(bellSvelte.startsWith(DEFAULT_HTML_HEADER));
    assert.ok(bellSvelte.includes("import type { SVGAttributes } from 'svelte/elements';"));
    assert.ok(bellSvelte.includes('let props: SVGAttributes<SVGSVGElement> = $props();'));

    // Switching from svelte to solid prunes old .svelte generated icon (HTML header recognized)
    const toSolid = await generateIcons({ cwd: root, framework: 'solid' });
    assert.equal(toSolid.written, 1);
    assert.equal(toSolid.pruned, 1);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.svelte')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')), true);
    assert.equal(existsSync(customSvelte), true);
  });

  it('CLI supports --framework flag and rejects invalid framework names', () => {
    const cliPath = resolve(process.cwd(), 'dist', 'cli.js');
    if (!existsSync(cliPath)) return;

    const help = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
    assert.ok(help.includes('--framework'));

    const root = createTempProject();
    writeFileSync(
      join(root, 'src', 'App.vue'),
      `<script setup lang="ts">\nimport Home from '~icons/mdi/home.vue';\n</script>\n`,
    );

    const output = execFileSync(process.execPath, [cliPath, '--framework', 'vue'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.ok(output.includes('1 written'));
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.vue')), true);

    assert.throws(
      () => execFileSync(process.execPath, [cliPath, '--framework', 'angular'], { cwd: root, stdio: 'pipe' }),
      /status 1|Command failed/i,
    );
  });

  it('framework-aware barrel extensions and ambient .d.ts module types', async () => {
    const cases: Array<{
      framework: 'react' | 'preact' | 'solid' | 'vue' | 'svelte';
      expectedBarrelImport: string;
      expectedDtsSnippet: string;
    }> = [
      {
        framework: 'react',
        expectedBarrelImport: "import MdiHome from './mdi/home';",
        expectedDtsSnippet: "import type { ComponentType, SVGProps } from 'react';",
      },
      {
        framework: 'preact',
        expectedBarrelImport: "import MdiHome from './mdi/home';",
        expectedDtsSnippet: "import type { FunctionComponent, JSX } from 'preact';",
      },
      {
        framework: 'solid',
        expectedBarrelImport: "import MdiHome from './mdi/home';",
        expectedDtsSnippet: "import type { Component, ComponentProps } from 'solid-js';",
      },
      {
        framework: 'vue',
        expectedBarrelImport: "import MdiHome from './mdi/home.vue';",
        expectedDtsSnippet: "import type { FunctionalComponent, SVGAttributes } from 'vue';",
      },
      {
        framework: 'svelte',
        expectedBarrelImport: "import MdiHome from './mdi/home.svelte';",
        expectedDtsSnippet: "import type { Component } from 'svelte';",
      },
    ];

    for (const c of cases) {
      const root = createTempProject();
      writeFileSync(join(root, 'src', 'App.tsx'), `import Home from '~icons/mdi/home';\nexport { Home };\n`);

      await generateIcons({ cwd: root, framework: c.framework, barrel: true, dts: true });

      const barrel = readFileSync(join(root, 'src', 'icons', 'index.ts'), 'utf8');
      const dts = readFileSync(join(root, 'src', 'icons', 'iconify-gen.d.ts'), 'utf8');

      assert.ok(barrel.includes(c.expectedBarrelImport), `${c.framework} barrel should include ${c.expectedBarrelImport}`);
      assert.ok(dts.includes(c.expectedDtsSnippet), `${c.framework} dts should include ${c.expectedDtsSnippet}`);
      if (c.framework !== 'react') {
        assert.equal(dts.includes("from 'react'"), false, `${c.framework} dts must not import from react`);
      }
    }
  });
});
