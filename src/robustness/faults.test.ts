import { describe, expect, it } from 'vitest';
import { developmentTasks, noActionTaskOperator, runTask } from '../tasks/development.js';
import { replayTaskAttempt } from '../tasks/evaluation.js';
import { aggregateRobustness, createFaultAwareReference } from './faults.js';

describe('paired transient business failures', () => {
  it.each(['reservation', 'cancellation', 'deposit'])(
    'recovers %s without a duplicate business effect',
    async (family) => {
      const task = developmentTasks.find((t) => t.family === family);
      if (!task) throw Error('missing task');
      const clean = await runTask(task, createFaultAwareReference(task), 1, 'none');
      const faulty = await runTask(task, createFaultAwareReference(task), 1, 'scripted');
      expect(clean.pass).toBe(true);
      expect(faulty.pass).toBe(true);
      expect(faulty.faultEvidence).toMatchObject({ exposed: true, recovered: true });
      expect(clean.initialStateDigest).toEqual(faulty.initialStateDigest);
      expect(await replayTaskAttempt(faulty)).toEqual({ verified: true });
      const report = await aggregateRobustness([task], 1, [clean], [faulty]);
      expect(report).toMatchObject({
        verified: true,
        metrics: {
          ROB02: { cleanPasses: 1, adversePasses: 1, pairedPassDelta: 0 },
          SYS04: { recovered: 1, exposed: 1 },
          ROB03: { unintendedEffects: 0 },
        },
      });
      expect((await aggregateRobustness([task], 1, [clean], [clean])).verified).toBe(false);
    },
  );
  it('keeps an idle entrant in the pair denominator without treating lack of exposure as recovery', async () => {
    const task = developmentTasks.find((t) => t.family === 'reservation');
    if (!task) throw Error('missing task');
    const clean = await runTask(task, noActionTaskOperator, 1, 'none');
    const adverse = await runTask(task, noActionTaskOperator, 1, 'scripted');
    expect((await aggregateRobustness([task], 1, [clean], [adverse])).metrics.SYS04).toMatchObject({
      exposed: 0,
      recovered: 0,
      planned: 1,
      value: null,
    });
  });
});
