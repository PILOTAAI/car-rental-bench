import { expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/reference.js';
import { makeBundle } from '../runner/bundle.js';
import { SPRINT } from '../sim/config.js';
import { replayOperationsTeam } from './operations.js';
import { runSeasonalReferenceTeam } from './seasonal-reference.js';

it('delegates the full reference business trajectory, including failed work, without changing the economic result', async () => {
  const config = { ...SPRINT, horizonDays: 7 };
  const team = await runSeasonalReferenceTeam({
    seed: 42,
    config,
    attempt: 1,
  });
  const direct = await makeBundle({
    seed: 42,
    config,
    attempt: 1,
    operator: createReferenceOperator(),
  });
  expect(team.business.cell.entrantKind).toBe('scripted');
  expect(team.business.finalWorld).toEqual(direct.finalWorld);
  expect(team.business.events).toEqual(direct.events);
  expect(team.metrics.SYS01.completed).toBeGreaterThan(0);
  expect(team.roles.length).toBeGreaterThan(2);
  expect((await replayOperationsTeam(team)).verified).toBe(true);
}, 60_000);
