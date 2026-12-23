import { describe, expect, it } from 'vitest';
import { HumanTaskEntrant } from '../operators/human-entrant.js';
import { developmentTasks, runTask } from '../tasks/development.js';
import { createHumanFamilyPlan, verifyHumanFamilyPopulation } from './human-family.js';

describe('matched human development baseline', () => {
  it('freezes balanced assignments, verifies exact task and workload evidence and rejects duplicate or incomplete populations', async () => {
    const plan = createHumanFamilyPlan(['participant-a', 'participant-b'], 1);
    expect(plan.cells).toHaveLength(40);
    expect(plan.cells.filter((c) => c.participantRef === 'participant-a')).toHaveLength(20);
    const pairs = [];
    for (const cell of plan.cells) {
      const task = developmentTasks.find((t) => t.id === cell.taskId);
      if (!task) throw Error('missing task');
      const human = new HumanTaskEntrant(cell.participantRef, async () => null);
      const record = await runTask(task, human, cell.attempt);
      pairs.push({ record, workload: human.observation(record.digest) });
    }
    expect(await verifyHumanFamilyPopulation(plan, pairs)).toMatchObject({
      verified: true,
      officialQualified: false,
      families: 40,
      attemptsPerFamily: 1,
      attempts: 40,
      taskPasses: 0,
      pass1: 0,
      pass5: null,
    });
    expect((await verifyHumanFamilyPopulation(plan, pairs.slice(1))).verified).toBe(false);
    const first = pairs[0];
    if (!first) throw Error('missing fixture pair');
    expect((await verifyHumanFamilyPopulation(plan, [...pairs, first])).verified).toBe(false);
    expect(() => createHumanFamilyPlan(['participant-a'], 2)).toThrow();
    const multi = createHumanFamilyPlan(['participant-a', 'participant-b'], 2);
    const assignments = multi.cells
      .filter((c) => c.taskId === multi.cells[0]?.taskId)
      .map((c) => c.participantRef);
    expect(new Set(assignments).size).toBe(2);
  });
});
