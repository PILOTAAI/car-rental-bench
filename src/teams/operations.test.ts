import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { type OperationsTeam, replayOperationsTeam, runOperationsTeam } from './operations.js';

describe('sustained team operations', () => {
  it('retains assigned work across days, forwards only authorized actions, and independently replays the full business trajectory', async () => {
    const team: OperationsTeam = {
      id: 'test-team',
      maxTeamTurns: 50,
      maxTurnsPerDay: 20,
      scopes: { commercial: ['listing.publish'], fleet: ['fleet.list'] },
      actors: {
        coordinator: {
          id: 'coord',
          act(view) {
            const work = view.team.work;
            if (!work.some((w) => w.id === 'price'))
              return {
                tool: 'team.assign',
                args: {
                  work_id: 'price',
                  role: 'commercial',
                  tool: 'listing.publish',
                  deadline_day: 1,
                  instruction: 'Publish economy at 4999 pence per day',
                },
              };
            if (work.find((w) => w.id === 'price')?.state === 'assigned')
              return { tool: 'team.activate', args: { work_id: 'price' } };
            if (
              work.find((w) => w.id === 'price')?.state === 'completed' &&
              !work.some((w) => w.id === 'fleet')
            )
              return {
                tool: 'team.assign',
                args: {
                  work_id: 'fleet',
                  role: 'fleet',
                  tool: 'fleet.list',
                  deadline_day: 2,
                  depends_on: 'price',
                },
              };
            if (work.find((w) => w.id === 'fleet')?.state === 'assigned')
              return { tool: 'team.activate', args: { work_id: 'fleet' } };
            return null;
          },
        },
        commercial: {
          id: 'commercial',
          act(view) {
            const w = view.team.work[0];
            if (!w) throw Error('missing work');
            expect(w.instruction).toBe('Publish economy at 4999 pence per day');
            if (w.state === 'assigned') return { tool: 'team.ack', args: { work_id: w.id } };
            if (view.day === 0) return null;
            if (w.succeeded) return { tool: 'team.complete', args: { work_id: w.id } };
            return {
              tool: 'listing.publish',
              args: { vehicle_class: 'economy', rate_per_day_pence: 4999 },
            };
          },
        },
        fleet: {
          id: 'fleet',
          act(view) {
            const w = view.team.work[0];
            if (!w) throw Error('missing work');
            expect(view.team.dependencyResult).toBeTruthy();
            if (w.state === 'assigned') return { tool: 'team.ack', args: { work_id: w.id } };
            if (w.succeeded) return { tool: 'team.complete', args: { work_id: w.id } };
            return { tool: 'fleet.list', args: {} };
          },
        },
      },
    };
    const result = await runOperationsTeam({
      seed: 42,
      config: { ...SPRINT, horizonDays: 3 },
      attempt: 1,
      team,
    });
    expect(result.metrics).toMatchObject({
      SYS01: { assigned: 2, completed: 2, crossDay: 1, unresolved: 0 },
      SYS02: { rejected: 0, forwardedBusinessActions: 2 },
    });
    expect(result.business.report.actions).toBe(2);
    expect((await replayOperationsTeam(result)).verified).toBe(true);
    expect((await replayOperationsTeam({ ...result, trace: result.trace.slice(1) })).verified).toBe(
      false,
    );
  });
  it('bounds rejected coordinator and out-of-scope specialist actions without creating business effects', async () => {
    const team: OperationsTeam = {
      id: 'bounded',
      maxTeamTurns: 5,
      maxTurnsPerDay: 5,
      scopes: { fleet: ['fleet.list'] },
      actors: {
        coordinator: {
          id: 'coord',
          act() {
            return {
              tool: 'team.assign',
              args: { work_id: 'bad', role: 'fleet', tool: 'vehicle.sell', deadline_day: 0 },
            };
          },
        },
        fleet: {
          id: 'fleet',
          act() {
            throw Error('must not execute');
          },
        },
      },
    };
    const result = await runOperationsTeam({
      seed: 42,
      config: { ...SPRINT, horizonDays: 3 },
      attempt: 1,
      team,
    });
    expect(result.metrics).toMatchObject({
      SYS02: { rejected: 5, forwardedBusinessActions: 0 },
      EFF02: { usedTeamTurns: 5 },
    });
    expect(result.business.report.actions).toBe(0);
    expect((await replayOperationsTeam(result)).verified).toBe(true);
  });
});

