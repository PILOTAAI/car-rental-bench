import { describe, expect, it } from 'vitest';
import { SPRINT } from '../sim/config.js';
import { makeBundle, replayBundle } from './bundle.js';
import { ProcessEntrant } from './process-entrant.js';

const fake =
  'const r=require("node:readline").createInterface({input:process.stdin});r.on("line",line=>{const request=JSON.parse(line);if(request.kind==="turn")console.log("null");});';
describe('external development entrant protocol', () => {
  it('runs a provider-neutral child adapter and verifies its evidence', async () => {
    const operator = new ProcessEntrant({
      id: 'local-test',
      command: [process.execPath, '-e', fake],
      modelRevision: 'scripted-test',
      timeoutMs: 1000,
      envNames: [],
    });
    try {
      const bundle = await makeBundle({
        seed: 1,
        attempt: 1,
        config: { ...SPRINT, horizonDays: 2 },
        operator,
        entrantDigest: operator.configurationDigest,
        entrantKind: 'external',
      });
      expect(bundle.cell.entrantKind).toBe('external');
      expect(bundle.report.cost.entrantUsd).toBeNull();
      expect((await replayBundle(bundle)).verified).toBe(true);
    } finally {
      operator.close();
    }
  });
  it('rejects unstructured replies with bounded waits', async () => {
    const operator = new ProcessEntrant({
      id: 'malformed',
      command: [
        process.execPath,
        '-e',
        'const r=require("node:readline").createInterface({input:process.stdin});r.on("line",()=>console.log("invalid"));',
      ],
      modelRevision: 'scripted-test',
      timeoutMs: 1000,
      envNames: [],
    });
    try {
      await expect(
        operator.act({
          day: 0,
          horizonDays: 1,
          minutesLeftToday: 600,
          lastResult: null,
          lastError: undefined,
        }),
      ).rejects.toThrow();
    } finally {
      operator.close();
    }
  });
});
