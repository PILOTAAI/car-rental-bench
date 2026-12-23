/** Dependency isolation: the benchmark and tests must install independently. */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcRoot = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(srcRoot, '..');

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      found.push(...sourceFiles(full));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Comments and strings are stripped first. A `//` that mentions the package —
 * and several do, because the parity argument is explained in prose next to
 * the code — is not an import, and a guard that cannot tell the difference
 * fails on its own documentation.
 */
function runtimeDbImports(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (m) =>
      m.includes('@pylota/db') ? m : "''",
    );
  const hits: string[] = [];
  // Static value import, re-export, dynamic import, and require. `import type`
  // is erased before the code runs, so it is not a runtime dependency.
  const patterns = [
    /import\s+(?!type\b)[^;]*?from\s*['"]@pylota\/db[^'"]*['"]/g,
    /export\s+(?!type\b)[^;]*?from\s*['"]@pylota\/db[^'"]*['"]/g,
    /import\s*\(\s*['"]@pylota\/db[^'"]*['"]\s*\)/g,
    /require\s*\(\s*['"]@pylota\/db[^'"]*['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) hits.push(match[0].replace(/\s+/g, ' ').trim());
  }
  return hits;
}

describe('no database at runtime', () => {
  const files = sourceFiles(srcRoot);

  it('scans a plausible number of source files', () => {
    // A check that passes on an empty set reads exactly like one that passes
    // on a clean set. If a rename empties this glob, fail here, not silently.
    expect(files.length).toBeGreaterThanOrEqual(20);
    expect(files.some((f) => f.endsWith('economy/index.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('.test.ts'))).toBe(false);
  });

  it('detects the thing it is looking for', () => {
    // The canary. Every form below must be caught, or a clean report means
    // nothing. Run before the real assertion so a broken matcher cannot pass.
    expect(runtimeDbImports("import { getDb } from '@pylota/db';")).toHaveLength(1);
    expect(runtimeDbImports("import x from '@pylota/db/client';")).toHaveLength(1);
    expect(runtimeDbImports("export { schema } from '@pylota/db';")).toHaveLength(1);
    expect(runtimeDbImports("const db = await import('@pylota/db');")).toHaveLength(1);
    expect(runtimeDbImports("const db = require('@pylota/db');")).toHaveLength(1);
    // And must not fire on prose about the package, which the source is full of.
    expect(runtimeDbImports('// re-derives arithmetic owned by @pylota/db')).toHaveLength(0);
    expect(runtimeDbImports('/* parity against @pylota/db */')).toHaveLength(0);
    // `import type` is erased by the compiler, so it is not a runtime edge.
    expect(runtimeDbImports("import type { Foo } from '@pylota/db';")).toHaveLength(0);
  });

  it('imports @pylota/db from no runtime module', () => {
    const offenders = files
      .map((file) => ({
        file: relative(packageRoot, file),
        hits: runtimeDbImports(readFileSync(file, 'utf8')),
      }))
      .filter((entry) => entry.hits.length > 0);
    expect(offenders).toEqual([]);
  });

  it('has no private workspace dependencies', () => {
    const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    for (const [dependency, version] of Object.entries({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    })) {
      expect(dependency.startsWith('@pylota/')).toBe(false);
      expect(version.startsWith('workspace:')).toBe(false);
    }
  });
});
