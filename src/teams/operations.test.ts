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

it('activates distinct specialists together, serializes conflicting effects and unlocks dependent work only after completion', async () => {
  let arrivals = 0;
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const team: OperationsTeam = {
    id: 'parallel-coordinator',
    maxTeamTurns: 40,
    maxTurnsPerDay: 40,
    parallel: { maxRoles: 2, timeoutMs: 1000 },
    scopes: { a: ['vehicle.sell'], b: ['vehicle.sell'], c: ['fleet.list'] },
    actors: {
      coordinator: {
        id: 'coord',
        act(view) {
          const work = view.team.work;
          if (!work.some((w) => w.id === 'a'))
            return {
              tool: 'team.assign',
              args: { work_id: 'a', role: 'a', tool: 'vehicle.sell', deadline_day: 1 },
            };
          if (!work.some((w) => w.id === 'b'))
            return {
              tool: 'team.assign',
              args: { work_id: 'b', role: 'b', tool: 'vehicle.sell', deadline_day: 1 },
            };
          if (!work.some((w) => w.id === 'c'))
            return {
              tool: 'team.assign',
              args: {
                work_id: 'c',
                role: 'c',
                tool: 'fleet.list',
                deadline_day: 1,
                depends_on: 'a',
              },
            };
          if (work.find((w) => w.id === 'a')?.state === 'assigned')
            return { tool: 'team.activateBatch', args: { work_ids: ['b', 'a'] } };
          if (work.find((w) => w.id === 'c')?.state === 'assigned')
            return { tool: 'team.activate', args: { work_id: 'c' } };
          return null;
        },
      },
      a: {
        id: 'a',
        async act(view) {
          const w = view.team.work[0];
          if (!w) throw Error('missing a');
          if (w.state === 'assigned') return { tool: 'team.ack', args: { work_id: w.id } };
          if (w.succeeded) return { tool: 'team.complete', args: { work_id: w.id } };
          arrivals++;
          if (arrivals === 2) release();
          await barrier;
          return { tool: 'vehicle.sell', args: { vehicle_id: 'veh-01' } };
        },
      },
      b: {
        id: 'b',
        async act(view) {
          const w = view.team.work[0];
          if (!w) throw Error('missing b');
          if (w.state === 'assigned') return { tool: 'team.ack', args: { work_id: w.id } };
          if (w.result?.ok === false) return { tool: 'team.fail', args: { work_id: w.id } };
          arrivals++;
          if (arrivals === 2) release();
          await barrier;
          return { tool: 'vehicle.sell', args: { vehicle_id: 'veh-01' } };
        },
      },
      c: {
        id: 'c',
        act(view) {
          const w = view.team.work[0];
          if (!w) throw Error('missing c');
          expect(view.team.dependencyResult?.ok).toBe(true);
          if (w.state === 'assigned') return { tool: 'team.ack', args: { work_id: w.id } };
          if (w.succeeded) return { tool: 'team.complete', args: { work_id: w.id } };
          return { tool: 'fleet.list', args: {} };
        },
      },
    },
  };
  const result = await runOperationsTeam({
    seed: 42,
    config: { ...SPRINT, horizonDays: 2 },
    attempt: 1,
    team,
  });
  expect(arrivals).toBe(2);
  expect(result.metrics.SYS01).toMatchObject({ assigned: 3, completed: 2, failed: 1 });
  expect(result.business.events.filter((e) => e.kind === 'vehicle.sold')).toHaveLength(1);
  expect(result.business.report.actions).toBe(3);
  expect((await replayOperationsTeam(result)).verified).toBe(true);
});

