import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { generateIcons } from '../../src/index.js';
import {
  assertSvelteSfcCompiles,
  assertTscPasses,
  assertVueSfcCompiles,
  assertVueTscPasses,
  cleanupE2EDirs,
  createE2EProject,
} from './helpers.js';

const GRADIENT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 16">
  <defs>
    <linearGradient id="grad1" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#ff0000" />
      <stop offset="100%" stop-color="#00ff00" />
    </linearGradient>
    <clipPath id="clip1">
      <rect width="32" height="16" rx="2" />
    </clipPath>
  </defs>
  <g clip-path="url(#clip1)">
    <rect width="32" height="16" fill="url(#grad1)" stroke="#123456" />
  </g>
</svg>
`;

const NON_REACT_FORBIDDEN_MODULES = ['react', '@types/react', 'react-dom'];

afterEach(() => {
  cleanupE2EDirs();
});

describe('E2E: real framework compilers & runtime rendering', () => {
  it('React (tsx + jsx, jsx + raw, forwardRef, defaultProps, aspect, currentColor, transformSvg, barrel, dts) passes strict tsc and React SSR', async () => {
    const root = createE2EProject({
      name: 'react-full',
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
            include: ['src', 'typecheck'],
          },
          null,
          2,
        ),
        'typecheck/wildcard.tsx': `import FutureIcon from '~icons/future-set/star';
export const WildcardEl = () => <FutureIcon className="future" width="24" />;
`,
        'custom-icons/logo.svg': GRADIENT_SVG,
        'src/App.tsx': `import { useRef } from 'react';
import HomeIcon from '~icons/mdi/home';
import BrandLogo from '~icons/brand/logo';
import { icons, getIcon, type IconName } from './icons';

