/**
 * The simulator's public surface, behind `car-rental-bench/sim`.
 *
 * `package.json` advertised this subpath before the file existed, so importing
 * it threw `ERR_MODULE_NOT_FOUND`. `package-exports.test.ts` now resolves every
 * declared entry point, so a subpath cannot be advertised without a target.
 */
export * from './config.js';
export * from './engine.js';
export * from './events.js';
export * from './sim.js';
export * from './types.js';
export { buildWorld } from './scenario.js';
