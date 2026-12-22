import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { BenchSidecar } from '../mcp/server.js';
import { createReferenceOperator } from '../operators/index.js';
import { SPRINT } from '../sim/config.js';
import { makeBundle, qualifyPopulation, replayBundle } from './bundle.js';

const config = { ...SPRINT, horizonDays: 7 };
describe('trusted benchmark runner', () => {
  it('replays the complete authoritative action trace and detects changed results', async () => {
    const bundle = await makeBundle({
      seed: 42,
      config,
      operator: createReferenceOperator(),
      attempt: 1,
    });
    expect((await replayBundle(bundle)).verified).toBe(true);
    const tampered = {
      ...bundle,
      report: { ...bundle.report, actions: bundle.report.actions + 1 },
    };
    expect((await replayBundle(tampered)).verified).toBe(false);
  });
  it('refuses duplicate, incomplete or mismatched evaluation cells', async () => {
    const bundle = await makeBundle({
      seed: 42,
      config,
      operator: createReferenceOperator(),
      attempt: 1,
    });
    const expected = [bundle.cell];
    expect((await qualifyPopulation(expected, [bundle])).qualified).toBe(true);
    expect((await qualifyPopulation(expected, [])).qualified).toBe(false);
    expect((await qualifyPopulation(expected, [bundle, bundle])).qualified).toBe(false);
    expect((await qualifyPopulation([{ ...bundle.cell, seed: 99 }], [bundle])).qualified).toBe(
      false,
    );
  });
  it('does not publish active evaluator reports through stdio', () => {
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'src/mcp/server.ts', '--serve'], {
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'bench/report' })}\n`,
      encoding: 'utf8',
    });
    expect(child.status).toBe(0);
    const response = JSON.parse(child.stdout);
    expect(response.error).toBeDefined();
    expect(response.result).toBeUndefined();
  });
  it('rejects invalid schemas and unexpected caller fields', () => {
    const sidecar = new BenchSidecar({ seed: 1, config, gates: 'none' });
    expect(sidecar.call('fleet.list', { unexpected: true }).isError).toBe(true);
    expect(
      sidecar.call('pricing.setRate', { vehicle_class: 'economy', rate_per_day_pence: '500' })
        .isError,
    ).toBe(true);
    expect(sidecar.call('day.advance', { untrusted: 1 }).isError).toBe(true);
  });
});
