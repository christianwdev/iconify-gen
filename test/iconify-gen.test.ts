import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import ts from 'typescript';
import {
  convertSvgBodyToJsx,
  createIncrementalSyncer,
  DEFAULT_HEADER,
  detectProjectSetup,
  formatBytes,
  formatInitSummary,
  formatInspectList,
  formatInspectStats,
  formatSummary,
  generateIcons,
  initProject,
  inspectIcons,
  parseJsonc,
  renderDtsFile,
  renderIconFile,
  scanIconImports,
  scanIconImportsAsync,
  svgBodyToJsx,
  toComponentName,
  updateTsConfigPaths,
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

function assertValidTsx(source: string, fileName = 'Icon.tsx'): void {
  const result = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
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
  it('matches static, re-export, and dynamic imports while ignoring comments', () => {
    const root = createTempProject();

    writeFileSync(
      join(root, 'src', 'App.tsx'),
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
      { set: 'brand', name: 'my_logo' },
      { set: 'mdi', name: 'bell' },
      { set: 'mdi', name: 'check' },
      { set: 'mdi', name: 'home' },
    ]);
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

  it('throws a clear error for unknown icons or missing icon sets when fetch is disabled', async () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.tsx'), "import Bad from '~icons/mdi/definitely-not-a-real-icon-xyz';\n");

    await assert.rejects(() => generateIcons({ cwd: root }), /Unknown icon "mdi:definitely-not-a-real-icon-xyz"/);

    writeFileSync(join(root, 'src', 'App.tsx'), "import Missing from '~icons/not-installed-set/foo';\n");
    await assert.rejects(() => generateIcons({ cwd: root }), /Missing icon set "@iconify-json\/not-installed-set"/);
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

  it('throws clear errors when fetched icon or icon set does not exist', async () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.tsx'), "import Nope from '~icons/ghostset/missing-icon';\n");

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ prefix: 'ghostset', icons: {}, not_found: ['missing-icon'] }), {
        status: 200,
      })) as typeof fetch;

    await assert.rejects(() => generateIcons({ cwd: root, fetch: true }), /Unknown icon "ghostset:missing-icon"/);

    globalThis.fetch = (async () => new Response('Not Found', { status: 404, statusText: 'Not Found' })) as typeof fetch;

    await assert.rejects(() => generateIcons({ cwd: root, fetch: true }), /Failed to fetch icon set "ghostset" from Iconify API \(404/);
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

  it('throws clear errors for missing or invalid custom SVG files', async () => {
    const root = createTempProject();
    const svgDir = join(root, 'assets');
    mkdirSync(svgDir, { recursive: true });
    writeFileSync(join(svgDir, 'broken.svg'), 'not valid svg');

    writeFileSync(join(root, 'src', 'App.tsx'), "import Missing from '~icons/brand/missing';\n");
    await assert.rejects(
      () => generateIcons({ cwd: root, customCollections: { brand: './assets' } }),
      /Unknown custom icon "brand:missing"/,
    );

    writeFileSync(join(root, 'src', 'App.tsx'), "import Broken from '~icons/brand/broken';\n");
    await assert.rejects(
      () => generateIcons({ cwd: root, customCollections: { brand: './assets' } }),
      /Invalid SVG file/,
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

    // Error recovery: invalid icon throws, then fixing fileA recovers cleanly on next sync
    writeFileSync(fileA, "import Bad from '~icons/mdi/not-a-real-icon-999';\n");
    await assert.rejects(() => syncer.syncPaths([fileA]), /Unknown icon "mdi:not-a-real-icon-999"/);

    writeFileSync(fileA, "import Check from '~icons/mdi/check';\n");
    const recovered = await syncer.syncPaths([fileA]);
    assert.equal(recovered.pruned, 1); // brand/logo pruned
    assert.equal(recovered.total, 1);
    assert.equal(existsSync(join(root, 'src', 'icons', 'brand', 'logo.tsx')), false);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'check.tsx')), true);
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
