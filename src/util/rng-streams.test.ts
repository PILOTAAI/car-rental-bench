/**
 * Which named streams are actually drawn from.
 *
 * `RNG_STREAMS` declares eight. Design §4.1 said inbound events "arrive on a
 * seeded interrupt schedule drawn from the `interrupts` PRNG stream" — nothing
 * has ever drawn from `interrupts`. Enquiries come off `demand`, in an
 * overnight batch. The stream list is the kind of thing a reader trusts
 * because it looks mechanical, so the gap between the list and the draws is
 * pinned here rather than described anywhere.
 *
 * Wiring a reserved stream is a real change to the environment: it shifts no
 * other subsystem's draw order, which is the whole point of streams, but it
 * does mean new behaviour and new baselines. Failing here is the reminder.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RNG_STREAMS, type RngStream } from './rng.js';

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Streams something draws from today. Update WITH the code, not to go green. */
const DRAWN: readonly RngStream[] = [
  'amendments',
  'analytics',
  'channels',
  'marketing',
  'candidates',
  'counterparty',
  'damage',
  'demand',
  'market',
  'renters',
  'vendors',
];

/** Declared, and deliberately not drawn yet. Each needs a subsystem built. */
const RESERVED: readonly RngStream[] = ['interrupts', 'web'];

function files(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) found.push(...files(full));
    else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) found.push(full);
  }
  return found;
}

/** Both forms: `sim.rng('x')` through the memoising map, and `streamRng(seed, 'x')`. */
function streamsDrawnIn(source: string): string[] {
  const found: string[] = [];
  for (const pattern of [
    /\brng\(\s*'([a-z]+)'\s*\)/g,
    /\bstreamRng\(\s*[^,]+,\s*'([a-z]+)'\s*,?\s*\)/g,
  ]) {
    for (const match of source.matchAll(pattern)) if (match[1]) found.push(match[1]);
  }
  return found;
}

describe('named RNG streams', () => {
  it('detects both ways a stream is requested', () => {
    // The canary. An empty result from the scan below must mean "nothing draws
    // it", never "the matcher stopped working".
    expect(streamsDrawnIn("const r = sim.rng('demand');")).toEqual(['demand']);
    expect(streamsDrawnIn("const r = streamRng(seed, 'renters');")).toEqual(['renters']);
    expect(streamsDrawnIn("const r = streamRng(seed, 'marketing', );")).toEqual(['marketing']);
    expect(streamsDrawnIn("// we could use sim.rng('web') here one day")).toEqual(['web']);
  });

  const drawn = new Set(files(srcRoot).flatMap((f) => streamsDrawnIn(readFileSync(f, 'utf8'))));

  it('draws only from streams that are declared', () => {
    expect([...drawn].filter((s) => !RNG_STREAMS.includes(s as RngStream))).toEqual([]);
  });

  it('draws from exactly the streams recorded as drawn', () => {
    expect([...drawn].sort()).toEqual([...DRAWN].sort());
  });

  it('accounts for every declared stream as drawn or reserved', () => {
    expect([...DRAWN, ...RESERVED].sort()).toEqual([...RNG_STREAMS].sort());
    for (const stream of RESERVED) expect(drawn.has(stream)).toBe(false);
  });
});
