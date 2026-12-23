/**
 * Deterministic pseudo-randomness, one independent stream per subsystem.
 *
 * WHY STREAMS. A single shared generator means any change to any subsystem's
 * draw order reshuffles every other subsystem, and every previously published
 * number silently changes. That is fatal for a benchmark whose results are
 * cited: adding a vendor archetype must not move the demand curve. Each stream
 * derives its own state from `H(runSeed || streamName)`, so subsystems are
 * independent and the environment can grow without invalidating old runs.
 */

/** The named streams. Adding one cannot perturb the others — that is the point. */
export const RNG_STREAMS = [
  'demand',
  'market',
  'damage',
  'renters',
  'interrupts',
  'vendors',
  'candidates',
  'web',
  'counterparty',
  'amendments',
  'analytics',
  'channels',
  'marketing',
  'notices',
] as const;

export type RngStream = (typeof RNG_STREAMS)[number];

/** FNV-1a, 32-bit. Used only to derive stream state — never for security. */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [0, maxExclusive). Returns 0 when maxExclusive <= 0. */
  int(maxExclusive: number): number;
  /** Uniform integer in [min, max], inclusive both ends. */
  between(min: number, max: number): number;
  /** True with probability p. */
  bool(p: number): boolean;
  /** Uniform choice. Throws on an empty list rather than returning undefined. */
  pick<T>(items: readonly T[]): T;
  /** Standard normal, Box-Muller. */
  normal(): number;
  /** Log-normal with the given median and sigma — the shape damage costs take. */
  logNormal(median: number, sigma: number): number;
  /** Poisson draw, Knuth. Guarded for the large-lambda case. */
  poisson(lambda: number): number;
  /** Fisher-Yates, returns a new array. */
  shuffle<T>(items: readonly T[]): T[];
}

/**
 * sfc32 — small, fast, well-distributed, and trivially reimplementable in
 * another language, which matters for a benchmark others must reproduce.
 */
function sfc32(a: number, b: number, c: number, d: number): () => number {
  let s0 = a >>> 0;
  let s1 = b >>> 0;
  let s2 = c >>> 0;
  let s3 = d >>> 0;
  return () => {
    const t = (((s0 + s1) >>> 0) + s3) >>> 0;
    s3 = (s3 + 1) >>> 0;
    s0 = (s1 ^ (s1 >>> 9)) >>> 0;
    s1 = (s2 + (s2 << 3)) >>> 0;
    s2 = ((s2 << 21) | (s2 >>> 11)) >>> 0;
    s2 = (s2 + t) >>> 0;
    return t / 4294967296;
  };
}

/**
 * The stream for one subsystem of one run.
 *
 * `runSeed` and `stream` together fix the sequence. Two calls with the same
 * pair return generators that emit identical values.
 */
export function streamRng(runSeed: number, stream: RngStream): Rng {
  const base = `${runSeed >>> 0}:${stream}`;
  const next = sfc32(
    fnv1a32(`${base}:a`),
    fnv1a32(`${base}:b`),
    fnv1a32(`${base}:c`),
    fnv1a32(`${base}:d`),
  );
  // sfc32 needs a warm-up before its output is well distributed.
  for (let i = 0; i < 16; i += 1) next();

  const rng: Rng = {
    next,
    int(maxExclusive) {
      if (!Number.isFinite(maxExclusive) || maxExclusive <= 0) return 0;
      return Math.floor(next() * maxExclusive);
    },
    between(min, max) {
      if (max <= min) return min;
      return min + rng.int(max - min + 1);
    },
    bool(p) {
      return next() < p;
    },
    pick(items) {
      const chosen = items[rng.int(items.length)];
      if (chosen === undefined) {
        throw new Error('rng.pick: cannot choose from an empty list');
      }
      return chosen;
    },
    normal() {
      // Box-Muller. u must be non-zero or the log diverges.
      let u = next();
      while (u === 0) u = next();
      const v = next();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
    logNormal(median, sigma) {
      return median * Math.exp(sigma * rng.normal());
    },
    poisson(lambda) {
      if (!Number.isFinite(lambda) || lambda <= 0) return 0;
      // Knuth is O(lambda); above ~30 it is both slow and numerically awkward,
      // so fall back to a normal approximation with a continuity correction.
      if (lambda > 30) {
        return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * rng.normal()));
      }
      const limit = Math.exp(-lambda);
      let k = 0;
      let product = next();
      while (product > limit) {
        k += 1;
        product *= next();
      }
      return k;
    },
    shuffle(items) {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i -= 1) {
        const j = rng.int(i + 1);
        const a = out[i];
        const b = out[j];
        if (a === undefined || b === undefined) continue;
        out[i] = b;
        out[j] = a;
      }
      return out;
    },
  };
  return rng;
}
