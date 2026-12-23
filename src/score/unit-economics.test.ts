import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { advanceOvernight } from '../sim/engine.js';
import type { LedgerPostedEvent } from '../sim/events.js';
import { buildWorld } from '../sim/scenario.js';
import { Sim } from '../sim/sim.js';
import { pence } from '../util/money.js';
import { simMinute, tradingOpen } from '../util/time.js';
import { fixedCostFindings, unitEconomics } from './unit-economics.js';
const initial = buildWorld(1, SPRINT);
const v = initial.vehicles[0];
if (!v) throw Error('missing fixture');
const entry = (
  code: string,
  amount: number,
  origin: string,
  vehicleId?: string,
): LedgerPostedEvent => ({
  id: `ev-${code}-${origin}`,
  kind: 'ledger.posted',
  at: simMinute(10),
  accountCode: code,
  amount: pence(amount),
  originKind: origin,
  transactionId: 'fixture',
  ...(vehicleId ? { vehicleId } : {}),
});

describe('rental unit economics', () => {
  it('rejects omitted fleet finance lines even if the total fixed charge remains unchanged', () => {
    const sim = new Sim(1, SPRINT);
    const opening = sim.world;
    sim.advanceTo(tradingOpen(0));
    advanceOvernight(sim);
    expect(fixedCostFindings(opening, sim.log)).toEqual([]);
    const charge = sim.log.find((e) => e.kind === 'costs.charged');
    if (
      !charge ||
      charge.kind !== 'costs.charged' ||
      !charge.vehicleFinance ||
      charge.otherCost === undefined
    )
      throw Error('missing allocation');
    const omitted = charge.vehicleFinance[0];
    if (!omitted) throw Error('missing vehicle');
    const altered = sim.log.map((e) =>
      e.id === charge.id
        ? {
            ...charge,
            vehicleFinance: charge.vehicleFinance?.slice(1) ?? [],
            otherCost: pence((charge.otherCost ?? 0) + omitted.amount),
          }
        : e,
    );
    expect(fixedCostFindings(opening, altered)).toContain(`fixed_cost_attribution:${charge.id}`);
  });

  it('separates direct class costs, shared overhead, depreciation and exact whole-fleet contribution', () => {
    const journal = [
      entry('hire_income', 12000, 'hire.earned', v.id),
      entry('operating_expense', 3000, 'vendor.serviceCompleted', v.id),
      entry('operating_expense', 1001, 'payroll.accrued'),
      entry('fleet_valuation_loss', 500, 'fleet.valuation', v.id),
    ];
    const actual = unitEconomics(initial, journal, {
      economy: { activeMinutes: 2880, hireMinutes: 1440 },
      compact: { activeMinutes: 1440, hireMinutes: 0 },
    });
    expect(actual.issues).toEqual([]);
    expect(actual.contributionPence).toBe(9000);
    expect(actual.totalFleetCostPence).toBe(4501);
    expect(actual.realizedRentalDays).toBe(1);
    expect(actual.classes.find((c) => c.vehicleClass === 'economy')).toMatchObject({
      hireRevenuePence: 12000,
      directCostPence: 3000,
      depreciationPence: 500,
      contributionPence: 9000,
      allocatedSharedCostPence: 667,
    });
    expect(actual.classes.reduce((sum, c) => sum + c.allocatedSharedCostPence, 0)).toBe(1001);
  });
  it('rejects attributed income without actual vehicle identity and handles zero hire exposure', () => {
    const r = unitEconomics(initial, [entry('hire_income', 100, 'hire.earned', 'missing')], {
      economy: { activeMinutes: 1440, hireMinutes: 0 },
    });
    expect(r.issues).toContain('unit_economics_missing_vehicle:ev-hire_income-hire.earned');
    expect(r.realizedRentalDays).toBe(0);
    expect(r.classes[0]?.contributionPerHireDayPence).toBeNull();
  });
});