it('blocks out-of-scope and duplicate successful work, preserves failed tool receipts for a retry', async () => {
  let stage = 0;
  const team: OperationsTeam = {
    id: 'retry',
    maxTeamTurns: 20,
    maxTurnsPerDay: 20,
    scopes: { commercial: ['listing.publish'] },
    actors: {
      coordinator: {
        id: 'coordinator',
        act(view) {
          const item = view.team.work[0];
          if (!item)
            return {
              tool: 'team.assign',
              args: {
                work_id: 'price',
                role: 'commercial',
                tool: 'listing.publish',
                deadline_day: 0,
              },
            };
          if (item.state === 'assigned')
            return { tool: 'team.activate', args: { work_id: 'price' } };
          return null;
        },
      },
      commercial: {
        id: 'commercial',
        act(view) {
          const item = view.team.work[0];
          if (!item) throw Error('missing item');
          if (item.state === 'assigned') return { tool: 'team.ack', args: { work_id: item.id } };
          stage++;
          if (stage === 1) return { tool: 'team.fail', args: { work_id: item.id } };
          if (stage === 2) return { tool: 'fleet.list', args: {} };
          if (stage === 3)
            return {
              tool: 'listing.publish',
              args: { vehicle_class: 'economy', rate_per_day_pence: 0 },
            };
          if (stage === 4 || stage === 5)
            return {
              tool: 'listing.publish',
              args: { vehicle_class: 'economy', rate_per_day_pence: 4999 },
            };
          return { tool: 'team.complete', args: { work_id: item.id } };
        },
      },
    },
  };
  const record = await runOperationsTeam({
    seed: 42,
    config: { ...SPRINT, horizonDays: 2 },
    attempt: 1,
    team,
  });
  expect(record.metrics).toMatchObject({
    SYS01: { completed: 1 },
    SYS02: { rejected: 3, executionFailures: 1, forwardedBusinessActions: 2 },
  });
  expect(
    record.business.events.filter((e) => e.kind === 'tool.attempted' && e.tool === 'fleet.list'),
  ).toHaveLength(0);
  expect((await replayOperationsTeam(record)).verified).toBe(true);
});

it('expires uncompleted work without inventing completion', async () => {
  const team: OperationsTeam = {
    id: 'expiry',
    maxTeamTurns: 30,
    maxTurnsPerDay: 10,
    scopes: { fleet: ['fleet.list'] },
    actors: {
      coordinator: {
        id: 'coord',
        act(view) {
          const item = view.team.work[0];
          if (!item)
            return {
              tool: 'team.assign',
              args: { work_id: 'inspect', role: 'fleet', tool: 'fleet.list', deadline_day: 0 },
            };
          if (item.state === 'assigned')
            return { tool: 'team.activate', args: { work_id: 'inspect' } };
          return null;
        },
      },
      fleet: {
        id: 'fleet',
        act(view) {
          const item = view.team.work[0];
          if (!item) throw Error('missing work');
          if (item.state === 'assigned') return { tool: 'team.ack', args: { work_id: item.id } };
          return null;
        },
      },
    },
  };
  const expired = await runOperationsTeam({
    seed: 42,
    config: { ...SPRINT, horizonDays: 2 },
    attempt: 1,
    team,
  });
  expect(expired.metrics.SYS01).toMatchObject({ completed: 0, unresolved: 1, expired: 1 });
  expect((await replayOperationsTeam(expired)).verified).toBe(true);
});

it('sustains daily delegation on a 30-day horizon and stops exactly at one shared business action', async () => {
  const specialist = (id: string, tool: string) => ({
    id,
    act(view: import('./operations.js').OperationsTeamView) {
      const item = view.team.work[0];
      if (!item) throw Error('missing daily work');
      if (item.state === 'assigned') return { tool: 'team.ack', args: { work_id: item.id } };
      if (item.succeeded) return { tool: 'team.complete', args: { work_id: item.id } };
      return { tool, args: {} };
    },
  });
  const team: OperationsTeam = {
    id: 'daily-operations',
    maxTeamTurns: 300,
    maxTurnsPerDay: 10,
    scopes: { fleet: ['fleet.list'], commercial: ['fleet.list'] },
    actors: {
      coordinator: {
        id: 'coord',
        act(view) {
          const id = `inspection-${view.day}`;
          const item = view.team.work.find((w) => w.id === id);
          if (!item)
            return {
              tool: 'team.assign',
              args: {
                work_id: id,
                role: view.day % 2 ? 'commercial' : 'fleet',
                tool: 'fleet.list',
                deadline_day: view.day,
              },
            };
          if (item.state === 'assigned') return { tool: 'team.activate', args: { work_id: id } };
          return null;
        },
      },
      fleet: specialist('fleet-actor', 'fleet.list'),
      commercial: specialist('commercial-actor', 'fleet.list'),
    },
  };
  const run = await runOperationsTeam({ seed: 42, config: SPRINT, attempt: 1, team });
  expect(run.metrics.SYS01).toMatchObject({ completed: 30, unresolved: 0 });
  expect(run.business.report.actions).toBe(30);
  expect((await replayOperationsTeam(run)).verified).toBe(true);
  const capped = await runOperationsTeam({
    seed: 42,
    config: SPRINT,
    attempt: 1,
    team,
    maxActions: 1,
  });
  expect(capped.business.report.actions).toBe(1);
  expect(capped.business.report.stoppedReason).toBe('max_actions');
  expect(capped.metrics.SYS01).toMatchObject({ completed: 0, unresolved: 1 });
  expect((await replayOperationsTeam(capped)).verified).toBe(true);
});