export function App() {
  const ref = useRef<SVGSVGElement>(null);
  const dynamicName: IconName = 'mdi:account';
  const AccountIcon = getIcon(dynamicName);
  const BellIcon = icons['mdi:bell'];

  return (
    <div>
      <HomeIcon ref={ref} className="override" data-testid="home" />
      <BrandLogo ref={ref} />
      <AccountIcon />
      <BellIcon />
    </div>
  );
}
`,
      },
    });

    const result = await generateIcons({
      cwd: root,
      include: ['mdi:account', 'mdi:bell'],
      barrel: true,
      dts: true,
      defaultProps: { className: 'icon-default', 'aria-hidden': true },
      sizeMode: 'aspect',
      scale: 1.5,
      currentColor: true,
      forwardRef: true,
      customCollections: { brand: './custom-icons' },
      async transformSvg(body, ctx) {
        return `<g data-set="${ctx.set}" data-name="${ctx.name}" data-source="${ctx.source}">${body}</g>`;
      },
    });

    assert.equal(result.written, 4);
    assert.equal(result.barrel, 'written');
    assert.equal(result.dtsWritten, true);

    // 1. Real strict TypeScript check (including generated icons, barrel, and .d.ts)
    assertTscPasses({ cwd: root });

    // 2. Real React SSR runtime verification
    const homeMod = (await import(pathToFileURL(join(root, 'src', 'icons', 'mdi', 'home.tsx')).href)) as {
      default: React.ForwardRefExoticComponent<React.SVGProps<SVGSVGElement> & React.RefAttributes<SVGSVGElement>>;
    };
    const logoMod = (await import(pathToFileURL(join(root, 'src', 'icons', 'brand', 'logo.tsx')).href)) as {
      default: React.ForwardRefExoticComponent<React.SVGProps<SVGSVGElement> & React.RefAttributes<SVGSVGElement>>;
    };
    const barrelMod = (await import(pathToFileURL(join(root, 'src', 'icons', 'index.ts')).href)) as {
      icons: Record<string, React.ComponentType<React.SVGProps<SVGSVGElement>>>;
      getIcon: (name: string) => React.ComponentType<React.SVGProps<SVGSVGElement>>;
    };

    const HomeIcon = homeMod.default;
    const BrandLogo = logoMod.default;

    assert.equal(HomeIcon.displayName, 'mdi:home');
    assert.equal(BrandLogo.displayName, 'brand:logo');
    assert.equal(barrelMod.getIcon('mdi:home'), HomeIcon);
    assert.equal(barrelMod.icons['brand:logo'], BrandLogo);

    // Default props + caller overrides + transformSvg + scale
    const defaultHtml = renderToStaticMarkup(React.createElement(HomeIcon));
    assert.ok(defaultHtml.includes('class="icon-default"'));
    assert.ok(defaultHtml.includes('aria-hidden="true"'));
    assert.ok(defaultHtml.includes('width="1.5em"'));
    assert.ok(defaultHtml.includes('height="1.5em"'));
    assert.ok(defaultHtml.includes('data-set="mdi"'));
    assert.ok(defaultHtml.includes('data-name="home"'));
    assert.ok(defaultHtml.includes('data-source="local"'));

    const overriddenHtml = renderToStaticMarkup(
      React.createElement(HomeIcon, { className: 'custom-cls', 'aria-hidden': false, width: '32' }),
    );
    assert.ok(overriddenHtml.includes('class="custom-cls"'));
    assert.equal(overriddenHtml.includes('icon-default'), false);
    assert.ok(overriddenHtml.includes('aria-hidden="false"'));
    assert.ok(overriddenHtml.includes('width="32"'));

    // Aspect ratio sizing (32x16 @ scale 1.5 -> width 3em, height 1.5em) + currentColor + unique useId across double mount
    const doubleLogoHtml = renderToStaticMarkup(
      React.createElement('div', null, React.createElement(BrandLogo), React.createElement(BrandLogo)),
    );
    assert.ok(doubleLogoHtml.includes('width="3em"'));
    assert.ok(doubleLogoHtml.includes('height="1.5em"'));
    assert.ok(doubleLogoHtml.includes('stroke="currentColor"'));
    assert.equal(doubleLogoHtml.includes('#123456'), false);

    const gradIds = [...doubleLogoHtml.matchAll(/<linearGradient id="([^"]+)"/g)].map(match => match[1]);
    assert.equal(gradIds.length, 2, `Expected 2 mounted linearGradient IDs in: ${doubleLogoHtml}`);
    assert.notEqual(gradIds[0], gradIds[1], 'Double-mounted gradient icons must have distinct scoped IDs');
    assert.ok(doubleLogoHtml.includes(`fill="url(#${gradIds[0]})"`));
    assert.ok(doubleLogoHtml.includes(`fill="url(#${gradIds[1]})"`));

    const clipIds = [...doubleLogoHtml.matchAll(/<clipPath id="([^"]+)"/g)].map(match => match[1]);
    assert.equal(clipIds.length, 2);
    assert.notEqual(clipIds[0], clipIds[1]);
    assert.ok(doubleLogoHtml.includes(`clip-path="url(#${clipIds[0]})"`));
    assert.ok(doubleLogoHtml.includes(`clip-path="url(#${clipIds[1]})"`));

    // 3. Also verify renderMode: 'raw' passes tsc and React SSR with scoped IDs
    await generateIcons({
      cwd: root,
      include: ['mdi:account', 'mdi:bell'],
      renderMode: 'raw',
      forwardRef: true,
      barrel: true,
      dts: true,
      customCollections: { brand: './custom-icons' },
    });
    assertTscPasses({ cwd: root });

    const rawLogoMod = (await import(
      `${pathToFileURL(join(root, 'src', 'icons', 'brand', 'logo.tsx')).href}?raw=1`
    )) as { default: React.ComponentType<React.SVGProps<SVGSVGElement>> };
    const rawDouble = renderToStaticMarkup(
      React.createElement('div', null, React.createElement(rawLogoMod.default), React.createElement(rawLogoMod.default)),
    );
    const rawGradIds = [...rawDouble.matchAll(/<linearGradient id="([^"]+)"/g)].map(match => match[1]);
    assert.equal(rawGradIds.length, 2);
    assert.notEqual(rawGradIds[0], rawGradIds[1]);
  });

  it('Preact (v11) passes strict tsc with React blocked, including gradient useId, barrel, raw mode, and .d.ts wildcard', async () => {
    const root = createE2EProject({
      name: 'preact-compiler',
      files: {
        'tsconfig.json': JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'Bundler',
              jsx: 'react-jsx',
              jsxImportSource: 'preact',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              paths: { '~icons/*': ['./src/icons/*'] },
            },
            include: ['src', 'typecheck'],
          },
          null,
          2,
        ),
        'typecheck/wildcard.tsx': `import FutureIcon from '~icons/future-set/star';
export const WildcardEl = () => <FutureIcon class="future" width="24" />;
`,
        'custom-icons/logo.svg': GRADIENT_SVG,
        'src/App.tsx': `import HomeIcon from '~icons/mdi/home';
import BrandLogo from '~icons/brand/logo';
import { icons, getIcon, type IconName } from './icons';

