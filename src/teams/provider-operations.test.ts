import { expect, it } from 'vitest';
import type { ProviderManifest } from '../operators/provider-entrant.js';
import { SPRINT } from '../sim/config.js';
import {
  type ProviderOperationsManifest,
  runProviderOperationsTeam,
  verifyProviderOperationsTeam,
} from './provider-operations.js';

const actor = (id: string): ProviderManifest => ({
  id,
  provider: 'openai',
  model: 'synthetic-pinned',
  timeoutMs: 1000,
  maxRequests: 5,
  maxOutputTokens: 100,
  maxObservedTokens: 1000,
  contextTurns: 0,
  rateSource: 'https://example.com/synthetic',
  rateEffectiveDate: '2026-12-23',
  rates: {
    inputMicroUsdPerMillion: 2000000,
    cachedInputMicroUsdPerMillion: 2000000,
    cacheCreationMicroUsdPerMillion: 2000000,
    outputMicroUsdPerMillion: 5000000,
  },
  maxEstimatedMicroUsd: 10000,
});
it('meters multiple model roles under a predeclared budget, including unused roles, and rejects incomplete evidence', async () => {
  const team: ProviderOperationsManifest = {
    id: 'model-team',
    maxTeamTurns: 20,
    maxTurnsPerDay: 20,
    scopes: { fleet: ['fleet.list'], unused: ['listing.publish'] },
    actors: { coordinator: actor('coordinator'), fleet: actor('fleet'), unused: actor('unused') },
    budget: { requests: 15, observedTokens: 3000, estimatedMicroUsd: 30000 },
  };
  let call = 0;
  let duplicateAcrossRoles = false;
  let coordinatorFirstId = '';
  let seenFleet = false;
  const transport: typeof fetch = async (_url, init) => {
    const payload = JSON.parse(String(init?.body));
    const view = JSON.parse(payload.messages[1].content).currentView;
    if (view.team.role === 'coordinator')
      expect(payload.messages[0].content).not.toContain('fleet.list');
    else expect(payload.messages[0].content).not.toContain('listing.publish');
    const work = view.team.work[0];
    const action =
      view.team.role === 'coordinator'
        ? !work
          ? {
              tool: 'team.assign',
              args: { work_id: 'inspect', role: 'fleet', tool: 'fleet.list', deadline_day: 0 },
            }
          : work.state === 'assigned'
            ? { tool: 'team.activate', args: { work_id: 'inspect' } }
            : null
        : work.state === 'assigned'
          ? { tool: 'team.ack', args: { work_id: 'inspect' } }
          : work.succeeded
            ? { tool: 'team.complete', args: { work_id: 'inspect' } }
            : { tool: 'fleet.list', args: {} };
    call++;
    let id = `synthetic-${call}`;
    if (view.team.role === 'coordinator' && !coordinatorFirstId) coordinatorFirstId = id;
    if (view.team.role === 'fleet' && duplicateAcrossRoles && !seenFleet) {
      id = coordinatorFirstId;
      seenFleet = true;
    }
    return new Response(
      JSON.stringify({
        id,
        model: 'synthetic-pinned',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }),
    );
  };
  await expect(
    runProviderOperationsTeam(
      {
        seed: 42,
        config: { ...SPRINT, horizonDays: 1 },
        attempt: 1,
        team: { ...team, budget: { ...team.budget, requests: 14 } },
      },
      () => 'test-key',
      transport,
    ),
  ).rejects.toThrow('budget');
  expect(call).toBe(0);
  const result = await runProviderOperationsTeam(
    { seed: 42, config: { ...SPRINT, horizonDays: 1 }, attempt: 1, team },
    () => 'test-key',
    transport,
  );
  expect(result.run.metrics.SYS01.completed).toBe(1);
  const checked = await verifyProviderOperationsTeam(result);
  expect(checked).toMatchObject({
    verified: true,
    meteringVerified: true,
    requests: 6,
    estimatedMicroUsd: 180,
    costPerCompletedWorkMicroUsd: 180,
  });
  expect(
    (
      await verifyProviderOperationsTeam({
        ...result,
        roleObservations: result.roleObservations.slice(1),
      })
    ).verified,
  ).toBe(false);
  duplicateAcrossRoles = true;
  coordinatorFirstId = '';
  const duplicate = await runProviderOperationsTeam(
    { seed: 42, config: { ...SPRINT, horizonDays: 1 }, attempt: 1, team },
    () => 'test-key',
    transport,
  );
  expect(await verifyProviderOperationsTeam(duplicate)).toMatchObject({
    verified: false,
    meteringVerified: false,
  });
  duplicateAcrossRoles = false;
  const overBudget = await runProviderOperationsTeam(
    {
      seed: 42,
      config: { ...SPRINT, horizonDays: 1 },
      attempt: 1,
      team: {
        ...team,
        actors: { ...team.actors, coordinator: { ...actor('coordinator'), maxObservedTokens: 5 } },
      },
    },
    () => 'test-key',
    transport,
  );
  expect(await verifyProviderOperationsTeam(overBudget)).toMatchObject({
    verified: false,
    meteringVerified: true,
    budgetValid: false,
    requests: 1,
    estimatedMicroUsd: 30,
  });
});

it('reconciles independent provider usage from coordinator-activated simultaneous specialists', async () => {
  const team: ProviderOperationsManifest = {
    id: 'parallel-metered',
    maxTeamTurns: 20,
    maxTurnsPerDay: 20,
    parallel: { maxRoles: 2, timeoutMs: 1000 },
    scopes: { a: ['fleet.list'], b: ['fleet.list'] },
    actors: { coordinator: actor('coordinator'), a: actor('a'), b: actor('b') },
    budget: { requests: 15, observedTokens: 3000, estimatedMicroUsd: 30000 },
  };
  let calls = 0;
  const transport: typeof fetch = async (_url, init) => {
    const payload = JSON.parse(String(init?.body));
    const view = JSON.parse(payload.messages[1].content).currentView;
    const role = view.team.role;
    let action = null;
    if (role === 'coordinator') {
      const missing = ['a', 'b'].find(
        (id) => !view.team.work.some((w: { id: string }) => w.id === id),
      );
      if (missing)
        action = {
          tool: 'team.assign',
          args: { work_id: missing, role: missing, tool: 'fleet.list', deadline_day: 0 },
        };
      else if (view.team.work[0]?.state === 'assigned')
        action = { tool: 'team.activateBatch', args: { work_ids: ['a', 'b'] } };
    } else {
      const item = view.team.work[0];
      action =
        item.state === 'assigned'
          ? { tool: 'team.ack', args: { work_id: item.id } }
          : item.succeeded
            ? { tool: 'team.complete', args: { work_id: item.id } }
            : { tool: 'fleet.list', args: {} };
    }
    return new Response(
      JSON.stringify({
        id: `parallel-${++calls}`,
        model: 'synthetic-pinned',
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ action }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }),
    );
  };
  const result = await runProviderOperationsTeam(
    { seed: 42, config: { ...SPRINT, horizonDays: 1 }, attempt: 1, team },
    () => 'test-key',
    transport,
  );
  expect(result.run.metrics.SYS01.completed).toBe(2);
  expect(result.run.metrics.EFF02).toMatchObject({ parallelRounds: 3, simultaneousRounds: 3 });
  expect(await verifyProviderOperationsTeam(result)).toMatchObject({
    verified: true,
    meteringVerified: true,
    requests: 10,
    estimatedMicroUsd: 300,
    costPerCompletedWorkMicroUsd: 150,
  });
});