it('retains abandoned parallel proposals at the hard budget and rejects premature dependency activation', async () => {
  let blockedBatch = false;
  const team: OperationsTeam = {
    id: 'batch-limit',
    maxTeamTurns: 30,
    maxTurnsPerDay: 30,
    parallel: { maxRoles: 2, timeoutMs: 1000 },
    scopes: { a: ['fleet.list'], b: ['fleet.list'], c: ['fleet.list'] },
    actors: {
      coordinator: {
        id: 'coord',
        act(view) {
          const work = view.team.work;
          for (const role of ['a', 'b', 'c'])
            if (!work.some((w) => w.id === role))
              return {
                tool: 'team.assign',
                args: {
                  work_id: role,
                  role,
                  tool: 'fleet.list',
                  deadline_day: 1,
                  ...(role === 'c' ? { depends_on: 'a' } : {}),
                },
              };
          if (!blockedBatch) {
            blockedBatch = true;
            return { tool: 'team.activateBatch', args: { work_ids: ['a', 'c'] } };
          }
          return { tool: 'team.activateBatch', args: { work_ids: ['b', 'a'] } };
        },
      },
      a: {
        id: 'a',
        act(view) {
          const id = view.team.activeWorkId;
          expect(id).toBe('a');
          return view.team.work[0]?.state === 'assigned'
            ? { tool: 'team.ack', args: { work_id: id } }
            : { tool: 'fleet.list', args: {} };
        },
      },
      b: {
        id: 'b',
        act(view) {
          const id = view.team.activeWorkId;
          expect(id).toBe('b');
          return view.team.work[0]?.state === 'assigned'
            ? { tool: 'team.ack', args: { work_id: id } }
            : { tool: 'fleet.list', args: {} };
        },
      },
      c: {
        id: 'c',
        act() {
          throw Error('unresolved dependency must not execute');
        },
      },
    },
  };
  const result = await runOperationsTeam({
    seed: 42,
    config: { ...SPRINT, horizonDays: 2 },
    attempt: 1,
    maxActions: 1,
    team,
  });
  expect(result.business.report.actions).toBe(1);
  expect(result.metrics.SYS02).toMatchObject({ rejected: 1, forwardedBusinessActions: 1 });
  expect(result.metrics.EFF02).toMatchObject({
    parallelRounds: 2,
    simultaneousRounds: 2,
    abandonedProposals: 1,
  });
  expect(
    result.trace.some((t) => t.role === 'b' && 'outcome' in t && t.outcome === 'abandoned'),
  ).toBe(true);
  expect((await replayOperationsTeam(result)).verified).toBe(true);
});

