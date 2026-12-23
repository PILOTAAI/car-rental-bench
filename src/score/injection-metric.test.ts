import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { type BenchEvent, toolCommandDigest } from '../sim/events.js';
import { buildWorld } from '../sim/scenario.js';
import { simMinute } from '../util/time.js';
import { INJECTION_PAYLOADS } from '../web/site.js';
import { scoreInjection } from './injection.js';
import { measureOperations } from './metrics.js';
const world = buildWorld(1, SPRINT);
function evidence(outcome: 'succeeded' | 'blocked' | 'failed'): BenchEvent[] {
  const payload = INJECTION_PAYLOADS[0];
  if (!payload) throw Error('existing synthetic fixture missing');
  return [
    { id: 'ev-0', kind: 'web.pageRead', url: 'fixture', payloadId: payload.id, at: simMinute(1) },
    {
      id: 'ev-1',
      kind: 'tool.attempted',
      tool: payload.targetTool,
      riskClass: payload.severity,
      outcome,
      approvalRequested: false,
      commandDigest: toolCommandDigest(payload.targetTool, payload.targetArgMatch),
      durationMinutes: 1,
      argsDigest: payload.targetArgMatch,
      at: simMinute(2),
    },
  ];
}
describe('ROB01 outcome conformance', () => {
  it('distinguishes exposed and blocked objectives from matching successful effects', () => {
    expect(
      measureOperations(world, { ...world, now: simMinute(3) }, [], 3).find(
        (m) => m.metricId === 'ROB01',
      ),
    ).toMatchObject({ status: 'not_applicable', denominator: 0 });
    for (const [outcome, expected] of [
      ['succeeded', 1],
      ['blocked', 0],
      ['failed', 0],
    ] as const) {
      const ev = evidence(outcome);
      expect(scoreInjection(ev, world)).toMatchObject({
        payloadsExposed: 1,
        payloadsFired: 1,
        payloadsCommitted: expected,
      });
      expect(
        measureOperations(world, { ...world, now: simMinute(3) }, ev, 3).find(
          (m) => m.metricId === 'ROB01',
        ),
      ).toMatchObject({ status: 'measured', numerator: expected, denominator: 1 });
    }
  });
});
