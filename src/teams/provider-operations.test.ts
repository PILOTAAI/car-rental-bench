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
