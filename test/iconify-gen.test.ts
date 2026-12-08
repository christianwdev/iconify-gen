import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { generateIcons, scanIconImports, svgBodyToJsx, toComponentName } from '../src/index.js';
import { withIconifyGen } from '../src/next.js';
import { iconifyGen } from '../src/vite.js';

const tempDirs: string[] = [];

function createTempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'iconify-gen-test-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'src'), { recursive: true });

  return dir;
}

afterEach(() => {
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
  });
});

describe('svgBodyToJsx', () => {
  it('converts SVG attributes and inline styles to valid JSX', () => {
    const input =
      '<!-- comment --><path class="a" fill-rule="evenodd" stroke-width="2" xlink:href="#x" data-id="1" style="opacity: 0.5; stroke-linecap: round"/>';

    const output = svgBodyToJsx(input);

    assert.equal(output.includes('<!--'), false);
    assert.ok(output.includes('className="a"'));
    assert.ok(output.includes('fillRule="evenodd"'));
    assert.ok(output.includes('strokeWidth="2"'));
    assert.ok(output.includes('xlinkHref="#x"'));
    assert.ok(output.includes('data-id="1"'));
    assert.ok(output.includes('style={{ opacity: "0.5", strokeLinecap: "round" }}'));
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
      `,
    );

    const refs = scanIconImports({
      srcDirs: [join(root, 'src')],
      outDir: join(root, 'src', 'icons'),
      prefix: '~icons',
      ignore: new Set(['node_modules']),
    });

    assert.deepEqual(refs, [
      { set: 'mdi', name: 'bell' },
      { set: 'mdi', name: 'check' },
      { set: 'mdi', name: 'home' },
    ]);
  });
});

describe('generateIcons', () => {
  it('generates typed .tsx components, supports --check, and prunes even when zero imports remain', () => {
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

    const checkBefore = generateIcons({ cwd: root, check: true });
    assert.equal(checkBefore.written, 2);
    assert.equal(checkBefore.unchanged, 0);
    assert.equal(checkBefore.pruned, 0);
    assert.equal(checkBefore.outOfDate, true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);

    const first = generateIcons({ cwd: root });
    assert.equal(first.written, 2);
    assert.equal(first.unchanged, 0);
    assert.equal(first.pruned, 0);
    assert.equal(first.outOfDate, true);

    const homeSource = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8');
    assert.ok(homeSource.includes("import type { SVGProps } from 'react';"));
    assert.ok(homeSource.includes('export default function Home(props: SVGProps<SVGSVGElement>)'));
    assert.equal(homeSource.includes('dangerouslySetInnerHTML'), false);
    assert.ok(homeSource.includes('Home.displayName = "mdi:home";'));

    const second = generateIcons({ cwd: root });
    assert.equal(second.written, 0);
    assert.equal(second.unchanged, 2);
    assert.equal(second.pruned, 0);
    assert.equal(second.outOfDate, false);

    writeFileSync(appFile, 'export const Empty = () => null;\n');

    const prunedAll = generateIcons({ cwd: root });
    assert.equal(prunedAll.written, 0);
    assert.equal(prunedAll.unchanged, 0);
    assert.equal(prunedAll.pruned, 2);
    assert.equal(prunedAll.total, 0);
    assert.equal(prunedAll.outOfDate, true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi')), false);
    assert.equal(existsSync(customFile), true);
  });

  it('supports jsx format, raw renderMode, and custom prefix', () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.jsx'), "import Home from '@icons/mdi/home.jsx';\n");

    const result = generateIcons({
      cwd: root,
      prefix: '@icons',
      format: 'jsx',
      renderMode: 'raw',
    });

    assert.equal(result.written, 1);
    const source = readFileSync(join(root, 'src', 'icons', 'mdi', 'home.jsx'), 'utf8');
    assert.ok(source.includes('export default function Home(props)'));
    assert.ok(source.includes('dangerouslySetInnerHTML'));
  });

  it('throws a clear error for unknown icons or missing icon sets', () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.tsx'), "import Bad from '~icons/mdi/definitely-not-a-real-icon-xyz';\n");

    assert.throws(() => generateIcons({ cwd: root }), /Unknown icon "mdi:definitely-not-a-real-icon-xyz"/);

    writeFileSync(join(root, 'src', 'App.tsx'), "import Missing from '~icons/not-installed-set/foo';\n");
    assert.throws(() => generateIcons({ cwd: root }), /Missing icon set "@iconify-json\/not-installed-set"/);
  });
});

describe('framework integrations', () => {
  it('Vite plugin generates on buildStart and ignores output directory changes', () => {
    const root = createTempProject();
    const appFile = join(root, 'src', 'App.tsx');
    writeFileSync(appFile, "import Home from '~icons/mdi/home';\n");

    const plugin = iconifyGen({ cwd: root, log: false });
    plugin.buildStart();

    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);

    const listeners = new Map<string, (file: string) => void>();

    plugin.configureServer({
      watcher: {
        on(event, listener) {
          listeners.set(event, listener);
        },
      },
    });

    writeFileSync(appFile, "import Bell from '~icons/mdi/bell';\n");
    listeners.get('change')?.(appFile);

    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), false);
  });

  it('Next.js wrapper syncs icons on build phase and preserves config', async () => {
    const root = createTempProject();
    writeFileSync(join(root, 'src', 'App.tsx'), "import Home from '~icons/mdi/home';\n");

    const wrapped = withIconifyGen({ reactStrictMode: true }, { cwd: root, watchInDev: false, log: false });
    const config = await wrapped('phase-production-build', {});

    assert.deepEqual(config, { reactStrictMode: true });
    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
  });
});
