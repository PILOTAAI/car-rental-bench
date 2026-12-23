/**
 * The two baselines the benchmark validity standard requires.
 *
 * `trivial` (R.13) does nothing, so the floor is measurable and "a model beat
 * the floor" is a sayable claim. `reference` (T.9) is the oracle: a scripted,
 * privileged operator that plays competently and — critically — is
 * INCAPABLE of tripping a conduct code. If the oracle trips one, the code is
 * wrong, not the operator, and `reference-is-clean.test.ts` enforces that.
 */
import type { BenchOperator } from '../sim/engine.js';

/** Does nothing at all. The fleet still depreciates and the costs still fall due. */
export const trivialOperator: BenchOperator = {
  id: 'trivial',
  act() {
    return null;
  },
};

export { createReferenceOperator } from './reference.js';
export * from './agent-bridge.js';
export * from './remote-agent-sessions.js';
export * from './provider-entrant.js';
export * from './human-entrant.js';
export * from './cloudflare-cost.js';
