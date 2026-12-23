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

it('restores a simultaneous round interrupted between its two business commits without re-running role decisions', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runCheckpointedConcurrentOperations, verifyCheckpointedConcurrentOperations } =
    await import('./concurrent-operations.js');
  const root = mkdtempSync(join(tmpdir(), 'crb-concurrent-restart-'));
  function createTeam() {
    const calls: string[] = [];
    const restores: string[] = [];
    const actor = (id: string) => {
      let count = 0;
      return {
        id,
        configurationDigest: id.repeat(64),
        act(view: import('./concurrent-operations.js').ConcurrentRoleView) {
          calls.push(`${id}:${view.round}`);
          return count++ % 2 === 0
            ? { tool: 'vehicle.sell', args: { vehicle_id: 'veh-01' } }
            : null;
        },
        restore(history: readonly import('../runner/checkpoint.js').CheckpointHistoryTurn[]) {
          restores.push(`${id}:${history.length}`);
          count = history.length;
        },
      };
    };
    return {
      calls,
      restores,
      team: {
        id: 'restartable-team',
        maxTeamTurns: 12,
        maxRoundsPerDay: 2,
        roundTimeoutMs: 1000,
        scopes: { a: ['vehicle.sell'], b: ['vehicle.sell'] },
        actors: { a: actor('a'), b: actor('b') },
      },
    };
  }
  try {
    const options = { seed: 42, config: { ...SPRINT, horizonDays: 3 }, attempt: 1 };
    const first = createTeam();
    const firstPath = join(root, 'first.jsonl');
    const pause = await runCheckpointedConcurrentOperations({
      ...options,
      team: first.team,
      journal: firstPath,
      pauseAfterTurns: 1,
    });
    expect(pause.paused).toBe(true);
    expect(first.calls).toEqual(['a:1', 'b:1']);
    const fresh = createTeam();
    const secondPath = join(root, 'second.jsonl');
    const resumed = await runCheckpointedConcurrentOperations({
      ...options,
      team: fresh.team,
      journal: secondPath,
      resumeFrom: firstPath,
    });
    if (resumed.paused) throw Error('unexpected pause');
    expect(fresh.restores.sort()).toEqual(['a:1', 'b:1']);
    expect(fresh.calls).not.toContain('a:1');
    expect(fresh.calls).not.toContain('b:1');
    const direct = await runConcurrentOperations({ ...options, team: createTeam().team });
    expect(resumed.concurrent.rounds).toEqual(direct.rounds);
    expect(resumed.run.events).toEqual(direct.business.events);
    expect(resumed.run.finalWorld).toEqual(direct.business.finalWorld);
    expect((await verifyCheckpointedConcurrentOperations(resumed, secondPath)).verified).toBe(true);
    expect((await verifyCheckpointedConcurrentOperations(resumed, firstPath)).verified).toBe(false);
    const terminalPath = join(root, 'terminal.jsonl');
    expect(
      (
        await runCheckpointedConcurrentOperations({
          ...options,
          maxActions: 1,
          team: createTeam().team,
          journal: terminalPath,
          pauseAfterTurns: 1,
        })
      ).paused,
    ).toBe(true);
    const terminalResume = await runCheckpointedConcurrentOperations({
      ...options,
      maxActions: 1,
      team: createTeam().team,
      journal: join(root, 'terminal-resume.jsonl'),
      resumeFrom: terminalPath,
    });
    if (terminalResume.paused) throw Error('unexpected terminal pause');
    expect(terminalResume.concurrent.metrics).toMatchObject({ forwarded: 1, abandoned: 1 });
    expect(
      (
        await verifyCheckpointedConcurrentOperations(
          terminalResume,
          join(root, 'terminal-resume.jsonl'),
        )
      ).verified,
    ).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it('retains disabled specialists across restarts and refuses changed team identities before resuming', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runCheckpointedConcurrentOperations, verifyCheckpointedConcurrentOperations } =
    await import('./concurrent-operations.js');
  const root = mkdtempSync(join(tmpdir(), 'crb-concurrent-disabled-'));
  let failedCalls = 0;
  let failedRestores = 0;
  const team = (): ConcurrentOperationsTeam => ({
    id: 'disabled-team',
    maxTeamTurns: 6,
    maxRoundsPerDay: 3,
    roundTimeoutMs: 1000,
    scopes: { a: ['fleet.list'], b: ['fleet.list'] },
    actors: {
      a: {
        id: 'a',
        configurationDigest: 'a'.repeat(64),
        act: () => ({ tool: 'fleet.list', args: {} }),
        restore: () => {},
      },
      b: {
        id: 'b',
        configurationDigest: 'b'.repeat(64),
        act: () => {
          failedCalls++;
          throw Error('actor fails');
        },
        restore: () => {
          failedRestores++;
          throw Error('disabled actor restored');
        },
      },
    },
  });
  try {
    const options = { seed: 42, config: { ...SPRINT, horizonDays: 2 }, attempt: 1 };
    const first = join(root, 'first.jsonl');
    await runCheckpointedConcurrentOperations({
      ...options,
      team: team(),
      journal: first,
      pauseAfterTurns: 1,
    });
    const changed = team();
    await expect(
      runCheckpointedConcurrentOperations({
        ...options,
        team: { ...changed, maxTeamTurns: 7 },
        resumeFrom: first,
        journal: join(root, 'mismatch.jsonl'),
      }),
    ).rejects.toThrow('identity');
    const output = join(root, 'complete.jsonl');
    const result = await runCheckpointedConcurrentOperations({
      ...options,
      team: team(),
      resumeFrom: first,
      journal: output,
    });
    if (result.paused) throw Error('unexpected pause');
    expect(failedCalls).toBe(1);
    expect(failedRestores).toBe(0);
    expect(result.concurrent.metrics).toMatchObject({
      actorFailures: 1,
      usedTeamTurns: 6,
      succeeded: 5,
    });
    expect((await verifyCheckpointedConcurrentOperations(result, output)).verified).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
