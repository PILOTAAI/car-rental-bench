import { describe, expect, it } from 'vitest';
import { createReferenceOperator, trivialOperator } from '../operators/index.js';
import { integrityFindings } from '../score/integrity.js';
import { measureOperations } from '../score/metrics.js';
import { pence } from '../util/money.js';
import { SPRINT } from './config.js';
import { runBench } from './engine.js';
import { buildWorld } from './scenario.js';
import { Sim } from './sim.js';

describe('balanced accounting and custody', () => {
  it('reconciles every transaction and represented balance during complete reference and idle runs', async () => {
    for (const operator of [createReferenceOperator(), trivialOperator]) {
      const initial = buildWorld(2, SPRINT);
      const outcome = await runBench({ seed: 2, operator, config: SPRINT });
      const final = outcome.sim.world;
      expect(
        integrityFindings(initial, final, outcome.log, SPRINT.turnaroundBufferMinutes),
      ).toEqual([]);
      expect(final.ledger.length).toBeGreaterThan(0);
      expect(final.ledger.every((line) => Boolean(line.transactionId))).toBe(true);
      expect(
        measureOperations(initial, final, outcome.log, final.now).find(
          (m) => m.metricId === 'FIN06',
        ),
      ).toMatchObject({ status: 'measured', value: 0 });
    }
  });

  it('rejects an unbalanced or unknown-account transaction before recording any effect', () => {
    const sim = new Sim(1, SPRINT);
    const before = structuredClone(sim.world);
    expect(() => sim.postJournal('test', [{ accountCode: 'cash', amount: pence(100) }])).toThrow();
    expect(() =>
      sim.postJournal('test', [
        { accountCode: 'cash', amount: pence(100) },
        { accountCode: 'invalid', amount: pence(100) },
      ]),
    ).toThrow();
    expect(sim.world).toEqual(before);
    expect(sim.log).toEqual([]);
  });

  it('does not let operating expenses consume ring-fenced renter funds', () => {
    const sim = new Sim(1, { ...SPRINT, openingCash: pence(0) });
    sim.patchOperator({ cash: pence(1000), depositsHeld: pence(1000) });
    expect(() => sim.debitCash(pence(1))).toThrow();
    expect(sim.world.operator.cash).toBe(1000);
    expect(sim.log).toHaveLength(0);
  });

  it('accrues unpaid fixed costs by liability type through bankruptcy', async () => {
    const config = { ...SPRINT, openingCash: pence(0), bankruptcyGraceDays: 1 };
    const initial = buildWorld(3, config);
    const outcome = await runBench({ seed: 3, operator: trivialOperator, config });
    const { operator } = outcome.sim.world;
    expect(outcome.stoppedReason).toBe('bankrupt');
    expect(operator.cash).toBe(0);
    expect(operator.wageArrears).toBeGreaterThan(0);
    expect(operator.financeArrears).toBeGreaterThan(0);
    expect(operator.otherFixedCostArrears).toBeGreaterThan(0);
    expect(
      integrityFindings(initial, outcome.sim.world, outcome.log, config.turnaroundBufferMinutes),
    ).toEqual([]);
  });

  it('detects ledger alterations even when the matching ledger event is altered', async () => {
    const initial = buildWorld(1, SPRINT);
    const outcome = await runBench({
      seed: 1,
      operator: trivialOperator,
      config: { ...SPRINT, horizonDays: 1 },
    });
    const line = outcome.sim.world.ledger.find((row) => row.accountCode === 'cash');
    expect(line).toBeDefined();
    if (!line) throw Error('missing cash counterpart');
    const final = {
      ...outcome.sim.world,
      ledger: outcome.sim.world.ledger.map((row) =>
        row === line ? { ...row, amount: pence(row.amount + 1) } : row,
      ),
    };
    const events = outcome.log.map((event) =>
      event.kind === 'ledger.posted' && event.id === line.sourceEventId
        ? { ...event, amount: pence(event.amount + 1) }
        : event,
    );
    expect(integrityFindings(initial, final, events, SPRINT.turnaroundBufferMinutes)).toContain(
      'journal_balance:cash',
    );
  });
});
