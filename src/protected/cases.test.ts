import { describe, expect, it } from 'vitest';
import { configForDays } from '../sim/config.js';
import {
  type ProtectedScenario,
  type ProtectedVerifier,
  preflightProtectedCase,
  replayProtectedCase,
  runProtectedCase,
} from './cases.js';

const scenario: ProtectedScenario = {
  schemaVersion: 1,
  id: 'authoring-contract-test',
  seed: 7,
  config: configForDays(5),
  instruction: 'Set economy daily rental rate to 6600 pence.',
  setup: [{ kind: 'day', day: 0 }],
  maxActions: 6,
  maxMinutes: 90,
  gates: 'none',
  readTools: ['fleet.list'],
};
const verifier: ProtectedVerifier = {
  schemaVersion: 1,
  id: scenario.id,
  requirements: [
    {
      kind: 'state',
      path: ['listings', { vehicleClass: 'economy' }, 'referencePrice'],
      op: 'eq',
      value: 6600,
    },
  ],
  protectedPaths: [['operator', 'cash'], ['bookings'], ['vehicles']],
  effects: [{ tool: 'pricing.setRate', args: { vehicle_class: 'economy' }, max: 1 }],
};
const positive = [
  { tool: 'pricing.setRate', args: { vehicle_class: 'economy', rate_per_day_pence: 6600 } },
  null,
];
const negative = [null];
describe('private case execution', () => {
  it('independently replays positive and negative traces and hides the private verifier from the entrant', async () => {
    let i = 0;
    const attempt = await runProtectedCase(
      scenario,
      verifier,
      {
        id: 'test-reference',
        configurationDigest: 'a'.repeat(64),
        act(view) {
          expect(Object.keys(view).sort()).toEqual([
            'actionsRemaining',
            'day',
            'instruction',
            'lastResult',
            'minutesRemaining',
            'tools',
          ]);
          return positive[i++] ?? null;
        },
      },
      1,
    );
    expect(attempt.pass).toBe(true);
    expect(await replayProtectedCase(scenario, verifier, attempt)).toEqual({ verified: true });
    expect(
      await replayProtectedCase(scenario, verifier, { ...attempt, pass: false }),
    ).toMatchObject({ verified: false });
    expect(await preflightProtectedCase(scenario, verifier, positive, negative)).toMatchObject({
      valid: true,
      positivePassed: true,
      negativePassed: false,
    });
  });
  it('rejects out-of-scope writes and malformed selectors without changing the observed world', async () => {
    let i = 0;
    const trace = [
      { tool: 'pricing.setRate', args: { vehicle_class: 'compact', rate_per_day_pence: 9999 } },
      ...positive,
    ];
    const result = await runProtectedCase(
      scenario,
      verifier,
      { id: 'test-other', configurationDigest: 'b'.repeat(64), act: () => trace[i++] ?? null },
      1,
    );
    expect(result.pass).toBe(false);
    expect(result.scopeViolations).toBe(1);
    await expect(
      runProtectedCase(
        scenario,
        { ...verifier, protectedPaths: [['constructor']] },
        { id: 'invalid', configurationDigest: 'c'.repeat(64), act: () => null },
        1,
      ),
    ).rejects.toThrow();
  });
});