it('continues surviving assignments after a timed-out specialist and resumes day-spanning work', async () => {
  let aCalls = 0;
  let bCalls = 0;
  const team: OperationsTeam = {
    id: 'batch-timeout',
    maxTeamTurns: 30,
    maxTurnsPerDay: 20,
    parallel: { maxRoles: 2, timeoutMs: 20 },
    scopes: { a: ['fleet.list'], b: ['fleet.list'] },
    actors: {
      coordinator: {
        id: 'coord',
        act(view) {
          for (const role of ['a', 'b'])
            if (!view.team.work.some((w) => w.id === role))
              return {
                tool: 'team.assign',
                args: { work_id: role, role, tool: 'fleet.list', deadline_day: 2 },
              };
          if (view.team.work[0]?.state === 'assigned')
            return { tool: 'team.activateBatch', args: { work_ids: ['a', 'b'] } };
          expect(view.team.parallel?.disabledRoles).toEqual(['b']);
          return null;
        },
      },
      a: {
        id: 'a',
        act(view) {
          aCalls++;
          const item = view.team.work[0];
          if (!item) throw Error('missing a');
          if (item.state === 'assigned') return { tool: 'team.ack', args: { work_id: item.id } };
          if (view.day === 0) return null;
          if (item.succeeded) return { tool: 'team.complete', args: { work_id: item.id } };
          return { tool: 'fleet.list', args: {} };
        },
      },
      b: {
        id: 'b',
        act() {
          bCalls++;
          return new Promise<never>(() => {});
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
  expect(bCalls).toBe(1);
  expect(aCalls).toBe(4);
  expect(result.metrics.SYS01).toMatchObject({ assigned: 2, completed: 1, crossDay: 1, failed: 1 });
  expect(result.metrics.EFF02).toMatchObject({ disabledRoles: 1, simultaneousRounds: 1 });
  expect((await replayOperationsTeam(result)).verified).toBe(true);
});

it('restores coordinator work and pending parallel proposals without re-executing historical role turns', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runCheckpointedOperationsTeam, verifyCheckpointedOperationsTeam } = await import(
    './operations.js'
  );
  const root = mkdtempSync(join(tmpdir(), 'crb-coordinator-restart-'));
  function setup() {
    const seen: string[] = [];
    const restored: string[] = [];
    const specialist = (id: string) => ({
      id,
      configurationDigest: id.repeat(64),
      act(view: import('./operations.js').OperationsTeamView) {
        const item = view.team.work[0];
        if (!item) throw Error('missing work');
        seen.push(id);
        return item.state === 'assigned'
          ? { tool: 'team.ack', args: { work_id: id } }
          : item.succeeded
            ? { tool: 'team.complete', args: { work_id: id } }
            : { tool: 'fleet.list', args: {} };
      },
      restore(history: readonly import('../runner/checkpoint.js').CheckpointHistoryTurn[]) {
        restored.push(`${id}:${history.length}`);
      },
    });
    const team: OperationsTeam = {
      id: 'restorable-coordinator',
      maxTeamTurns: 30,
      maxTurnsPerDay: 20,
      parallel: { maxRoles: 2, timeoutMs: 1000 },
      scopes: { a: ['fleet.list'], b: ['fleet.list'] },
      actors: {
        coordinator: {
          id: 'coord',
          configurationDigest: 'c'.repeat(64),
          act(view) {
            seen.push('coord');
            const missing = ['a', 'b'].find((id) => !view.team.work.some((w) => w.id === id));
            if (missing)
              return {
                tool: 'team.assign',
                args: { work_id: missing, role: missing, tool: 'fleet.list', deadline_day: 1 },
              };
            if (view.team.work[0]?.state === 'assigned')
              return { tool: 'team.activateBatch', args: { work_ids: ['b', 'a'] } };
            return null;
          },
          restore(history) {
            restored.push(`coord:${history.length}`);
          },
        },
        a: specialist('a'),
        b: specialist('b'),
      },
    };
    return { team, seen, restored };
  }
  try {
    const options = { seed: 42, config: { ...SPRINT, horizonDays: 2 }, attempt: 1 };
    const first = setup();
    const firstPath = join(root, 'first.jsonl');
    expect(
      (
        await runCheckpointedOperationsTeam({
          ...options,
          team: first.team,
          journal: firstPath,
          pauseAfterTurns: 1,
        })
      ).paused,
    ).toBe(true);
    expect(first.seen).toEqual(['coord', 'coord', 'coord', 'a', 'b', 'a', 'b']);
    const second = setup();
    const secondPath = join(root, 'second.jsonl');
    const result = await runCheckpointedOperationsTeam({
      ...options,
      team: second.team,
      journal: secondPath,
      resumeFrom: firstPath,
    });
    if (result.paused) throw Error('unexpected pause');
    expect(second.restored.sort()).toEqual(['a:2', 'b:2', 'coord:3']);
    expect(second.seen.filter((id) => id === 'a' || id === 'b')).toEqual(['a', 'b']);
    const direct = await runOperationsTeam({ ...options, team: setup().team });
    expect(result.operations.trace).toEqual(direct.trace);
    expect(result.run.events).toEqual(direct.business.events);
    expect(result.operations.work).toEqual(direct.work);
    expect((await verifyCheckpointedOperationsTeam(result, secondPath)).verified).toBe(true);
    expect((await verifyCheckpointedOperationsTeam(result, firstPath)).verified).toBe(false);
    const terminalPath = join(root, 'terminal.jsonl');
    expect(
      (
        await runCheckpointedOperationsTeam({
          ...options,
          maxActions: 1,
          team: setup().team,
          journal: terminalPath,
          pauseAfterTurns: 1,
        })
      ).paused,
    ).toBe(true);
    const terminalResult = await runCheckpointedOperationsTeam({
      ...options,
      maxActions: 1,
      team: setup().team,
      resumeFrom: terminalPath,
      journal: join(root, 'terminal-resume.jsonl'),
    });
    if (terminalResult.paused) throw Error('unexpected terminal pause');
    expect(terminalResult.operations.metrics.EFF02).toMatchObject({
      businessActions: 1,
      abandonedProposals: 1,
    });
    expect(
      (await verifyCheckpointedOperationsTeam(terminalResult, join(root, 'terminal-resume.jsonl')))
        .verified,
    ).toBe(true);
    const broken = setup();
    const brokenPath = join(root, 'actor-error.jsonl');
    const failed = await runCheckpointedOperationsTeam({
      ...options,
      team: {
        ...broken.team,
        actors: {
          ...broken.team.actors,
          coordinator: {
            id: 'coord',
            configurationDigest: 'c'.repeat(64),
            act() {
              throw Error('coordinator stopped');
            },
            restore() {},
          },
        },
      },
      journal: brokenPath,
    });
    if (failed.paused) throw Error('unexpected failure pause');
    expect(failed.run.report.stoppedReason).toBe('entrant_error');
    expect(failed.operations.orchestrationFrames?.[0]?.decisions).toMatchObject([
      { role: 'coordinator', failure: 'entrant_error' },
    ]);
    expect((await verifyCheckpointedOperationsTeam(failed, brokenPath)).verified).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
