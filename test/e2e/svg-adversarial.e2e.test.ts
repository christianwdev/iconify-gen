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
  cleanupE2EDirs,
  createE2EProject,
} from './helpers.js';

const COMPLEX_REAL_WORLD_SVG = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Illustrator / Figma export style SVG with multiple defs, filters, masks, use, xlink:href, style tag & inline styles -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="-4 -4 56 32" xml:space="preserve">
  <defs>
    <linearGradient id="paint0_linear" x1="0" y1="0" x2="48" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FF5500" />
      <stop offset="100%" stop-color="#0055FF" />
    </linearGradient>
    <radialGradient id="paint1_radial" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.8" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
    </radialGradient>
    <clipPath id="clip_main">
      <rect x="0" y="0" width="48" height="24" rx="4" />
    </clipPath>
    <mask id="mask_cutout">
      <rect width="48" height="24" fill="#fff" />
      <circle cx="24" cy="12" r="5" fill="#000" />
    </mask>
    <filter id="soft_glow">
      <feGaussianBlur stdDeviation="1.5" />
    </filter>
    <path id="reusable_star" d="M24 4L26 10L32 12L26 14L24 20L22 14L16 12L22 10Z" />
  </defs>
  <style>
    .bg { fill: url(#paint0_linear); }
  </style>
  <g clip-path="url(#clip_main)" mask="url(#mask_cutout)">
    <rect class="bg" width="48" height="24" />
    <circle cx="24" cy="12" r="10" style="fill: url(#paint1_radial); stroke: #222222; stroke-width: 1.5px;" filter="url(#soft_glow)" />
    <use href="#reusable_star" fill="none" stroke="#333333" />
    <use xlink:href="#reusable_star" fill="transparent" stroke="currentColor" opacity="0.5" />
  </g>
</svg>
`;

const CURRENT_COLOR_EDGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <defs>
    <linearGradient id="keep_grad"><stop offset="0%" stop-color="#111" /><stop offset="100%" stop-color="#999" /></linearGradient>
  </defs>
  <path d="M1 1h22v22H1z" fill="none" stroke="#abcdef" />
  <circle cx="12" cy="12" r="6" fill="transparent" stroke="rgb(10, 20, 30)" />
  <rect x="2" y="2" width="4" height="4" fill="url(#keep_grad)" stroke="none" />
  <rect x="8" y="8" width="4" height="4" fill="red" stroke="currentColor" />
</svg>
`;

afterEach(() => {
  cleanupE2EDirs();
});

describe('E2E: adversarial SVGs, edge cases, and collision handling', () => {
  it('handles complex Figma/Illustrator SVG (<defs>, <mask>, <filter>, <use>, xlink:href, <style>, negative viewBox) across React, Vue, and Svelte', async () => {
    const root = createE2EProject({
      name: 'adversarial-svg',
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
        'custom/complex.svg': COMPLEX_REAL_WORLD_SVG,
        'custom/colors.svg': CURRENT_COLOR_EDGE_SVG,
        'src/App.tsx': `import Complex from '~icons/custom/complex';
import Colors from '~icons/custom/colors';
export const App = () => <div><Complex /><Colors /></div>;
`,
      },
    });

    await generateIcons({
      cwd: root,
      customCollections: { custom: './custom' },
      currentColor: true,
      sizeMode: 'aspect',
      barrel: true,
      dts: true,
    });

    assertTscPasses({ cwd: root });

    // Render complex SVG mounted TWICE in React SSR — every single ID must be distinct & consistent
    const complexMod = (await import(pathToFileURL(join(root, 'src', 'icons', 'custom', 'complex.tsx')).href)) as {
      default: React.ComponentType<React.SVGProps<SVGSVGElement>>;
    };
    const html = renderToStaticMarkup(
      React.createElement('div', null, React.createElement(complexMod.default), React.createElement(complexMod.default)),
    );

    assert.ok(html.includes('viewBox="-4 -4 56 32"'), 'Negative viewBox origin must be preserved');
    for (const idBase of ['paint0_linear', 'paint1_radial', 'clip_main', 'mask_cutout', 'soft_glow', 'reusable_star']) {
      const matches = [...html.matchAll(new RegExp(`id="([^"]*${idBase})"`, 'g'))].map(m => m[1]);
      assert.equal(matches.length, 2, `Expected 2 mounted IDs for ${idBase} in:\n${html}`);
      assert.notEqual(matches[0], matches[1], `IDs for ${idBase} must not collide across instances`);
    }

    // Check currentColor preserved `none`, `transparent`, `url(#...)`, and normalized hex/rgb/named colors
    const colorsMod = (await import(pathToFileURL(join(root, 'src', 'icons', 'custom', 'colors.tsx')).href)) as {
      default: React.ComponentType<React.SVGProps<SVGSVGElement>>;
    };
    const colorsHtml = renderToStaticMarkup(React.createElement(colorsMod.default));
    assert.ok(colorsHtml.includes('fill="none"'));
    assert.ok(colorsHtml.includes('fill="transparent"'));
    assert.ok(colorsHtml.includes('stroke="none"'));
    assert.match(colorsHtml, /fill="url\(#[^"]+keep_grad\)"/);
    assert.equal(colorsHtml.includes('#abcdef'), false);
    assert.equal(colorsHtml.includes('rgb(10, 20, 30)'), false);
    assert.equal(colorsHtml.includes('fill="red"'), false);

    // Same adversarial SVGs must also compile cleanly in Vue 3 and Svelte 5
    await generateIcons({
      cwd: root,
      framework: 'vue',
      customCollections: { custom: './custom' },
      currentColor: true,
    });
    assertVueSfcCompiles({ filePath: join(root, 'src', 'icons', 'custom', 'complex.vue') });
    assertVueSfcCompiles({ filePath: join(root, 'src', 'icons', 'custom', 'colors.vue') });

    await generateIcons({
      cwd: root,
      framework: 'svelte',
      customCollections: { custom: './custom' },
      currentColor: true,
    });
    assertSvelteSfcCompiles({ filePath: join(root, 'src', 'icons', 'custom', 'complex.svelte') });
    assertSvelteSfcCompiles({ filePath: join(root, 'src', 'icons', 'custom', 'colors.svelte') });
  });

  it('handles reserved JS identifiers, digit-leading icon names, barrel identifier collisions, and CRLF + spaces in file paths', async () => {
    const simpleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="currentColor" /></svg>`;
    const root = createE2EProject({
      name: 'edge-names-and-paths',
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
        'custom-a/default.svg': simpleSvg,
        'custom-a/class.svg': simpleSvg,
        'custom-a/3d-box.svg': simpleSvg,
        // Intentional barrel PascalCase collision: set "a-b" + icon "c" === set "a" + icon "b-c" === "ABC"
        'set-ab/c.svg': simpleSvg,
        'set-a/b-c.svg': simpleSvg,
        // Source file with spaces in directory name + CRLF line endings + multiline import
        'src/my components/My Icon Page.tsx': [
          "import DefaultIcon from '~icons/custom-a/default';",
          "import ClassIcon from '~icons/custom-a/class';",
          "import ThreeD from '~icons/custom-a/3d-box';",
          'import {',
          '  default as FirstCollision,',
          "} from '~icons/a-b/c';",
          "import SecondCollision from '~icons/a/b-c';",
          "import { icons, getIcon } from '../icons';",
          '',
          'export function Page() {',
          "  const A = getIcon('a-b:c');",
          "  const B = icons['a:b-c'];",
          '  return <div><DefaultIcon /><ClassIcon /><ThreeD /><FirstCollision /><SecondCollision /><A /><B /></div>;',
          '}',
          '',
        ].join('\r\n'),
      },
    });

    const result = await generateIcons({
      cwd: root,
      customCollections: {
        'custom-a': './custom-a',
        'a-b': './set-ab',
        a: './set-a',
      },
      barrel: true,
      dts: true,
      forwardRef: true,
    });

    assert.equal(result.written, 5);

    const barrel = readFileSync(join(root, 'src', 'icons', 'index.ts'), 'utf8');
    assert.ok(barrel.includes("'a-b:c':"));
    assert.ok(barrel.includes("'a:b-c':"));
    assert.ok(barrel.includes('ABC_2'), 'Colliding barrel identifiers must be disambiguated');

    assertTscPasses({ cwd: root });

    // Verify disambiguated barrel components render cleanly at runtime
    const barrelMod = (await import(pathToFileURL(join(root, 'src', 'icons', 'index.ts')).href)) as {
      icons: Record<string, React.ComponentType<React.SVGProps<SVGSVGElement>>>;
      getIcon: (name: string) => React.ComponentType<React.SVGProps<SVGSVGElement>>;
    };
    const defaultHtml = renderToStaticMarkup(React.createElement(barrelMod.getIcon('custom-a:default')));
    assert.ok(defaultHtml.includes('<circle'));
    assert.ok(renderToStaticMarkup(React.createElement(barrelMod.icons['a-b:c']!)).includes('<circle'));
    assert.ok(renderToStaticMarkup(React.createElement(barrelMod.icons['a:b-c']!)).includes('<circle'));
  });
});