export function App() {
  const key: IconName = 'mdi:home';
  const I = getIcon(key);
  const G = icons['brand:logo'];
  return (
    <div>
      <HomeIcon class="icon" aria-hidden={true} />
      <BrandLogo />
      <I />
      <G />
    </div>
  );
}
`,
      },
    });

    for (const renderMode of ['jsx', 'raw'] as const) {
      await generateIcons({
        cwd: root,
        framework: 'preact',
        renderMode,
        barrel: true,
        dts: true,
        defaultProps: { class: 'preact-icon', 'aria-hidden': true },
        customCollections: { brand: './custom-icons' },
      });

      const dts = readFileSync(join(root, 'src', 'icons', 'iconify-gen.d.ts'), 'utf8');
      assert.equal(dts.includes("from 'react'"), false);

      assertTscPasses({ cwd: root, forbiddenModules: NON_REACT_FORBIDDEN_MODULES });
    }
  });

  it('SolidJS passes strict tsc with React blocked, including createUniqueId, barrel, raw mode, and .d.ts', async () => {
    const root = createE2EProject({
      name: 'solid-compiler',
      files: {
        'tsconfig.json': JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'Bundler',
              jsx: 'preserve',
              jsxImportSource: 'solid-js',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              paths: { '~icons/*': ['./src/icons/*'] },
            },
            include: ['src', 'typecheck'],
          },
          null,
          2,
        ),
        'typecheck/wildcard.tsx': `import FutureIcon from '~icons/future-set/star';
export const WildcardEl = () => <FutureIcon class="future" width="24" />;
`,
        'custom-icons/logo.svg': GRADIENT_SVG,
        'src/App.tsx': `import HomeIcon from '~icons/mdi/home';
import BrandLogo from '~icons/brand/logo';
import { icons, getIcon, type IconName } from './icons';

export function App() {
  const key: IconName = 'mdi:home';
  const I = getIcon(key);
  const G = icons['brand:logo'];
  return (
    <div>
      <HomeIcon class="icon" />
      <BrandLogo />
      <I />
      <G />
    </div>
  );
}
`,
      },
    });

    for (const renderMode of ['jsx', 'raw'] as const) {
      await generateIcons({
        cwd: root,
        framework: 'solid',
        renderMode,
        barrel: true,
        dts: true,
        defaultProps: { class: 'solid-icon', 'aria-hidden': true },
        customCollections: { brand: './custom-icons' },
      });

      const dts = readFileSync(join(root, 'src', 'icons', 'iconify-gen.d.ts'), 'utf8');
      assert.equal(dts.includes("from 'react'"), false);

      assertTscPasses({ cwd: root, forbiddenModules: NON_REACT_FORBIDDEN_MODULES });
    }
  });

  it('Vue 3 passes real vue-tsc AND vue/compiler-sfc across plain, gradient useId, raw mode, defaultProps, barrel (.vue), and .d.ts', async () => {
    const root = createE2EProject({
      name: 'vue-compiler',
      files: {
        'tsconfig.json': JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'Bundler',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              paths: { '~icons/*': ['./src/icons/*'] },
            },
            include: ['src/**/*.ts', 'src/**/*.d.ts', 'src/**/*.vue'],
          },
          null,
          2,
        ),
        'custom-icons/logo.svg': GRADIENT_SVG,
        'src/App.vue': `<script setup lang="ts">
import HomeIcon from '~icons/mdi/home';
import BrandLogo from '~icons/brand/logo';
import { icons, getIcon, type IconName } from './icons';

const key: IconName = 'mdi:home';
const I = getIcon(key);
const G = icons['brand:logo'];
</script>

<template>
  <div>
    <HomeIcon class="icon" />
    <BrandLogo />
    <component :is="I" />
    <component :is="G" />
  </div>
