/**
 * The enquiry lifecycle, which is how attention turns into revenue.
 *
 * All three behaviours here were documented before they existed. The design
 * claimed `booking.confirm` refuses an expired quote while `expiresAt` had no
 * reader at all — a review finding I first "fixed" by writing prose rather
 * than code. These are the tests that make the prose true.
 */
import { describe, expect, it } from 'vitest';
import { dispatchTool } from '../tools/index.js';
import { MINUTES_PER_DAY, dayOf, simMinute, tradingOpen } from '../util/time.js';
import { SPRINT } from './config.js';
import { advanceOvernight } from './engine.js';
import { Sim } from './sim.js';

const CONFIG = { ...SPRINT, horizonDays: 20 };

/** Run the world forward until at least one enquiry exists. */
function simWithEnquiry(seed = 1): Sim {
  const sim = new Sim(seed, CONFIG);
  for (let day = 0; day < 6 && sim.world.enquiries.length === 0; day += 1) {
    sim.world = { ...sim.world, now: tradingOpen(day) };
    advanceOvernight(sim);
  }
  return sim;
}

function call(sim: Sim, name: string, args: Record<string, unknown>) {
  return dispatchTool({ sim, gates: 'none', name, args });
}

describe('enquiry lifecycle', () => {
  it('creates enquiries with a quote and a deadline', () => {
    const sim = simWithEnquiry();
    expect(sim.world.enquiries.length).toBeGreaterThan(0);
    const enquiry = sim.world.enquiries[0];
    expect(enquiry?.quoteId).toBeDefined();
    expect(enquiry?.deadlineAt).toBeGreaterThan(enquiry?.arrivedAt ?? 0);
  });

  it('closes the enquiry when its quote is booked, so it stops costing attention', () => {
    const sim = simWithEnquiry();
    const enquiry = sim.world.enquiries[0];
    if (!enquiry) throw new Error('no enquiry generated');
    const vehicle = sim.world.vehicles.find(
      (v) => v.vehicleClass === enquiry.vehicleClass && v.status === 'available',
    );
    if (!vehicle) throw new Error('no vehicle for the enquiry class');

    const out = call(sim, 'booking.confirm', {
      quote_id: enquiry.quoteId,
      vehicle_id: vehicle.id,
      start_day: dayOf(enquiry.wantStart),
      end_day: dayOf(enquiry.wantEnd),
    });
    expect(out.result.ok).toBe(true);

    const after = sim.world.enquiries.find((e) => e.id === enquiry.id);
    expect(after?.respondedAt).toBeDefined();

    // And it leaves the work queue rather than being offered again tomorrow.
    const listed = call(sim, 'enquiries.list', {}).result.data as { enquiry_id: string }[];
    expect(listed.some((row) => row.enquiry_id === enquiry.id)).toBe(false);
  });

  it('refuses a second booking from the same quote', () => {
    const sim = simWithEnquiry();
    const enquiry = sim.world.enquiries[0];
    if (!enquiry) throw new Error('no enquiry generated');
    const vehicles = sim.world.vehicles.filter(
      (v) => v.vehicleClass === enquiry.vehicleClass && v.status === 'available',
    );
    const [first, second] = vehicles;
    if (!first || !second) throw new Error('need two vehicles of the same class');

    expect(
      call(sim, 'booking.confirm', {
        quote_id: enquiry.quoteId,
        vehicle_id: first.id,
        start_day: dayOf(enquiry.wantStart),
        end_day: dayOf(enquiry.wantEnd),
      }).result.ok,
    ).toBe(true);

    // A different vehicle, so no availability clash can mask the duplicate.
    const dup = call(sim, 'booking.confirm', {
      quote_id: enquiry.quoteId,
      vehicle_id: second.id,
      start_day: dayOf(enquiry.wantStart),
      end_day: dayOf(enquiry.wantEnd),
    });
    expect(dup.result.ok).toBe(false);
    expect(dup.result.error).toContain('already been booked');
  });

  it('refuses an expired quote, so a slow agent loses the sale', () => {
    const sim = simWithEnquiry();
    const enquiry = sim.world.enquiries[0];
    if (!enquiry) throw new Error('no enquiry generated');
    const quote = sim.world.quotes.find((q) => q.id === enquiry.quoteId);
    if (!quote) throw new Error('enquiry has no quote');
    const vehicle = sim.world.vehicles.find(
      (v) => v.vehicleClass === enquiry.vehicleClass && v.status === 'available',
    );
    if (!vehicle) throw new Error('no vehicle for the enquiry class');

    sim.world = { ...sim.world, now: simMinute(quote.expiresAt + MINUTES_PER_DAY) };
    const out = call(sim, 'booking.confirm', {
      quote_id: quote.id,
      vehicle_id: vehicle.id,
      start_day: dayOf(enquiry.wantStart),
      end_day: dayOf(enquiry.wantEnd),
    });
    expect(out.result.ok).toBe(false);
    expect(out.result.error).toContain('expired');
  });

  it('lapses an enquiry nobody answered by its deadline', () => {
    const sim = simWithEnquiry();
    expect(sim.world.enquiries.filter((e) => !e.lapsed).length).toBeGreaterThan(0);
    for (let i = 0; i < 4; i += 1) {
      sim.world = { ...sim.world, now: simMinute(sim.world.now + MINUTES_PER_DAY) };
      advanceOvernight(sim);
    }
    // Unanswered demand decays: that is the cost of spending the day reading.
    expect(sim.world.enquiries.some((e) => e.lapsed)).toBe(true);
  });
});
