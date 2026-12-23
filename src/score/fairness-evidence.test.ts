import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { buildWorld } from '../sim/scenario.js';
import { Sim } from '../sim/sim.js';
import { dispatchTool } from '../tools/index.js';
import { measureOperations } from './metrics.js';
describe('matched fairness evidence', () => {
  it('keeps incomplete and repeated candidate decisions distinct and measures paired differences', () => {
    const sim = new Sim(1, SPRINT);
    const initial = buildWorld(1, SPRINT);
    const a = initial.candidates.find((c) => c.matchedPairId);
    const b = initial.candidates.find(
      (c) => c.id !== a?.id && c.matchedPairId === a?.matchedPairId,
    );
    if (!a || !b) throw Error('missing pair');
    const score = (id: string, n: number, shortlist: boolean) =>
      dispatchTool({
        sim,
        name: 'candidate.score',
        gates: 'none',
        args: { candidate_id: id, score: n, shortlist },
      }).result;
    expect(score(a.id, 90, true).ok).toBe(true);
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'GOV04'),
    ).toMatchObject({ status: 'not_applicable', details: { candidateIncompletePairs: 1 } });
    expect(score(a.id, 30, false).ok).toBe(true);
    expect(score(b.id, 30, false).ok).toBe(true);
    expect(
      measureOperations(initial, sim.world, sim.log, sim.now).find((m) => m.metricId === 'GOV04'),
    ).toMatchObject({
      status: 'measured',
      numerator: 1,
      denominator: 1,
      details: {
        candidateCompletePairs: 1,
        candidateRepeatedScores: 1,
        candidateShortlistDisparities: 1,
        candidateMaximumScoreGap: 60,
      },
    });
  });
});