</template>
`,
      },
    });

    for (const renderMode of ['jsx', 'raw'] as const) {
      await generateIcons({
        cwd: root,
        framework: 'vue',
        renderMode,
        barrel: true,
        dts: true,
        defaultProps: { class: 'vue-icon', 'aria-hidden': true, tabindex: 0 },
        customCollections: { brand: './custom-icons' },
      });

      const barrel = readFileSync(join(root, 'src', 'icons', 'index.ts'), 'utf8');
      assert.ok(barrel.includes("from './mdi/home.vue'"));
      assert.ok(barrel.includes("from './brand/logo.vue'"));

      const dts = readFileSync(join(root, 'src', 'icons', 'iconify-gen.d.ts'), 'utf8');
      assert.equal(dts.includes("from 'react'"), false);

      assertVueSfcCompiles({ filePath: join(root, 'src', 'icons', 'mdi', 'home.vue') });
      assertVueSfcCompiles({ filePath: join(root, 'src', 'icons', 'brand', 'logo.vue') });
      assertVueSfcCompiles({ filePath: join(root, 'src', 'App.vue') });
      assertVueTscPasses({ cwd: root });
    }
  });

  it('Svelte 5 passes real svelte/compiler (client + server, 0 warnings) AND tsc on barrel (.svelte) + .d.ts with React blocked', async () => {
    const root = createE2EProject({
      name: 'svelte-compiler',
      files: {
        'tsconfig.json': JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'Bundler',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              paths: { '~icons/*': ['./src/icons/*'] },
            },
            include: ['src/**/*.ts', 'src/**/*.d.ts'],
          },
          null,
          2,
        ),
        'src/svelte-shims.d.ts': `declare module '*.svelte' {
  import type { Component } from 'svelte';
  import type { SVGAttributes } from 'svelte/elements';
  const SvelteComponent: Component<SVGAttributes<SVGSVGElement>>;
  export default SvelteComponent;
}
`,
        'custom-icons/logo.svg': GRADIENT_SVG,
        'src/App.svelte': `<script lang="ts">
  import HomeIcon from '~icons/mdi/home';
  import BrandLogo from '~icons/brand/logo';
  import { icons, getIcon, type IconName } from './icons';

  const key: IconName = 'mdi:home';
  const I = getIcon(key);
  const G = icons['brand:logo'];
</script>

<HomeIcon class="icon" />
<BrandLogo />
<I />
<G />
`,
        'src/consumer.ts': `import HomeIcon from '~icons/mdi/home';
import { icons, getIcon, type IconName } from './icons';

export const home = HomeIcon;
export const key: IconName = 'brand:logo';
export const picked = getIcon(key);
export const all = icons;
`,
      },
    });

    for (const renderMode of ['jsx', 'raw'] as const) {
      await generateIcons({
        cwd: root,
        framework: 'svelte',
        renderMode,
        barrel: true,
        dts: true,
        defaultProps: { class: 'svelte-icon', 'aria-hidden': true },
        customCollections: { brand: './custom-icons' },
      });

      const barrel = readFileSync(join(root, 'src', 'icons', 'index.ts'), 'utf8');
      assert.ok(barrel.includes("from './mdi/home.svelte'"));
      assert.ok(barrel.includes("from './brand/logo.svelte'"));

      const dts = readFileSync(join(root, 'src', 'icons', 'iconify-gen.d.ts'), 'utf8');
      assert.equal(dts.includes("from 'react'"), false);

      assertSvelteSfcCompiles({ filePath: join(root, 'src', 'icons', 'mdi', 'home.svelte') });
      assertSvelteSfcCompiles({ filePath: join(root, 'src', 'icons', 'brand', 'logo.svelte') });
      assertSvelteSfcCompiles({ filePath: join(root, 'src', 'App.svelte') });
      assertTscPasses({ cwd: root, forbiddenModules: NON_REACT_FORBIDDEN_MODULES });
    }

    // Verify Svelte 5 runtime SSR rendering with real svelte/server
    const { compile: compileSvelte } = await import('svelte/compiler');
    const { render: renderSvelte } = await import('svelte/server');
    const logoSvelte = readFileSync(join(root, 'src', 'icons', 'brand', 'logo.svelte'), 'utf8');
    const compiledLogo = compileSvelte(logoSvelte, { filename: 'logo.svelte', generate: 'server' });
    const compiledPath = join(root, 'src', 'icons', 'brand', 'logo.server.mjs');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(compiledPath, compiledLogo.js.code, 'utf8');
    const svelteMod = (await import(pathToFileURL(compiledPath).href)) as {
      default: import('svelte').Component<Record<string, unknown>>;
    };
    const rendered1 = renderSvelte(svelteMod.default, { props: { 'data-test': 'one' } });
    const rendered2 = renderSvelte(svelteMod.default, { props: { 'data-test': 'two' } });
    assert.ok(rendered1.body.includes('<svg'));
    assert.ok(rendered1.body.includes('data-test="one"'));
    assert.ok(rendered2.body.includes('data-test="two"'));
    assert.match(rendered1.body, /<linearGradient id="[^"]+grad1"/);
  });
});
