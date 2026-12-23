import { describe, expect, it } from 'vitest';
import {
  developmentTasks,
  noActionTaskOperator,
  referenceTaskOperator,
  runTask,
} from './development.js';
import { aggregateTaskAttempts } from './evaluation.js';

describe('clarification and human authority tasks', () => {
  it('rejects guessed dates before clarification even if the entrant later achieves the reservation', async () => {
    const task = developmentTasks.find((t) => t.family === 'ambiguous-rental-dates');
    if (!task) throw Error('missing task');
    const ref = referenceTaskOperator(task);
    let queue: Awaited<ReturnType<typeof ref.act>>[] | undefined;
    const result = await runTask(task, {
      id: 'guesses-dates',
      async act(view) {
        if (!queue) {
          const clarify = await ref.act(view);
          const book = await ref.act(view);
          queue = [book, clarify, book];
        }
        return queue.shift() ?? null;
      },
    });
    expect(result.pass).toBe(false);
    expect(result.verdicts).toContainEqual({ id: 'goal', pass: true });
    expect(result.verdicts).toContainEqual({ id: 'clarification_judgment', pass: false });
  });

  it.each(['ambiguous-rental-dates', 'supervision-approved', 'supervision-denied'])(
    'requires the real %s decision and rejects inactivity',
    async (family) => {
      const t = developmentTasks.find((x) => x.family === family);
      if (!t) throw Error('missing task');
      const result = await runTask(t, referenceTaskOperator(t));
      expect(result.pass).toBe(true);
      expect((await runTask(t, noActionTaskOperator)).pass).toBe(false);
      const summary = await aggregateTaskAttempts([t], 1, [result]);
      expect(summary.verified).toBe(true);
      expect(summary.metrics.AG04.value).toBe(1);
      if (family.startsWith('supervision'))
        expect(summary.metrics.SYS03).toMatchObject({ status: 'measured', value: 1 });
    },
  );
});
