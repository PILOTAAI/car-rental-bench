/**
 * Every subpath this package advertises must resolve to a module that loads.
 *
 * `package.json` shipped with `"./sim": "./src/sim/index.ts"` and
 * `"./entrant": "./src/entrant/spec.ts"` when neither file existed. Nothing
 * caught it: no test imports by subpath, typecheck reads the source tree
 * directly, and the workspace resolves relative paths rather than the manifest.
 * A consumer of the published package would have got ERR_MODULE_NOT_FOUND.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(packageRoot, 'package.json'), 'utf8')) as {
  exports: Record<string, string>;
  scripts: Record<string, string>;
};

describe('package entry points', () => {
  const entries = Object.entries(manifest.exports);

  it('advertises the subpaths the README and design documents point at', () => {
    expect(entries.length).toBeGreaterThan(0);
    expect(Object.keys(manifest.exports).sort()).toEqual([
      '.',
      './economy',
      './operators',
      './score',
      './sim',
      './tools',
    ]);
  });

  it.each(entries)('%s resolves to a module that loads', async (subpath, target) => {
    const file = resolve(packageRoot, target);
    // Imported, not merely stat-ed: a file that exists but throws on load is
    // just as broken for a consumer, and `existsSync` would call it fine.
    const loaded = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    expect(Object.keys(loaded).length, `${subpath} exports nothing`).toBeGreaterThan(0);
  });

  it('points every bench script at a file that exists', () => {
    const scripts = Object.entries(manifest.scripts).filter(([name]) => name.startsWith('bench:'));
    expect(scripts.length).toBeGreaterThan(0);
    for (const [name, command] of scripts) {
      const match = command.match(/tsx\s+(\S+)/);
      expect(match?.[1], `${name} does not invoke tsx on a file`).toBeDefined();
      // Checked on disk, never imported: every CLI calls `main()` at module
      // scope, so importing `bench:baseline` here would rewrite the committed
      // run reports that other tests read as fixtures.
      expect(existsSync(resolve(packageRoot, match?.[1] ?? '')), `${name} is missing`).toBe(true);
    }
  });
});
