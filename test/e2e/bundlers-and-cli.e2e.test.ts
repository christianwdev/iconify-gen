import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { build as viteBuild } from 'vite';
import { watchIcons } from '../../src/index.js';
import { withIconifyGen } from '../../src/next.js';
import { iconifyGen } from '../../src/vite.js';
import type { GenerateIconsResult } from '../../src/types.js';
import {
  assertTscPasses,
  cleanupE2EDirs,
  createE2EProject,
  REPO_ROOT,
  runCli,
  writeProjectFile,
} from './helpers.js';

afterEach(() => {
  cleanupE2EDirs();
});

async function waitForCondition({
  predicate,
  timeoutMs = 8000,
  intervalMs = 30,
  label,
}: {
  predicate: () => boolean;
  timeoutMs?: number;
  intervalMs?: number;
  label: string;
}): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

describe('E2E: real bundlers, CLI workflows, live watch, and packed consumer', () => {
  it('Vite plugin runs inside a real vite.build() and bundles generated icons', async () => {
    const root = createE2EProject({
      name: 'vite-real-build',
      files: {
        'custom-icons/spark.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#ff0000" d="M12 2L14 10L22 12L14 14L12 22L10 14L2 12L10 10Z"/></svg>`,
        'src/entry.tsx': `import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import HomeIcon from '~icons/mdi/home';
import SparkIcon from '~icons/custom/spark';

export function renderIcons() {
  return renderToStaticMarkup(
    React.createElement('div', null, React.createElement(HomeIcon), React.createElement(SparkIcon)),
  );
}
`,
      },
    });

    await viteBuild({
      root,
      logLevel: 'silent',
      resolve: {
        alias: {
          '~icons': resolve(root, 'src', 'icons'),
        },
      },
      plugins: [
        iconifyGen({
          cwd: root,
          currentColor: true,
          customCollections: { custom: './custom-icons' },
        }),
      ],
      build: {
        outDir: 'dist',
        minify: false,
        lib: {
          entry: resolve(root, 'src', 'entry.tsx'),
          formats: ['es'],
          fileName: () => 'bundle.js',
        },
        rollupOptions: {
          external: ['react', 'react/jsx-runtime', 'react-dom/server'],
        },
      },
    });

    assert.equal(existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')), true);
    assert.equal(existsSync(join(root, 'src', 'icons', 'custom', 'spark.tsx')), true);

    const bundle = readFileSync(join(root, 'dist', 'bundle.js'), 'utf8');
    assert.ok(bundle.includes('M10 20v-6h4v6h5v-8h3L12 3L2 12h3v8z'), 'MDI home SVG path should be bundled');
    assert.ok(bundle.includes('M12 2L14 10L22 12L14 14L12 22L10 14L2 12L10 10Z'), 'Custom SVG path should be bundled');
    assert.ok(bundle.includes('currentColor'), 'currentColor normalization should be in bundle');
  });

  it('Next.js withIconifyGen handles build, typegen non-mutation, and production-server phases accurately', async () => {
    const root = createE2EProject({
      name: 'next-phases',
      files: {
        'src/app/page.tsx': `import HomeIcon from '~icons/mdi/home';\nexport default function Page() { return <HomeIcon />; }\n`,
      },
    });

    const wrapped = withIconifyGen({ reactStrictMode: true }, { cwd: root });

    // 1. phase-production-build generates icons
    const prodConfig = await wrapped('phase-production-build', {});
    assert.equal(prodConfig.reactStrictMode, true);
    const homeIconPath = join(root, 'src', 'icons', 'mdi', 'home.tsx');
    assert.equal(existsSync(homeIconPath), true);

    // 2. Delete the generated icon and simulate `next typegen` — MUST NOT mutate disk
    unlinkSync(homeIconPath);
    const prevArgv = process.argv;
    try {
      process.argv = [...prevArgv.slice(0, 2), 'typegen'];
      await wrapped('phase-development-server', {});
      assert.equal(existsSync(homeIconPath), false, 'next typegen must not generate or mutate icons');
    } finally {
      process.argv = prevArgv;
    }

    // 3. phase-production-server MUST NOT generate or start a watcher
    await wrapped('phase-production-server', {});
    assert.equal(existsSync(homeIconPath), false, 'phase-production-server must not generate icons');
  });

  it('CLI end-to-end: iconify-gen init -> generate -> tsc -> --check -> list --stats / --json / --files', () => {
    const root = createE2EProject({
      name: 'cli-full-workflow',
      packageJson: {
        name: 'cli-full-workflow',
        private: true,
        type: 'module',
        dependencies: {
          react: '^19.0.0',
          '@iconify-json/mdi': '^1.2.3',
        },
      },
      files: {
        'tsconfig.json': `{
  // Keep user comment intact
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
  },
  "include": ["src"],
}
`,
        'src/App.tsx': `import HomeIcon from '~icons/mdi/home';
import BellIcon from '~icons/mdi/bell';
export function App() {
  return <div><HomeIcon /><BellIcon /></div>;
}
`,
      },
    });

    // 1. init --yes preserves JSONC comments and configures tsconfig paths
    const initRes = runCli({ args: ['init', '--yes'], cwd: root });
    assert.equal(initRes.status, 0, initRes.stderr || initRes.stdout);
    const updatedTsconfig = readFileSync(join(root, 'tsconfig.json'), 'utf8');
    assert.ok(updatedTsconfig.includes('// Keep user comment intact'));
    assert.ok(updatedTsconfig.includes('"~icons/*"'));
    assert.equal(existsSync(join(root, 'iconify-gen.config.json')), true);

    // 2. Generate with --dts and --barrel
    const genRes = runCli({ args: ['--dts', '--barrel'], cwd: root });
    assert.equal(genRes.status, 0, genRes.stderr || genRes.stdout);
    assert.ok(genRes.stdout.includes('2 written'));

    // 3. Real strict TypeScript check passes on initialized project
    assertTscPasses({ cwd: root });

    // 4. --check exits 0 when synced
    const checkOk = runCli({ args: ['--dts', '--barrel', '--check'], cwd: root });
    assert.equal(checkOk.status, 0, checkOk.stderr || checkOk.stdout);

    // 5. list --stats, list --files, and list --json report accurate data
    const statsRes = runCli({ args: ['list', '--stats'], cwd: root });
    assert.equal(statsRes.status, 0, statsRes.stderr);
    assert.ok(statsRes.stdout.includes('Icons:      2 (1 set)'));
    assert.ok(statsRes.stdout.includes('all synced'));

    const filesRes = runCli({ args: ['list', '--files'], cwd: root });
    assert.equal(filesRes.status, 0, filesRes.stderr);
    assert.ok(filesRes.stdout.includes('src/App.tsx'));

    const jsonRes = runCli({ args: ['list', '--json'], cwd: root });
    assert.equal(jsonRes.status, 0, jsonRes.stderr);
    const parsed = JSON.parse(jsonRes.stdout) as {
      totals: { icons: number; sets: number; synced: number; outOfSync: number };
      icons: Array<{ id: string }>;
    };
    assert.equal(parsed.totals.icons, 2);
    assert.equal(parsed.totals.sets, 1);
    assert.equal(parsed.totals.synced, 2);
    assert.equal(parsed.totals.outOfSync, 0);

    // 6. Typo import produces file:line + fuzzy suggestion and exits 1
    writeProjectFile({
      root,
      relativePath: 'src/Typo.tsx',
      contents: `import Bad from '~icons/mdi/hmoe';\nexport const X = () => <Bad />;\n`,
    });
    const typoRes = runCli({ args: ['--check'], cwd: root });
    assert.equal(typoRes.status, 1);
    const errText = `${typoRes.stdout}\n${typoRes.stderr}`;
    assert.ok(errText.includes('src/Typo.tsx:1'), `Expected file:line in:\n${errText}`);
    assert.ok(errText.includes('home'), `Expected fuzzy suggestion "home" in:\n${errText}`);
  });

  it('CLI loads iconify-gen.config.ts with defineConfig + async transformSvg and compiles cleanly', () => {
    const root = createE2EProject({
      name: 'cli-ts-config',
      files: {
        'tsconfig.json': JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'Bundler',
              jsx: 'react-jsx',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              paths: { '~icons/*': ['./src/icons/*'] },
            },
            include: ['src'],
          },
          null,
          2,
        ),
        'iconify-gen.config.ts': `import { defineConfig } from '${REPO_ROOT.replace(/\\/g, '/')}/dist/index.js';

export default defineConfig({
  include: ['mdi:bell'],
  barrel: true,
  dts: true,
  scale: 1.25,
  defaultProps: { 'aria-hidden': true },
  async transformSvg(body, ctx) {
    return \`<g data-origin="\${ctx.set}:\${ctx.name}">\${body}</g>\`;
  },
});
`,
        'src/App.tsx': `import HomeIcon from '~icons/mdi/home';
import { getIcon } from './icons';
export function App() {
  const Bell = getIcon('mdi:bell');
  return <div><HomeIcon /><Bell /></div>;
}
`,
      },
    });

    const gen = runCli({ args: [], cwd: root, runtime: 'bun' });
    assert.equal(gen.status, 0, gen.stderr || gen.stdout);
    assert.ok(gen.stdout.includes('2 written'));
    assert.ok(readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8').includes('data-origin="mdi:home"'));

    assertTscPasses({ cwd: root });

    const check = runCli({ args: ['--check'], cwd: root, runtime: 'bun' });
    assert.equal(check.status, 0, check.stderr || check.stdout);
  });

  it('watchIcons live lifecycle: adds icons, recovers from typo errors, reloads .mjs config, and prunes deletions', async () => {
    const root = createE2EProject({
      name: 'watch-lifecycle',
      files: {
        'iconify-gen.config.mjs': `export default { barrel: true, dts: true, scale: 1 };\n`,
        'src/App.tsx': `import HomeIcon from '~icons/mdi/home';\nexport const App = () => <HomeIcon />;\n`,
      },
    });

    const syncs: GenerateIconsResult[] = [];
    const errors: string[] = [];

    const handle = await watchIcons({
      cwd: root,
      debounceMs: 40,
      onSync: res => syncs.push(res),
      onError: err => errors.push(err instanceof Error ? err.message : String(err)),
    });

    try {
      await waitForCondition({
        predicate: () => existsSync(join(root, 'src', 'icons', 'mdi', 'home.tsx')),
        label: 'initial sync generated mdi/home.tsx',
      });

      // 1. Add a second file importing a new icon
      writeProjectFile({
        root,
        relativePath: 'src/Nav.tsx',
        contents: `import BellIcon from '~icons/mdi/bell';\nexport const Nav = () => <BellIcon />;\n`,
      });
      await waitForCondition({
        predicate: () => existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')),
        label: 'mdi/bell.tsx generated on file add',
      });
      assert.ok(readFileSync(join(root, 'src', 'icons', 'index.ts'), 'utf8').includes("'mdi:bell'"));

      // 2. Introduce a typo — watcher reports error with file:line + fuzzy match and stays alive
      const errCountBefore = errors.length;
      writeProjectFile({
        root,
        relativePath: 'src/Nav.tsx',
        contents: `import Bad from '~icons/mdi/hmoe';\nexport const Nav = () => <Bad />;\n`,
      });
      await waitForCondition({
        predicate: () => errors.length > errCountBefore,
        label: 'onError fired for typo icon',
      });
      const lastErr = errors[errors.length - 1] ?? '';
      assert.ok(lastErr.includes('src/Nav.tsx:1'), `Expected file:line in: ${lastErr}`);
      assert.ok(lastErr.includes('home'), `Expected fuzzy suggestion in: ${lastErr}`);

      // 3. Fix typo — watcher recovers and generates new icon + prunes old bell
      writeProjectFile({
        root,
        relativePath: 'src/Nav.tsx',
        contents: `import AccountIcon from '~icons/mdi/account';\nexport const Nav = () => <AccountIcon />;\n`,
      });
      await waitForCondition({
        predicate: () =>
          existsSync(join(root, 'src', 'icons', 'mdi', 'account.tsx')) &&
          !existsSync(join(root, 'src', 'icons', 'mdi', 'bell.tsx')),
        label: 'watcher recovered, generated mdi/account.tsx and pruned mdi/bell.tsx',
      });

      // 4. Edit iconify-gen.config.mjs live — scale changes from 1em to 2em
      writeProjectFile({
        root,
        relativePath: 'iconify-gen.config.mjs',
        contents: `export default { barrel: true, dts: true, scale: 2 };\n`,
      });
      await waitForCondition({
        predicate: () => readFileSync(join(root, 'src', 'icons', 'mdi', 'home.tsx'), 'utf8').includes('width="2em"'),
        label: 'live config reload updated generated width to 2em',
      });

      // 5. Delete Nav.tsx — watcher prunes mdi/account.tsx and updates barrel
      unlinkSync(join(root, 'src', 'Nav.tsx'));
      await waitForCondition({
        predicate: () => !existsSync(join(root, 'src', 'icons', 'mdi', 'account.tsx')),
        label: 'deleted source file pruned mdi/account.tsx',
      });
      assert.equal(readFileSync(join(root, 'src', 'icons', 'index.ts'), 'utf8').includes("'mdi:account'"), false);
      assert.ok(syncs.length >= 3);
    } finally {
      handle.close();
    }
  });

  it('Packed npm tarball exposes valid bin, ESM, and CJS exports (., ./vite, ./next) in an isolated consumer', () => {
    const packDir = mkdtempSync(join(tmpdir(), 'iconify-gen-pack-'));
    try {
      // Pack using npm/bun into packDir
      const packOut = execFileSync('bun', ['pm', 'pack', '--destination', packDir], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      const tgzMatch = packOut.match(/([^\r\n]+\.tgz)/);
      assert.ok(tgzMatch?.[1], `Could not find packed .tgz path in:\n${packOut}`);
      const tgzPath = tgzMatch[1].trim();
      assert.equal(existsSync(tgzPath), true);

      // Extract tarball into an isolated consumer directory (no repo src/ available)
      const consumerRoot = createE2EProject({
        name: 'packed-consumer',
        linkNodeModules: false,
        files: {
          'src/App.tsx': `import HomeIcon from '~icons/mdi/home';\nexport const App = () => <HomeIcon />;\n`,
        },
      });
      const pkgDir = join(consumerRoot, 'node_modules', 'iconify-gen');
      mkdirSync(pkgDir, { recursive: true });
      execFileSync('tar', ['-xzf', tgzPath, '--strip-components=1', '-C', pkgDir], { stdio: 'pipe' });

      // Provide runtime dependency (@iconify/utils) + icon set (@iconify-json/mdi) inside consumer node_modules
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      symlinkSync(join(REPO_ROOT, 'node_modules', '@iconify'), join(consumerRoot, 'node_modules', '@iconify'), linkType);
      symlinkSync(
        join(REPO_ROOT, 'node_modules', '@iconify-json'),
        join(consumerRoot, 'node_modules', '@iconify-json'),
        linkType,
      );

      // Verify package manifest files
      const packedPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
        bin: Record<string, string>;
        exports: Record<string, { types: string; import: string; default: string }>;
      };
      assert.equal(existsSync(join(pkgDir, packedPkg.bin['iconify-gen']!)), true);
      for (const entry of Object.values(packedPkg.exports)) {
        assert.equal(existsSync(join(pkgDir, entry.types)), true, `Missing types file ${entry.types}`);
        assert.equal(existsSync(join(pkgDir, entry.import)), true, `Missing import file ${entry.import}`);
        assert.equal(existsSync(join(pkgDir, entry.default)), true, `Missing default file ${entry.default}`);
      }

      // 1. Run CLI binary directly with real Node
      const cliOut = execFileSync('node', [join(pkgDir, packedPkg.bin['iconify-gen']!), '--barrel', '--dts'], {
        cwd: consumerRoot,
        encoding: 'utf8',
      });
      assert.ok(cliOut.includes('1 written'));
      assert.equal(existsSync(join(consumerRoot, 'src', 'icons', 'mdi', 'home.tsx')), true);

      // 2. Verify real Node ESM imports (., ./vite, ./next)
      execFileSync(
        'node',
        [
          '--input-type=module',
          '-e',
          `import * as main from 'iconify-gen';
           import * as vite from 'iconify-gen/vite';
           import * as next from 'iconify-gen/next';
           if (typeof main.generateIcons !== 'function' || typeof main.defineConfig !== 'function') throw new Error('bad main ESM');
           if (typeof vite.iconifyGen !== 'function') throw new Error('bad vite ESM');
           if (typeof next.withIconifyGen !== 'function') throw new Error('bad next ESM');`,
        ],
        { cwd: consumerRoot, stdio: 'pipe' },
      );

      // 3. Verify real Node CJS require() (., ./vite, ./next)
      execFileSync(
        'node',
        [
          '-e',
          `const main = require('iconify-gen');
           const vite = require('iconify-gen/vite');
           const next = require('iconify-gen/next');
           if (typeof main.generateIcons !== 'function' || typeof main.defineConfig !== 'function') throw new Error('bad main CJS');
           if (typeof vite.iconifyGen !== 'function') throw new Error('bad vite CJS');
           if (typeof next.withIconifyGen !== 'function') throw new Error('bad next CJS');`,
        ],
        { cwd: consumerRoot, stdio: 'pipe' },
      );
    } finally {
      rmSync(packDir, { recursive: true, force: true });
    }
  });
});
