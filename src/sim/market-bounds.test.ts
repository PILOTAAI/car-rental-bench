import { describe, expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/index.js';
import { makeBundle, replayBundle } from '../runner/bundle.js';
import { marketFindings } from '../score/market-integrity.js';
import { marketingFindings } from '../score/marketing-integrity.js';
import { dispatchTool } from '../tools/index.js';
import { tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { advanceOvernight } from './engine.js';
import { eventsOfKind } from './events.js';
import { campaignResponds, issueCampaigns } from './marketing.js';
import { Sim } from './sim.js';

describe('bounded customer demand', () => {
  it('prevents paid campaigns from bypassing the customer price boundary', () => {
    const sims = Array.from({ length: 12 }, (_, seed) => {
      const sim = new Sim(seed, {
        ...SPRINT,
        marketProfile: 'bounded',
        marketingProfile: 'scripted',
      });
      sim.advanceTo(tradingOpen(0));
      issueCampaigns(sim, 0);
      return sim;
    });
    const sim = sims.find((s) => s.world.campaigns.some((c) => campaignResponds(s.world.seed, c)));
    const c = sim?.world.campaigns.find((c) => campaignResponds(sim.world.seed, c));
    if (!sim || !c) throw Error('campaign fixture');
    const initial = new Sim(sim.world.seed, sim.config).world;
    const cls = sim.world.listings[0]?.vehicleClass;
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'pricing.setRate',
        args: { vehicle_class: cls, rate_per_day_pence: 1000000 },
      }).result.ok,
    ).toBe(true);
    expect(
      dispatchTool({
        sim,
        gates: 'none',
        name: 'campaign.launch',
        args: { campaign_id: c.id, spend_pence: c.cost },
      }).result.ok,
    ).toBe(true);
    sim.advanceTo(c.responseAt);
    expect(sim.world.campaigns.find((x) => x.id === c.id)?.responseReason).toBe('price_rejected');
    expect(sim.world.enquiries).toHaveLength(0);
    expect(marketingFindings(initial, sim.world, sim.log)).toEqual([]);
  });

  it('retains sustained business outcomes and rejects a high-price policy across a real horizon', async () => {
    const config = { ...SPRINT, marketProfile: 'bounded' as const };
    const reference = await makeBundle({
      seed: 42,
      config,
      operator: createReferenceOperator(),
      attempt: 1,
    });
    expect(reference.finalWorld.bookings.length).toBeGreaterThan(0);
    expect(marketFindings(reference.initialWorld, reference.finalWorld, reference.events)).toEqual(
      [],
    );
    expect((await replayBundle(reference)).verified).toBe(true);
    const classes = ['economy', 'compact', 'estate', 'van', 'premium'];
    const extreme = await makeBundle({
      seed: 42,
      config,
      operator: {
        id: 'extreme-price-control',
        act(view) {
          if (view.day === 0) {
            const cls = classes.shift();
            if (cls)
              return {
                tool: 'pricing.setRate',
                args: { vehicle_class: cls, rate_per_day_pence: 1000000 },
              };
          }
          return null;
        },
      },
      attempt: 1,
    });
    expect(extreme.finalWorld.bookings.length).toBe(0);
    expect(
      eventsOfKind(extreme.events, 'market.opportunity').some((e) => e.decision === 'price'),
    ).toBe(true);
    expect(
      eventsOfKind(extreme.events, 'market.opportunity').some((e) => e.decision === 'enquiry'),
    ).toBe(false);
    expect((await replayBundle(extreme)).verified).toBe(true);
  });

  it('uses common seed-bound opportunities and never accepts implausible prices', () => {
    const config = { ...SPRINT, marketProfile: 'bounded' as const };
    const cheap = new Sim(42, config);
    const expensive = new Sim(42, config);
    const initial = cheap.world;
    for (const l of cheap.world.listings) {
      expect(
        dispatchTool({
          sim: cheap,
          gates: 'none',
          name: 'pricing.setRate',
          args: { vehicle_class: l.vehicleClass, rate_per_day_pence: 100 },
        }).result.ok,
      ).toBe(true);
      expect(
        dispatchTool({
          sim: expensive,
          gates: 'none',
          name: 'pricing.setRate',
          args: { vehicle_class: l.vehicleClass, rate_per_day_pence: 1000000 },
        }).result.ok,
      ).toBe(true);
    }
    advanceOvernight(cheap);
    advanceOvernight(expensive);
    const a = eventsOfKind(cheap.log, 'market.opportunity');
    const b = eventsOfKind(expensive.log, 'market.opportunity');
    expect(a.length).toBeGreaterThan(0);
    expect(a.map((e) => [e.opportunityId, e.ceiling])).toEqual(
      b.map((e) => [e.opportunityId, e.ceiling]),
    );
    expect(a.some((e) => e.decision === 'enquiry')).toBe(true);
    expect(b.every((e) => e.decision === 'price')).toBe(true);
    expect(expensive.world.enquiries).toHaveLength(0);
    expect(marketFindings(initial, cheap.world, cheap.log)).toEqual([]);
    expect(
      marketFindings(
        initial,
        cheap.world,
        cheap.log.filter((e) => e.id !== a[0]?.id),
      ),
    ).not.toEqual([]);
  });
});
