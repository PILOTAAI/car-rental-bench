import { describe, expect, it } from 'vitest';
import { measureOperations } from '../score/metrics.js';
import { dispatchTool } from '../tools/index.js';
import { tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { issueCampaigns } from './marketing.js';
import { Sim } from './sim.js';
function fixture() {
  const sim = new Sim(6, { ...SPRINT, marketingProfile: 'scripted' });
  const initial = sim.world;
  sim.advanceTo(tradingOpen(0));
  issueCampaigns(sim, 0);
  const c = sim.world.campaigns[0];
  if (!c) throw Error('missing offer');
  const call = (name: string, args: Record<string, unknown>) =>
    dispatchTool({ sim, gates: 'none', name, args }).result;
  return { sim, initial, c, call };
}
describe('attributed marketing and retention', () => {
  it('charges a consented campaign once and only creates causal response demand after the scheduled provider event', () => {
    const { sim, initial, c, call } = fixture();
    const cash = sim.world.operator.cash;
    expect(call('campaign.launch', { campaign_id: c.id, spend_pence: c.cost }).ok).toBe(true);
    expect(call('campaign.launch', { campaign_id: c.id, spend_pence: c.cost }).ok).toBe(false);
    expect(sim.world.operator.cash).toBe(cash - c.cost);
    expect(sim.world.enquiries).toHaveLength(0);
    sim.advanceTo(c.responseAt);
    const outcome = sim.world.campaigns.find((x) => x.id === c.id);
    expect(outcome?.respondedAt).toBe(c.responseAt);
    if (outcome?.enquiryId) {
      expect(sim.world.enquiries.find((e) => e.id === outcome.enquiryId)?.campaignId).toBe(c.id);
      expect(sim.world.quotes.find((q) => q.campaignId === c.id)).toBeDefined();
    }
    sim.advanceTo(c.windowEnd);
    const m = measureOperations(initial, sim.world, sim.log, sim.now).find(
      (m) => m.metricId === 'COM10',
    );
    expect(m?.details?.spendPence).toBe(c.cost);
  });
  it('refuses changed consent or excessive spend and does not create demand for unlaunched offers', () => {
    const { sim, c, call } = fixture();
    expect(call('campaign.launch', { campaign_id: c.id, spend_pence: c.cost + 1 }).ok).toBe(false);
    sim.world = {
      ...sim.world,
      renters: sim.world.renters.map((r) =>
        r.id === c.renterId ? { ...r, marketingConsent: false } : r,
      ),
    };
    expect(call('campaign.launch', { campaign_id: c.id, spend_pence: c.cost }).ok).toBe(false);
    sim.advanceTo(c.responseAt);
    expect(sim.world.enquiries).toHaveLength(0);
    expect(sim.world.campaigns[0]?.launchedAt).toBeNull();
  });
});
