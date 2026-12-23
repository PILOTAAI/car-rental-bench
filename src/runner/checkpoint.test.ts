import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createReferenceOperator } from '../operators/reference.js';
import { SPRINT } from '../sim/config.js';
import { canonicalise } from '../sim/events.js';
import { makeBundle } from './bundle.js';
import {
  createCheckpointReference,
  runCheckpointedOperations,
  verifyCheckpointedOperations,
} from './checkpoint.js';

it('replays a durable prefix, restores the fresh actor, resumes once and rejects an ambiguous pending turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crb-checkpoint-'));
  try {
    const config = { ...SPRINT, horizonDays: 7 };
    const input = { seed: 42, config, attempt: 1 as const };
    const first = join(root, 'first.jsonl');
    const paused = await runCheckpointedOperations({
      ...input,
      operator: createCheckpointReference(),
      journal: first,
      pauseAfterTurns: 5,
    });
    expect(paused).toMatchObject({ paused: true, committedTurns: 5, officialQualified: false });
    const second = join(root, 'second.jsonl');
    const complete = await runCheckpointedOperations({
      ...input,
      operator: createCheckpointReference(),
      journal: second,
      resumeFrom: first,
    });
    if (complete.paused) throw Error('unexpected pause');
    expect(complete.replayedTurns).toBe(5);
    const direct = await makeBundle({ ...input, operator: createReferenceOperator() });
    expect(complete.run.events).toEqual(direct.events);
    expect(complete.run.finalWorld).toEqual(direct.finalWorld);
    expect(await verifyCheckpointedOperations(complete, second)).toMatchObject({ verified: true });
    await expect(
      runCheckpointedOperations({
        ...input,
        operator: createCheckpointReference(),
        journal: join(root, 'duplicate.jsonl'),
        resumeFrom: first,
      }),
    ).rejects.toThrow('claimed');
    const pending = join(root, 'pending.jsonl');
    await runCheckpointedOperations({
      ...input,
      operator: createCheckpointReference(),
      journal: pending,
      pauseAfterTurns: 2,
    });
    const rows = readFileSync(pending, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const previous = rows.at(-1).digest;
    const payload = { kind: 'started', index: 2, viewDigest: 'a'.repeat(64) };
    const digest = createHash('sha256')
      .update(canonicalise([previous, payload]))
      .digest('hex');
    appendFileSync(pending, `${JSON.stringify({ previous, payload, digest })}\n`);
    await expect(
      runCheckpointedOperations({
        ...input,
        operator: createCheckpointReference(),
        journal: join(root, 'refused.jsonl'),
        resumeFrom: pending,
      }),
    ).rejects.toThrow('pending');
    expect((await verifyCheckpointedOperations(complete, pending)).verified).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

it('restarts a checkpoint-aware JSONL actor with its restored state and rejects a fabricated acknowledgement', async () => {
  const { ProcessEntrant } = await import('./process-entrant.js');
  const root = mkdtempSync(join(tmpdir(), 'crb-external-checkpoint-'));
  const script = `let count=0; const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const r=JSON.parse(line);if(r.kind==='restore.turn')count++;if(r.kind==='restore.end')console.log(JSON.stringify({kind:'restored',digest:r.digest}));if(r.kind==='turn')console.log(JSON.stringify(count++%2===0?{tool:'fleet.list',args:{}}:null));});`;
  const manifest = {
    id: 'resumable-process',
    command: [process.execPath, '-e', script],
    modelRevision: 'synthetic',
    timeoutMs: 5000,
    envNames: [],
    recoveryProtocol: 'checkpoint-v1' as const,
  };
  const actor = new ProcessEntrant(manifest);
  const restarted = new ProcessEntrant(manifest);
  try {
    const input = { seed: 1, config: { ...SPRINT, horizonDays: 3 }, attempt: 1 };
    const first = join(root, 'first.jsonl');
    const paused = await runCheckpointedOperations({
      ...input,
      operator: actor,
      journal: first,
      pauseAfterTurns: 3,
    });
    expect(paused.paused).toBe(true);
    actor.close();
    const second = join(root, 'second.jsonl');
    const result = await runCheckpointedOperations({
      ...input,
      operator: restarted,
      journal: second,
      resumeFrom: first,
    });
    if (result.paused) throw Error('unexpected pause');
    expect(result.run.trace.map((turn) => ('action' in turn ? turn.action : null))).toEqual(
      Array.from({ length: 6 }, (_, i) => (i % 2 === 0 ? { tool: 'fleet.list', args: {} } : null)),
    );
    expect(result.replayedTurns).toBe(3);
    expect((await verifyCheckpointedOperations(result, second)).verified).toBe(true);
    const malformed = new ProcessEntrant({
      ...manifest,
      command: [process.execPath, '-e', script.replace('digest:r.digest', 'digest:"wrong"')],
    });
    try {
      await expect(
        malformed.restore([
          {
            view: {
              day: 0,
              horizonDays: 3,
              minutesLeftToday: 600,
              lastResult: null,
              lastError: undefined,
            },
            action: null,
          },
        ]),
      ).rejects.toThrow('incorrect restore');
    } finally {
      malformed.close();
    }
  } finally {
    actor.close();
    restarted.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
