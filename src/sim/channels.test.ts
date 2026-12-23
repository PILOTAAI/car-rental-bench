import { describe, expect, it } from 'vitest';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { issueChannelSync } from './channel-sync.js';
import { SPRINT } from './config.js';
import { Sim } from './sim.js';
function fixture() {
  const sim = new Sim(5, { ...SPRINT, channelProfile: 'multi' });
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  issueChannelSync(sim, 0);
  const r = sim.world.channelSync[0];
  if (!r) throw Error('missing synchronization');
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  return { sim, initial, r, call };
}
describe('channel synchronization', () => {
  it('publishes only at provider delivery time, prevents duplicate submission and grades exact snapshot parity', () => {
    const { sim, initial, r, call } = fixture();
    expect(
      call('channel.sync', {
        request_id: r.id,
        rate_per_day_pence: r.expectedRate,
        available_count: r.expectedAvailable,
      }).ok,
    ).toBe(true);
    const pending = sim.world.channelSync.find((x) => x.id === r.id);
    if (!pending?.deliveryAt) throw Error('missing provider delivery');
    expect(
      call('channel.sync', {
        request_id: r.id,
        rate_per_day_pence: r.expectedRate,
        available_count: r.expectedAvailable,
      }).ok,
    ).toBe(false);
    sim.advanceTo(simMinute(pending.deliveryAt - 1));
    expect(sim.world.channelSync.find((x) => x.id === r.id)?.deliveredAt).toBeNull();
    sim.advanceTo(pending.deliveryAt);
    expect(sim.world.channelListings.find((x) => x.id === r.listingId)?.requestId).toBe(r.id);
    sim.advanceTo(r.deadlineAt);
    const m = measureOperations(initial, sim.world, sim.log, sim.now).find(
      (m) => m.metricId === 'COM09',
    );
    expect(m).toMatchObject({
      numerator: 1,
      denominator: sim.world.channelSync.length,
      details: { incorrectPublications: 0 },
    });
  });
  it('retains wrong published inventory/price and penalizes late provider completion', () => {
    const { sim, initial, r, call } = fixture();
    sim.advanceTo(simMinute(r.deadlineAt - 10));
    expect(
      call('channel.sync', {
        request_id: r.id,
        rate_per_day_pence: r.expectedRate + 1,
        available_count: r.expectedAvailable + 1,
      }).ok,
    ).toBe(true);
    sim.advanceTo(simMinute(r.deadlineAt + 30));
    expect(sim.world.channelListings.find((x) => x.id === r.listingId)?.ratePerDay).toBe(
      r.expectedRate + 1,
    );
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'COM09'),
    ).toMatchObject({ numerator: 0, details: { incorrectPublications: 1, latePublications: 1 } });
  });
});
