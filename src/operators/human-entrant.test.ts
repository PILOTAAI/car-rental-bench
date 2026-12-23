import { expect, it } from 'vitest';
import { developmentTasks, referenceTaskOperator, runTask } from '../tasks/development.js';
import { HumanTaskEntrant, verifyHumanTaskObservation } from './human-entrant.js';
it('binds interface workload to each authoritative task decision and detects altered timing', async () => {
  const task = developmentTasks.find((t) => t.family === 'price');
  if (!task) throw Error('fixture');
  const scripted = referenceTaskOperator(task);
  const adapter = new HumanTaskEntrant('test-ref-01', async (view) => scripted.act(view));
  const record = await runTask(task, adapter, 1);
  const observation = adapter.observation(record.digest);
  expect(record.pass).toBe(true);
  expect((await verifyHumanTaskObservation(record, observation)).verified).toBe(true);
  expect(
    (
      await verifyHumanTaskObservation(record, {
        ...observation,
        interactionMs: observation.interactionMs + 1,
      })
    ).verified,
  ).toBe(false);
});
