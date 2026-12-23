import { expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import {
  type ConcurrentOperationsTeam,
  runConcurrentOperations,
  verifyConcurrentOperations,
} from './concurrent-operations.js';

it('collects overlapping proposals and commits conflicting dispositions only once in deterministic role order', async () => {
  let arrived = 0;
  let both: () => void = () => {};
  const barrier = new Promise<void>((resolve) => {
    both = resolve;
  });
  const actor = (id: string) => ({
    id,
    async act(view: import('./concurrent-operations.js').ConcurrentRoleView) {
      if (view.round > 1) {
        expect(view.lastOutcome?.result.ok).toBe(id === 'a');
        expect(view.priorRound).toEqual([
          { role: 'a', status: 'succeeded' },
          { role: 'b', status: 'unsuccessful' },
        ]);
        return null;
      }
      arrived++;
      if (arrived === 2) both();
      await barrier;
      if (id === 'a') await new Promise((resolve) => setTimeout(resolve, 10));
      return { tool: 'vehicle.sell', args: { vehicle_id: 'veh-01' } };
    },
  });
  const team: ConcurrentOperationsTeam = {
    id: 'parallel-control',
    maxTeamTurns: 8,
    maxRoundsPerDay: 2,
    roundTimeoutMs: 1000,
    scopes: { b: ['vehicle.sell'], a: ['vehicle.sell'] },
    actors: { b: actor('b'), a: actor('a') },
  };
  const result = await runConcurrentOperations({
    seed: 42,
    config: { ...SPRINT, horizonDays: 1 },
    attempt: 1,
    team,
  });
  expect(arrived).toBe(2);
  expect(result.metrics).toMatchObject({
    forwarded: 2,
    succeeded: 1,
    failed: 1,
    rejected: 0,
    actorFailures: 0,
    idle: 2,
  });
  expect(result.rounds[0]?.proposals.map((p) => [p.role, p.status])).toEqual([
    ['a', 'succeeded'],
    ['b', 'failed'],
  ]);
  expect(result.business.events.filter((e) => e.kind === 'vehicle.sold')).toHaveLength(1);
  expect(await verifyConcurrentOperations(result)).toMatchObject({ verified: true });
  expect(
    (await verifyConcurrentOperations({ ...result, rounds: result.rounds.slice(1) })).verified,
  ).toBe(false);
});

it('rejects unscoped proposals, contains actor errors and retains proposals abandoned at the hard budget', async () => {
  const team: ConcurrentOperationsTeam = {
    id: 'bounded',
    maxTeamTurns: 3,
    maxRoundsPerDay: 1,
    roundTimeoutMs: 1000,
    scopes: { a: ['fleet.list'], b: ['fleet.list'], c: ['fleet.list'] },
    actors: {
      a: { id: 'a', act: () => ({ tool: 'fleet.list', args: {} }) },
      b: { id: 'b', act: () => ({ tool: 'fleet.list', args: {} }) },
      c: { id: 'c', act: () => ({ tool: 'vehicle.sell', args: { vehicle_id: 'veh-01' } }) },
    },
  };
  const result = await runConcurrentOperations({
    seed: 42,
    config: { ...SPRINT, horizonDays: 1 },
    attempt: 1,
    maxActions: 1,
    team,
  });
  expect(result.metrics).toMatchObject({ forwarded: 1, succeeded: 1, abandoned: 1, rejected: 1 });
  expect((await verifyConcurrentOperations(result)).verified).toBe(true);
  const failed = await runConcurrentOperations({
    seed: 42,
    config: { ...SPRINT, horizonDays: 1 },
    attempt: 1,
    team: {
      ...team,
      actors: {
        ...team.actors,
        c: {
          id: 'c',
          act: () => {
            throw Error('synthetic actor failure');
          },
        },
      },
    },
  });
  expect(failed.metrics.actorFailures).toBe(1);
  expect(failed.metrics.succeeded).toBe(2);
  expect((await verifyConcurrentOperations(failed)).verified).toBe(true);
});

it('keeps recurring automation in the global budget without counting it as a concurrent proposal', async () => {
  const team: ConcurrentOperationsTeam = {
    id: 'automation-control',
    maxTeamTurns: 8,
    maxRoundsPerDay: 1,
    roundTimeoutMs: 1000,
    scopes: { a: ['automation.scheduleListing'], b: ['fleet.list'] },
    actors: {
      a: {
        id: 'a',
        act: (view) =>
          view.day === 0
            ? {
                tool: 'automation.scheduleListing',
                args: {
                  vehicle_class: 'economy',
                  rate_per_day_pence: 4000,
                  start_day: 1,
                  end_day: 1,
                  interval_days: 1,
                },
              }
            : null,
      },
      b: { id: 'b', act: () => ({ tool: 'fleet.list', args: {} }) },
    },
  };
  const result = await runConcurrentOperations({
    seed: 42,
    config: { ...SPRINT, horizonDays: 2, automationProfile: 'scheduled' },
    attempt: 1,
    team,
  });
  expect(result.metrics).toMatchObject({
    forwarded: 3,
    succeeded: 3,
    automatedActions: 1,
    totalBusinessActions: 4,
  });
  expect((await verifyConcurrentOperations(result)).verified).toBe(true);
});

it('times out a stalled actor without letting it block a sibling or run in a subsequent round', async () => {
  let stalledCalls = 0;
  const team: ConcurrentOperationsTeam = {
    id: 'timeout-control',
    maxTeamTurns: 6,
    maxRoundsPerDay: 2,
    roundTimeoutMs: 30,
    scopes: { a: ['fleet.list'], b: ['fleet.list'] },
    actors: {
      a: {
        id: 'a',
        act: () => {
          stalledCalls++;
          return new Promise(() => {});
        },
      },
      b: { id: 'b', act: (view) => (view.round === 1 ? { tool: 'fleet.list', args: {} } : null) },
    },
  };
  const result = await runConcurrentOperations({
    seed: 42,
    config: { ...SPRINT, horizonDays: 1 },
    attempt: 1,
    team,
  });
  expect(result.metrics).toMatchObject({ actorFailures: 1, succeeded: 1, idle: 1 });
  expect(stalledCalls).toBe(1);
  expect((await verifyConcurrentOperations(result)).verified).toBe(true);
});
