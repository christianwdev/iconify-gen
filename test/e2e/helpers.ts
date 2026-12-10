import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compileScript, compileTemplate, parse as parseVueSfc } from 'vue/compiler-sfc';
import { compile as compileSvelte } from 'svelte/compiler';

export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const DIST_CLI_PATH = join(REPO_ROOT, 'dist', 'cli.js');
const REPO_NODE_MODULES = join(REPO_ROOT, 'node_modules');
const VUE_TSC_BIN = join(REPO_NODE_MODULES, 'vue-tsc', 'bin', 'vue-tsc.js');

const trackedDirs = new Set<string>();

export function cleanupE2EDirs(): void {
  for (const dir of trackedDirs) {
    removeE2EDir(dir);
  }
  trackedDirs.clear();
}

export function removeE2EDir(dir: string): void {
  const nmPath = join(dir, 'node_modules');
  if (existsSync(nmPath)) {
    try {
      const stat = lstatSync(nmPath);
      if (stat.isSymbolicLink()) {
        if (process.platform === 'win32') {
          rmdirSync(nmPath);
        } else {
          unlinkSync(nmPath);
        }
      }
    } catch {
      // Fall through to recursive cleanup if already removed
    }
  }
  rmSync(dir, { recursive: true, force: true });
}

export function createE2EProject({
  name,
  files = {},
  packageJson = { name: `e2e-${name}`, private: true, type: 'module' },
  linkNodeModules = true,
}: {
  name: string;
  files?: Record<string, string>;
  packageJson?: Record<string, unknown>;
  linkNodeModules?: boolean;
}): string {
  const root = mkdtempSync(join(tmpdir(), `iconify-gen-e2e-${name}-`));
  trackedDirs.add(root);

  writeProjectFile({
    root,
    relativePath: 'package.json',
    contents: `${JSON.stringify(packageJson, null, 2)}\n`,
  });

  if (linkNodeModules) {
    symlinkSync(
      REPO_NODE_MODULES,
      join(root, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }

  for (const [relativePath, contents] of Object.entries(files)) {
    writeProjectFile({ root, relativePath, contents });
  }

  return root;
}

export function writeProjectFile({
  root,
  relativePath,
  contents,
}: {
  root: string;
  relativePath: string;
  contents: string;
}): string {
  const fullPath = join(root, relativePath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, contents, 'utf8');
  return fullPath;
}

/**
 * Typechecks a project with the real TypeScript compiler.
 * Supports `forbiddenModules` to prove non-React frameworks never pull in `react` types,
 * and explicitly checks project `.d.ts` files even when `skipLibCheck: true`.
 */
export function assertTscPasses({
  cwd,
  tsconfigPath = join(cwd, 'tsconfig.json'),
  forbiddenModules = [],
}: {
  cwd: string;
  tsconfigPath?: string;
  forbiddenModules?: readonly string[];
}): void {
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  assert.equal(configFile.error, undefined, formatDiagnostics(configFile.error ? [configFile.error] : []));

  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(tsconfigPath));
  assert.equal(parsed.errors.length, 0, formatDiagnostics(parsed.errors));

  const host = ts.createCompilerHost(parsed.options);

  if (forbiddenModules.length > 0) {
    const blocked = new Set(forbiddenModules);
    const originalResolve = host.resolveModuleNameLiterals?.bind(host);

    host.resolveModuleNameLiterals = (moduleLiterals, containingFile, redirectedReference, options, containingSourceFile, reusedNames) => {
      const results = originalResolve
        ? originalResolve(moduleLiterals, containingFile, redirectedReference, options, containingSourceFile, reusedNames)
        : moduleLiterals.map(lit =>
            ts.resolveModuleName(lit.text, containingFile, options, host, undefined, redirectedReference),
          );

      return results.map((res, index) => {
        const name = moduleLiterals[index]?.text ?? '';
        const rootPkg = name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0] ?? '';
        if (blocked.has(rootPkg) || blocked.has(name)) {
          return { resolvedModule: undefined };
        }
        return res;
      });
    };
  }

  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: parsed.options,
    host,
  });

  const diagnostics: ts.Diagnostic[] = [...ts.getPreEmitDiagnostics(program)];

  // Even when skipLibCheck is true, always typecheck generated project .d.ts files directly
  const normalizedCwd = resolve(cwd).toLowerCase();
  for (const sourceFile of program.getSourceFiles()) {
    if (!sourceFile.isDeclarationFile) continue;
    const normalizedFile = resolve(sourceFile.fileName).toLowerCase();
    if (!normalizedFile.startsWith(normalizedCwd) || normalizedFile.includes('node_modules')) continue;
    diagnostics.push(...program.getSemanticDiagnostics(sourceFile));
  }

  assert.equal(diagnostics.length, 0, `TypeScript diagnostics in ${cwd}:\n${formatDiagnostics(diagnostics)}`);
}

function formatDiagnostics(diagnostics: readonly ts.Diagnostic[]): string {
  const lines: string[] = [];
  for (const diag of diagnostics) {
    const message = ts.flattenDiagnosticMessageText(diag.messageText, '\n');
    if (diag.file && diag.start !== undefined) {
      const { line, character } = diag.file.getLineAndCharacterOfPosition(diag.start);
      lines.push(`${diag.file.fileName}:${line + 1}:${character + 1} TS${diag.code}: ${message}`);
    } else {
      lines.push(`TS${diag.code}: ${message}`);
    }
  }
  return lines.join('\n');
}

export function assertVueTscPasses({
  cwd,
  tsconfigPath = join(cwd, 'tsconfig.json'),
}: {
  cwd: string;
  tsconfigPath?: string;
}): void {
  try {
    execFileSync('node', [VUE_TSC_BIN, '--noEmit', '-p', tsconfigPath], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    assert.fail(`vue-tsc failed in ${cwd}:\n${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}`);
  }
}

export function assertVueSfcCompiles({ filePath }: { filePath: string }): void {
  const source = readFileSync(filePath, 'utf8');
  const { descriptor, errors } = parseVueSfc(source, { filename: filePath });
  assert.equal(errors.length, 0, `Vue SFC parse errors in ${filePath}: ${JSON.stringify(errors)}`);

  if (descriptor.script || descriptor.scriptSetup) {
    compileScript(descriptor, { id: filePath });
  }

  if (descriptor.template) {
    const compiled = compileTemplate({
      source: descriptor.template.content,
      filename: filePath,
      id: filePath,
    });
    assert.equal(
      compiled.errors.length,
      0,
      `Vue SFC template errors in ${filePath}: ${JSON.stringify(compiled.errors)}`,
    );
  }
}

export function assertSvelteSfcCompiles({ filePath }: { filePath: string }): void {
  const source = readFileSync(filePath, 'utf8');
  for (const generate of ['client', 'server'] as const) {
    const result = compileSvelte(source, { filename: filePath, generate });
    assert.equal(
      result.warnings.length,
      0,
      `Svelte (${generate}) warnings in ${filePath}: ${JSON.stringify(result.warnings)}`,
    );
    assert.ok(result.js.code.length > 0, `Svelte (${generate}) emitted empty JS for ${filePath}`);
  }
}

export function runCli({
  args,
  cwd,
  runtime = 'node',
}: {
  args: string[];
  cwd: string;
  runtime?: 'node' | 'bun';
}): { status: number; stdout: string; stderr: string } {
  const bin = runtime === 'bun' ? 'bun' : 'node';
  try {
    const stdout = execFileSync(bin, [DIST_CLI_PATH, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: err.status ?? 1,
      stdout: err.stdout ?? '',
      stderr: err.stderr ?? '',
    };
  }
}
