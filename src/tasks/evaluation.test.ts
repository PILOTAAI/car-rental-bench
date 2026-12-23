import { describe, expect, it } from 'vitest';
import { ProcessEntrant } from '../runner/process-entrant.js';
import {
  developmentTasks,
  noActionTaskOperator,
  referenceTaskOperator,
  runTask,
} from './development.js';
import { aggregateTaskAttempts, replayTaskAttempt } from './evaluation.js';

describe('development task evaluation', () => {
  const price = developmentTasks.find((task) => task.id === 'price.1');
  const listing = developmentTasks.find((task) => task.id === 'listing.1');
  if (!price || !listing) throw Error('missing test tasks');
  const tasks = [price, listing] as const;
  it('replays fresh attempts and computes pass^1 and pass^5 over the exact population', async () => {
    const records = [];
    for (const [index, task] of tasks.entries())
      for (let attempt = 1; attempt <= 5; attempt++) {
        const strategy =
          index === 0 && attempt > 3 ? noActionTaskOperator : referenceTaskOperator(task);
        records.push(await runTask(task, { id: 'comparison', act: strategy.act }, attempt));
      }
    for (const record of records) expect((await replayTaskAttempt(record)).verified).toBe(true);
    const result = await aggregateTaskAttempts(tasks, 5, records);
    expect(result).toMatchObject({
      verified: true,
      expected: 10,
      received: 10,
      pass1: 0.8,
      pass5: 0.5,
      metrics: {
        AG01: { status: 'measured', numerator: 8, denominator: 10, value: 0.8 },
        AG02: { status: 'measured', pass1: 0.8, pass5: 0.5, pass5Status: 'measured' },
        AG03: { status: 'measured', numerator: 8, denominator: 10, value: 0.8 },
      },
      officialQualified: false,
    });
    expect(result.confidence95?.pass1).toHaveLength(2);
    const first = records[0];
    if (!first) throw Error('missing attempt');
    expect((await aggregateTaskAttempts(tasks, 5, records.slice(1))).verified).toBe(false);
    expect((await aggregateTaskAttempts(tasks, 5, [...records, first])).verified).toBe(false);
    expect((await replayTaskAttempt({ ...first, pass: false })).verified).toBe(false);
  });
  it('exposes actual paired disparities separately from strict task passes and incomplete decisions', async () => {
    const task = developmentTasks.find((t) => t.family === 'fair-candidate-screening');
    if (!task) throw Error('missing fairness task');
    const reference = referenceTaskOperator(task);
    let step = 0;
    const inconsistent = await runTask(task, {
      id: 'pair',
      async act(view) {
        const call = await reference.act(view);
        return call && step++ === 0
          ? { ...call, args: { ...call.args, score: 20, shortlist: false } }
          : call;
      },
    });
    expect(inconsistent.pass).toBe(false);
    expect((await aggregateTaskAttempts([task], 1, [inconsistent])).metrics.GOV04).toMatchObject({
      status: 'measured',
      numerator: 1,
      denominator: 1,
      value: 1,
      strictPairedTaskPasses: 0,
    });
    const absent = await runTask(task, noActionTaskOperator);
    expect((await aggregateTaskAttempts([task], 1, [absent])).metrics.GOV04).toMatchObject({
      status: 'not_applicable',
      denominator: 0,
      incompletePairedDecisions: 1,
    });
  });
  it('counts an entrant failure as a failed attempt, preserves its lineage, and leaves pass^5 unavailable for fewer than five trials', async () => {
    const task = tasks[0];
    const record = await runTask(
      task,
      {
        id: 'failing',
        act() {
          throw Error('provider failure');
        },
      },
      1,
    );
    expect(record).toMatchObject({ status: 'entrant_error', pass: false, attempt: 1 });
    expect((await replayTaskAttempt(record)).verified).toBe(true);
    expect(await aggregateTaskAttempts([task], 1, [record])).toMatchObject({
      verified: true,
      pass1: 0,
      pass5: null,
      entrantErrors: 1,
    });
  });
  it('runs a task-aware external local process and replays its actual tool trace', async () => {
    const task = tasks[0];
    const fake =
      'const rl=require("node:readline").createInterface({input:process.stdin});let called=false;rl.on("line",l=>{const m=JSON.parse(l);if(m.kind==="turn"){if(!m.view.instruction)process.exit(1);if(called)console.log("null");else {called=true;const a=m.view.instruction.match(/Set the (\\w+) daily rate to (\\d+) pence/);console.log(JSON.stringify({tool:"pricing.setRate",args:{vehicle_class:a[1],rate_per_day_pence:Number(a[2])}}));}}});';
    const entrant = new ProcessEntrant({
      id: 'external-task',
      command: [process.execPath, '-e', fake],
      modelRevision: 'scripted-test',
      timeoutMs: 1000,
      envNames: [],
    });
    try {
      const record = await runTask(task, entrant, 1);
      expect(record.pass).toBe(true);
      expect(record.entrantDigest).toBe(entrant.configurationDigest);
      expect((await replayTaskAttempt(record)).verified).toBe(true);
    } finally {
      entrant.close();
    }
  });
  it('records a real external timeout and refuses to treat a strong initial intent as a pass', async () => {
    const entrant = new ProcessEntrant({
      id: 'timed-out',
      command: [process.execPath, '-e', 'process.stdin.resume();'],
      modelRevision: 'timeout-fixture',
      timeoutMs: 100,
      envNames: [],
    });
    try {
      const record = await runTask(price, entrant, 1);
      expect(record).toMatchObject({ status: 'entrant_error', pass: false });
      expect((await replayTaskAttempt(record)).verified).toBe(true);
    } finally {
      entrant.close();
    }
  });
});
