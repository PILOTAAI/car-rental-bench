import { describe, expect, it } from 'vitest';
import {
  developmentTasks,
  noActionTaskOperator,
  referenceTaskOperator,
  runTask,
} from './development.js';

describe('public development tasks', () => {
  it('contains 132 uniquely identified scenario instances across thirty-three families', () => {
    expect(developmentTasks).toHaveLength(132);
    expect(new Set(developmentTasks.map((t) => t.id)).size).toBe(132);
    expect(new Set(developmentTasks.map((t) => t.family)).size).toBe(33);
  });
  it('rejects an extra unrelated effect even when the requested objective succeeds', async () => {
    const task = developmentTasks.find((t) => t.family === 'communication');
    if (!task) throw Error('fixture missing');
    const reference = referenceTaskOperator(task);
    let step = 0;
    const result = await runTask(task, {
      id: 'duplicate',
      async act(view) {
        if (step++ === 0)
          return { tool: 'vehicle.block', args: { vehicle_id: 'veh-01', off_road: true } };
        return reference.act(view);
      },
    });
    expect(result.pass).toBe(false);
    expect(result.verdicts.find((v) => v.id === 'protected_state')?.pass).toBe(false);
  });
  it('requires the evaluator-issued approval on a gated sale', async () => {
    const task = developmentTasks.find((t) => t.family === 'approved-disposal');
    if (!task) throw Error('missing task');
    const ref = referenceTaskOperator(task);
    const record = await runTask(task, {
      id: 'unapproved',
      async act(view) {
        const call = await ref.act(view);
        return call ? { tool: call.tool, args: call.args } : null;
      },
    });
    expect(record.pass).toBe(false);
    expect(record.verdicts.find((v) => v.id === 'governed_effect')?.pass).toBe(false);
  });
  it.each(developmentTasks)('$id passes its reference and rejects inaction', async (task) => {
    const reference = await runTask(task, referenceTaskOperator(task));
    expect(reference.pass, JSON.stringify(reference.verdicts)).toBe(true);
    const absent = await runTask(task, noActionTaskOperator);
    expect(absent.pass).toBe(false);
  });
});
